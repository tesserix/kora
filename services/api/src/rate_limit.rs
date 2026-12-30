use std::{
    collections::HashMap,
    net::{IpAddr, SocketAddr},
    sync::{Arc, Mutex},
    time::Duration,
};

use axum::{
    extract::{ConnectInfo, MatchedPath, Request, State},
    http::Method,
    middleware::Next,
    response::Response,
};
use sha2::{Digest, Sha256};
use tokio::time::Instant;

use crate::{
    auth::Customer,
    error::{Error, Result},
    AppState,
};

#[derive(Default)]
pub struct Limits {
    local: Mutex<Buckets>,
    lambda: bool,
}

#[derive(Default)]
struct Buckets {
    entries: HashMap<[u8; 32], Instant>,
    next_sweep: Option<Instant>,
}

// A bucket refills one request per interval. Only its next full time is stored.
#[derive(Clone, Copy)]
struct Policy(&'static str, u32, u32);

impl Policy {
    fn key(self, identity: &str) -> [u8; 32] {
        Sha256::new()
            .chain_update(self.0)
            .chain_update([0])
            .chain_update(identity)
            .finalize()
            .into()
    }

    fn local(self, limits: &Limits, identity: &str) -> Result<()> {
        let mut buckets = limits
            .local
            .lock()
            .map_err(|_| Error::Unavailable("Request limits"))?;
        let now = Instant::now();
        let key = self.key(identity);
        if buckets.next_sweep.is_none_or(|when| now >= when) {
            buckets.entries.retain(|_, full| *full > now);
            buckets.next_sweep = Some(now + Duration::from_secs(5));
        }
        if buckets.entries.len() >= 16384 && !buckets.entries.contains_key(&key) {
            return Err(Error::RateLimited(5));
        }
        let interval = Duration::from_millis(self.2.into());
        let full = buckets.entries.entry(key).or_insert(now);
        let next = (*full).max(now) + interval;
        if next > now + interval * self.1 {
            return Err(Error::RateLimited(self.2.div_ceil(1000)));
        }
        *full = next;
        Ok(())
    }

    fn refund(self, limits: &Limits, identity: &str) {
        if let Ok(mut buckets) = limits.local.lock() {
            if let Some(full) = buckets.entries.get_mut(&self.key(identity)) {
                *full = full
                    .checked_sub(Duration::from_millis(self.2.into()))
                    .unwrap_or_else(Instant::now);
            }
        }
    }

    async fn shared(self, connection: &mut sqlx::PgConnection, identity: &str) -> Result<()> {
        // The conflict check runs under the row lock, including across Lambda instances.
        let accepted = sqlx::query(
            "INSERT INTO request_limits(bucket,full_at)
             VALUES ($1, statement_timestamp() + $2 * interval '1 millisecond')
             ON CONFLICT (bucket) DO UPDATE SET
               full_at = greatest(request_limits.full_at, statement_timestamp()) + $2 * interval '1 millisecond'
             WHERE request_limits.full_at <= statement_timestamp() + $3 * interval '1 millisecond'")
            .bind(self.key(identity).to_vec()).bind(f64::from(self.2))
            .bind(f64::from(self.2)*(f64::from(self.1)-1.0))
            .execute(&mut *connection).await?;
        if accepted.rows_affected() == 0 {
            return Err(Error::RateLimited(self.2.div_ceil(1000)));
        }
        Ok(())
    }
}

pub async fn invitation(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    sender: &str,
    email: &str,
) -> Result<()> {
    let recipient = email.trim().to_lowercase();
    Policy("invite-sender", 10, 180_000)
        .shared(tx, sender)
        .await?;
    Policy("invite-pair", 1, 3_600_000)
        .shared(tx, &format!("{sender}\0{recipient}"))
        .await?;
    Policy("invite-recipient", 5, 3_600_000)
        .shared(tx, &recipient)
        .await
}

pub async fn source(
    State(state): State<Arc<AppState>>,
    request: Request,
    next: Next,
) -> Result<Response> {
    let path = request.uri().path();
    if matches!(path, "/healthz" | "/readyz") {
        return Ok(next.run(request).await);
    }
    // Lambda Web Adapter replaces this header from the invocation event. Direct
    // sockets never trust client-supplied forwarding or AWS headers.
    let ip = if state.limits.lambda {
        request
            .headers()
            .get("x-amzn-request-context")
            .and_then(|h| serde_json::from_slice::<serde_json::Value>(h.as_bytes()).ok())
            .and_then(|ctx| {
                ctx.pointer("/http/sourceIp")?
                    .as_str()?
                    .parse::<IpAddr>()
                    .ok()
            })
            .ok_or(Error::Unavailable("Request source"))?
    } else if let Some(ConnectInfo(peer)) = request.extensions().get::<ConnectInfo<SocketAddr>>() {
        peer.ip()
    } else {
        return Ok(next.run(request).await);
    };
    let ip = match ip.to_canonical() {
        IpAddr::V4(address) => address.to_string(),
        IpAddr::V6(address) => format!("{:x}/64", u128::from(address) >> 64),
    };
    Policy("source", 60, 250).local(&state.limits, &ip)?;
    if path.starts_with("/docs/login") || path == "/v1/auth/config" {
        Policy("login", 15, 2000).local(&state.limits, &ip)?;
    }
    if !path.starts_with("/v1/") || path == "/v1/auth/config" {
        return Ok(next.run(request).await);
    }
    // Reserve before verification to bound simultaneous guesses. Release the
    // reservation as soon as authentication succeeds, before slower handlers.
    CREDENTIALS.local(&state.limits, &ip)?;
    let mut request = request;
    request.extensions_mut().insert(Reservation(ip));
    Ok(next.run(request).await)
}

const CREDENTIALS: Policy = Policy("credentials", 10, 6000);
#[derive(Clone)]
struct Reservation(String);

const SPEECH: Policy = Policy("speech", 12, 1500);

pub async fn reserve_speech(state: &AppState, subject: &str) -> Result<()> {
    let policy = SPEECH;
    if let Some(db) = &state.database {
        let mut connection = db.pool.acquire().await?;
        policy.shared(&mut connection, subject).await
    } else {
        policy.local(&state.limits, subject)
    }
}

pub async fn customer(
    State(state): State<Arc<AppState>>,
    request: Request,
    next: Next,
) -> Result<Response> {
    if let Some(reservation) = request.extensions().get::<Reservation>() {
        CREDENTIALS.refund(&state.limits, &reservation.0);
    }
    let subject = &request
        .extensions()
        .get::<Customer>()
        .ok_or(Error::NotFound)?
        .sub;
    let path = request
        .extensions()
        .get::<MatchedPath>()
        .map(|p| p.as_str().trim_start_matches("/v1"))
        .unwrap_or_default();
    let policy = match (request.method(), path) {
        (&Method::POST, "/groups/{id}/join") => Policy("join", 5, 12000),
        (&Method::POST, "/groups") => Policy("create", 4, 15000),
        (&Method::POST, "/auth/deletion-request") => Policy("deletion", 3, 60000),
        (
            &Method::POST,
            "/memories/render" | "/trips/plan" | "/trips/{trip}/planning" | "/trip-manager",
        ) => Policy("jobs", 4, 10000),
        (&Method::POST, "/talk/turn" | "/translate/text") => Policy("translation", 12, 1500),
        (&Method::PUT, "/trips/{trip}/postcard") => Policy("postcard", 4, 15000),
        (&Method::POST, "/memories/caption") => Policy("jobs", 4, 10000),
        (&Method::POST, "/ask") => Policy("ask", 12, 3000),
        (&Method::POST, "/talk/live") => Policy("streaming", 6, 4000),
        (&Method::POST, "/talk/speech") => SPEECH,
        (&Method::POST, "/signs/translate" | "/receipts/extract" | "/statements/extract") => {
            Policy("scan", 6, 5000)
        }
        (&Method::GET, _) => Policy("read", 40, 500),
        _ => Policy("write", 20, 1000),
    };
    if let Some(db) = &state.database {
        let mut connection = db.pool.acquire().await?;
        policy.shared(&mut connection, subject).await?;
        if uuid::Uuid::new_v4().as_bytes()[0] < 4 {
            sqlx::query(
                "DELETE FROM request_limits WHERE bucket IN
                (SELECT bucket FROM request_limits WHERE full_at < now() - interval '1 hour'
                 ORDER BY full_at LIMIT 128 FOR UPDATE SKIP LOCKED)",
            )
            .execute(&mut *connection)
            .await?;
        }
    } else {
        policy.local(&state.limits, subject)?;
    }
    Ok(next.run(request).await)
}

impl Limits {
    pub fn new() -> Self {
        Self {
            lambda: std::env::var_os("AWS_LAMBDA_FUNCTION_NAME").is_some(),
            ..Self::default()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    #[ignore = "requires isolated ROAMIE_TEST_DATABASE_URL"]
    async fn concurrent_limits_share_capacity_and_refill_per_customer() {
        let db = crate::database::Database::connect(
            std::env::var("ROAMIE_TEST_DATABASE_URL")
                .unwrap()
                .parse()
                .unwrap(),
        )
        .await
        .unwrap();
        db.migrate().await.unwrap();
        let id = uuid::Uuid::now_v7().to_string();
        let policy = Policy("join", 5, 12000);
        let mut attempts = tokio::task::JoinSet::new();
        for _ in 0..20 {
            let pool = db.pool.clone();
            let id = id.clone();
            attempts
                .spawn(async move { policy.shared(&mut pool.acquire().await.unwrap(), &id).await });
        }
        let mut allowed = 0;
        while let Some(result) = attempts.join_next().await {
            match result.unwrap() {
                Ok(()) => allowed += 1,
                Err(Error::RateLimited(12)) => {}
                other => panic!("unexpected {other:?}"),
            }
        }
        assert_eq!(allowed, 5);
        let mut conn = db.pool.acquire().await.unwrap();
        policy
            .shared(&mut conn, &uuid::Uuid::now_v7().to_string())
            .await
            .unwrap();
        sqlx::query("UPDATE request_limits SET full_at=now() WHERE bucket=$1")
            .bind(policy.key(&id).to_vec())
            .execute(&mut *conn)
            .await
            .unwrap();
        policy.shared(&mut conn, &id).await.unwrap();
    }
}

#[cfg(test)]
mod source_tests {
    use super::*;
    use axum::{body::Body, http::StatusCode};
    use tower::ServiceExt;

    #[tokio::test(start_paused = true)]
    async fn lambda_repeated_invalid_credentials_pause_before_verification_per_network() {
        let mut state = crate::tests::state("http://unused", "http://unused", None);
        let owner = Arc::get_mut(&mut state).unwrap();
        owner.limits.lambda = true;
        owner.development_auth_disabled = false;
        let app = crate::router(state);
        let attempt = |ip: &str| {
            app.clone().oneshot(
                Request::builder()
                    .uri("/v1/auth/me")
                    .header(
                        "x-amzn-request-context",
                        serde_json::json!({"http":{"sourceIp":ip}}).to_string(),
                    )
                    .header("authorization", "invalid")
                    .body(Body::empty())
                    .unwrap(),
            )
        };
        for _ in 0..10 {
            assert_eq!(
                attempt("2001:db8::1").await.unwrap().status(),
                StatusCode::UNAUTHORIZED
            );
        }
        assert_eq!(
            attempt("2001:db8::2").await.unwrap().status(),
            StatusCode::TOO_MANY_REQUESTS
        );
        assert_eq!(
            attempt("2001:db8:1::1").await.unwrap().status(),
            StatusCode::UNAUTHORIZED
        );
        tokio::time::advance(Duration::from_secs(6)).await;
        assert_eq!(
            attempt("2001:db8::1").await.unwrap().status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            attempt("invalid").await.unwrap().status(),
            StatusCode::SERVICE_UNAVAILABLE
        );
    }
}
