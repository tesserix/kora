use std::{
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use axum::{
    extract::{Query, Request, State},
    http::{header, HeaderMap},
    middleware::Next,
    response::{IntoResponse, Redirect, Response},
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use hmac::{Hmac, Mac};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::{
    auth::{self, AuthError, Verifier},
    AppState,
};

#[cfg(test)]
#[path = "docs_login_tests.rs"]
mod tests;

const ORIGIN: &str = "https://dev-roamie-api.tesserix.app";
const CALLBACK: &str = "https://dev-roamie-api.tesserix.app/docs/login/callback";
const STATE_COOKIE: &str = "__Host-roamie-docs-state";
const SESSION_COOKIE: &str = "__Host-roamie-docs-session";

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Pending {
    state: String,
    verifier: String,
    expires: u64,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Session {
    access_token: String,
    expires: u64,
}
#[derive(Deserialize)]
pub struct Callback {
    code: Option<String>,
    state: Option<String>,
    error: Option<String>,
}
#[derive(Deserialize)]
struct Tokens {
    access_token: String,
    token_type: String,
}

fn now() -> Result<u64, AuthError> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_secs())
        .map_err(|_| AuthError::Unavailable)
}

fn seal<T: Serialize>(purpose: &str, value: &T, key: &[u8; 32]) -> Result<String, AuthError> {
    let encoded =
        URL_SAFE_NO_PAD.encode(serde_json::to_vec(value).map_err(|_| AuthError::Unavailable)?);
    let mut mac = Hmac::<Sha256>::new_from_slice(key).map_err(|_| AuthError::Unavailable)?;
    mac.update(purpose.as_bytes());
    mac.update(b".");
    mac.update(encoded.as_bytes());
    let signed = format!(
        "{encoded}.{}",
        URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes())
    );
    if signed.len() > 3800 {
        return Err(AuthError::Unavailable);
    }
    Ok(signed)
}

fn open<T: DeserializeOwned>(purpose: &str, signed: &str, key: &[u8; 32]) -> Result<T, AuthError> {
    if signed.len() > 3800 {
        return Err(AuthError::Required);
    }
    let (payload, signature) = signed.split_once('.').ok_or(AuthError::Required)?;
    let signature = URL_SAFE_NO_PAD
        .decode(signature)
        .map_err(|_| AuthError::Required)?;
    let mut mac = Hmac::<Sha256>::new_from_slice(key).map_err(|_| AuthError::Unavailable)?;
    mac.update(purpose.as_bytes());
    mac.update(b".");
    mac.update(payload.as_bytes());
    mac.verify_slice(&signature)
        .map_err(|_| AuthError::Required)?;
    let bytes = URL_SAFE_NO_PAD
        .decode(payload)
        .map_err(|_| AuthError::Required)?;
    serde_json::from_slice(&bytes).map_err(|_| AuthError::Required)
}

fn cookie(headers: &HeaderMap, name: &str) -> Result<String, AuthError> {
    let mut found = None;
    for header in headers.get_all(header::COOKIE) {
        let header = header.to_str().map_err(|_| AuthError::Required)?;
        for entry in header.split(';') {
            if let Some((key, value)) = entry.trim().split_once('=') {
                if key == name {
                    if found.is_some() || value.len() > 3800 {
                        return Err(AuthError::Required);
                    }
                    found = Some(value.to_owned());
                }
            }
        }
    }
    found.ok_or(AuthError::Required)
}

fn set_cookie(response: &mut Response, name: &str, value: &str, age: u16) -> Result<(), AuthError> {
    let value = format!("{name}={value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age={age}");
    response.headers_mut().append(
        header::SET_COOKIE,
        value.parse().map_err(|_| AuthError::Unavailable)?,
    );
    Ok(())
}

fn private(mut response: Response) -> Response {
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("no-store"),
    );
    response.headers_mut().insert(
        header::REFERRER_POLICY,
        header::HeaderValue::from_static("no-referrer"),
    );
    response
}

fn verifier(state: &AppState) -> Result<&Verifier, AuthError> {
    state.auth.as_ref().ok_or(AuthError::Unavailable)
}

pub async fn login() -> Response {
    private(Redirect::to("https://dev-roamie-api.tesserix.app/docs/login/start").into_response())
}

pub async fn start(State(state): State<Arc<AppState>>) -> Result<Response, AuthError> {
    let verifier = verifier(&state)?;
    let policy = verifier.docs_policy().ok_or(AuthError::Unavailable)?;
    let config = verifier
        .public_configuration()
        .ok_or(AuthError::Unavailable)?;
    let random = || {
        format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        )
    };
    let pending = Pending {
        state: random(),
        verifier: random(),
        expires: now()? + 300,
    };
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(pending.verifier.as_bytes()));
    let mut url =
        reqwest::Url::parse(&config.authorization_endpoint).map_err(|_| AuthError::Unavailable)?;
    url.query_pairs_mut().extend_pairs([
        ("response_type", "code"),
        ("client_id", policy.client_id.as_str()),
        ("redirect_uri", CALLBACK),
        ("scope", "openid email profile"),
        ("identity_provider", "Google"),
        ("prompt", "select_account"),
        ("state", pending.state.as_str()),
        ("code_challenge", challenge.as_str()),
        ("code_challenge_method", "S256"),
    ]);
    let mut response = private(Redirect::to(url.as_str()).into_response());
    set_cookie(
        &mut response,
        STATE_COOKIE,
        &seal("login", &pending, &policy.cookie_key)?,
        300,
    )?;
    Ok(response)
}

pub async fn callback(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(query): Query<Callback>,
) -> Response {
    let result = accept_callback(&state, &headers, query).await;
    let mut response = private(match result {
        Ok(response) => response,
        Err(error) => error.into_response(),
    });
    if set_cookie(&mut response, STATE_COOKIE, "", 0).is_err() {
        return AuthError::Unavailable.into_response();
    }
    response
}

async fn accept_callback(
    state: &AppState,
    headers: &HeaderMap,
    query: Callback,
) -> Result<Response, AuthError> {
    let verifier = verifier(state)?;
    let policy = verifier.docs_policy().ok_or(AuthError::Unavailable)?;
    let pending: Pending = open("login", &cookie(headers, STATE_COOKIE)?, &policy.cookie_key)?;
    let state_matches = query
        .state
        .as_ref()
        .is_some_and(|value| value == &pending.state);
    if pending.expires <= now()? || !state_matches || query.error.is_some() {
        return Err(AuthError::DocsForbidden);
    }
    let code = query
        .code
        .filter(|code| !code.is_empty() && code.len() <= 4096)
        .ok_or(AuthError::Required)?;
    let config = verifier
        .public_configuration()
        .ok_or(AuthError::Unavailable)?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| AuthError::Unavailable)?;
    let response = client
        .post(config.token_endpoint)
        .form(&[
            ("grant_type", "authorization_code"),
            ("client_id", policy.client_id.as_str()),
            ("redirect_uri", CALLBACK),
            ("code", code.as_str()),
            ("code_verifier", pending.verifier.as_str()),
        ])
        .send()
        .await
        .map_err(|_| AuthError::Unavailable)?;
    if response.status().is_client_error() {
        return Err(AuthError::DocsForbidden);
    }
    if !response.status().is_success() {
        return Err(AuthError::Unavailable);
    }
    let tokens: Tokens = auth::bounded_json(response).await?;
    if tokens.token_type != "Bearer" {
        return Err(AuthError::Required);
    }
    verifier.verify_docs(&tokens.access_token).await?;
    let session = Session {
        access_token: tokens.access_token,
        expires: now()? + 900,
    };
    let mut response = Redirect::to("/docs/").into_response();
    set_cookie(
        &mut response,
        SESSION_COOKIE,
        &seal("session", &session, &policy.cookie_key)?,
        900,
    )?;
    Ok(response)
}

pub async fn require_docs(
    State(state): State<Arc<AppState>>,
    request: Request,
    next: Next,
) -> Result<Response, AuthError> {
    let Some(verifier) = state
        .auth
        .as_ref()
        .filter(|verifier| verifier.docs_policy().is_some())
    else {
        return Ok(next.run(request).await);
    };
    let encoded = cookie(request.headers(), SESSION_COOKIE);
    let result = async {
        let policy = verifier.docs_policy().ok_or(AuthError::Unavailable)?;
        let session: Session = open("session", &encoded?, &policy.cookie_key)?;
        if session.expires <= now()? {
            return Err(AuthError::Required);
        }
        verifier.verify_docs(&session.access_token).await?;
        Ok::<_, AuthError>(())
    }
    .await;
    match result {
        Ok(()) => Ok(private(next.run(request).await)),
        Err(AuthError::Required) => {
            let response = if matches!(request.uri().path(), "/" | "/docs" | "/docs/") {
                Redirect::to("/docs/login").into_response()
            } else {
                AuthError::Required.into_response()
            };
            let mut response = private(response);
            set_cookie(&mut response, SESSION_COOKIE, "", 0)?;
            Ok(response)
        }
        Err(error) => Err(error),
    }
}

pub async fn logout(headers: HeaderMap) -> Result<Response, AuthError> {
    if headers
        .get(header::ORIGIN)
        .and_then(|value| value.to_str().ok())
        != Some(ORIGIN)
    {
        return Err(AuthError::DocsForbidden);
    }
    let mut response = private(([(header::CONTENT_TYPE,"text/html; charset=utf-8"),(header::CONTENT_SECURITY_POLICY,"default-src 'none'; base-uri 'none'; frame-ancestors 'none'")],"<!doctype html><html lang=en><title>Signed out</title><h1>Signed out of Kora documentation</h1><p><a href=/docs/login>Sign in with Google</a></p></html>").into_response());
    set_cookie(&mut response, SESSION_COOKIE, "", 0)?;
    set_cookie(&mut response, STATE_COOKIE, "", 0)?;
    Ok(response)
}
