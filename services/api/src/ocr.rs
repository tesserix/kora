use std::time::{Duration, SystemTime, UNIX_EPOCH};

use hmac::{Hmac, Mac};
use reqwest::Method;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::time::Instant;

use crate::error::{Error, Result};

const MAX_LINES: usize = 80;

/// Client for the shared Document Intelligence OCR service, signed as the Kora product.
#[derive(Clone)]
pub enum Ocr {
    Shared(Box<Shared>),
    Local {
        owner: Option<String>,
        worker: Option<reqwest::Client>,
    },
}

#[derive(Clone)]
pub struct Shared {
    pub http: reqwest::Client,
    pub upload_base: String,
    pub job_base: String,
    pub key_id: String,
    pub secret: Vec<u8>,
    pub tenant: String,
    pub deadline: Duration,
    pub owner: Option<(sqlx::PgPool, String)>,
}

impl std::fmt::Debug for Shared {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Ocr")
            .field("upload_base", &self.upload_base)
            .field("key_id", &self.key_id)
            .finish_non_exhaustive()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Point {
    pub x: f32,
    pub y: f32,
}

/// Axis-aligned box in page fractions, so the client can overlay it on any image size.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Rect {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

impl Rect {
    pub fn around(points: &[Point]) -> Option<Self> {
        let (mut x0, mut y0, mut x1, mut y1) = (1f32, 1f32, 0f32, 0f32);
        for p in points {
            x0 = x0.min(p.x);
            y0 = y0.min(p.y);
            x1 = x1.max(p.x);
            y1 = y1.max(p.y);
        }
        (x1 > x0 && y1 > y0).then_some(Self {
            x: x0,
            y: y0,
            w: x1 - x0,
            h: y1 - y0,
        })
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Line {
    pub text: String,
    pub rect: Rect,
}

#[derive(Debug, Deserialize)]
struct Upload {
    upload_id: String,
    #[serde(default)]
    upload_url: String,
    #[serde(default)]
    required_headers: std::collections::HashMap<String, String>,
    #[serde(default)]
    status: String,
}

#[derive(Debug, Deserialize)]
struct Job {
    job_id: String,
    status: String,
}

#[derive(Debug)]
pub struct Extraction {
    pub job_id: String,
    pub status: String,
    pub document: DocResult,
}

impl Extraction {
    pub fn review_required(&self) -> bool {
        self.status != "completed"
            || self
                .minimum_confidence()
                .is_none_or(|confidence| confidence < 0.8)
    }

    pub fn minimum_confidence(&self) -> Option<f32> {
        let mut minimum = 1.0f32;
        let mut found = false;
        for observation in self
            .document
            .pages
            .iter()
            .flat_map(|page| &page.observations)
            .filter(|o| {
                matches!(o.level.as_str(), "line" | "paragraph") && !o.text.trim().is_empty()
            })
        {
            let confidence = observation
                .confidence
                .filter(|v| v.is_finite() && (0.0..=1.0).contains(v))?;
            minimum = minimum.min(confidence);
            found = true;
        }
        found.then_some(minimum)
    }
}

#[derive(Debug, Deserialize)]
pub struct DocResult {
    pub pages: Vec<Page>,
}

#[derive(Debug, Deserialize)]
pub struct Page {
    pub observations: Vec<Observation>,
}

#[derive(Debug, Deserialize)]
pub struct Observation {
    pub level: String,
    pub text: String,
    pub polygon: Polygon,
    pub reading_order: u32,
    #[serde(default)]
    pub confidence: Option<f32>,
}

#[derive(Debug, Deserialize)]
pub struct Polygon {
    pub points: Vec<Point>,
}

/// Lines of the first page in reading order; paragraphs stand in when the provider gives no lines.
pub fn lines(result: DocResult) -> Vec<Line> {
    let Some(page) = result.pages.into_iter().next() else {
        return Vec::new();
    };
    let level = if page.observations.iter().any(|o| o.level == "line") {
        "line"
    } else {
        "paragraph"
    };
    let mut picked: Vec<Observation> = page
        .observations
        .into_iter()
        .filter(|o| o.level == level && !o.text.trim().is_empty())
        .collect();
    picked.sort_by_key(|o| o.reading_order);
    picked
        .into_iter()
        .filter_map(|o| {
            Some(Line {
                rect: Rect::around(&o.polygon.points)?,
                text: o.text.trim().to_string(),
            })
        })
        .take(MAX_LINES)
        .collect()
}

/// Mirrors the OCR service's `TenantId`: `ten_` then 1–64 of `[A-Za-z0-9_]`.
pub fn valid_tenant(tenant: &str) -> bool {
    tenant.strip_prefix("ten_").is_some_and(|s| {
        !s.is_empty() && s.len() <= 64 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
    })
}

/// Mirrors the OCR service's upload check, which rejects a file whose leading bytes contradict its declared type.
pub fn content_type(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"%PDF-") {
        Some("application/pdf")
    } else if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        Some("image/jpeg")
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
    }
}

pub fn sign(
    secret: &[u8],
    key_id: &str,
    tenant: &str,
    ts: u64,
    method: &str,
    path: &str,
) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(secret).expect("hmac accepts any key length");
    mac.update(format!("{key_id}\n{tenant}\n{ts}\n{method}\n{path}").as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

impl Ocr {
    pub fn for_customer(&self, pool: sqlx::PgPool, subject: &str) -> Self {
        match self {
            Self::Shared(client) => {
                let mut client = client.clone();
                client.owner = Some((pool, subject.into()));
                Self::Shared(client)
            }
            Self::Local { worker, .. } => Self::Local {
                owner: (!subject.is_empty()).then(|| hex::encode(Sha256::digest(subject))),
                worker: worker.clone(),
            },
        }
    }

    /// Runs one photo through upload, inspection and extraction, bounded by `deadline`.
    pub async fn read(&self, bytes: Vec<u8>, mime: &str) -> Result<Extraction> {
        self.read_with_source(bytes, mime, None).await
    }

    pub async fn read_with_source(
        &self,
        bytes: Vec<u8>,
        mime: &str,
        source: Option<&str>,
    ) -> Result<Extraction> {
        match self {
            Self::Shared(client) => {
                tokio::time::timeout(client.deadline, client.extract(bytes, mime))
                    .await
                    .map_err(|_| Error::Unavailable("Photo reading timed out"))?
            }
            Self::Local { owner: None, .. } => Err(Error::Unavailable("Document owner")),
            Self::Local {
                owner: Some(owner),
                worker,
            } => {
                if let (Some(http), Some(language), true) = (worker, source, bytes.len() <= 4194304)
                {
                    let task = private_photo(http, owner, language, mime, &bytes);
                    match tokio::time::timeout(Duration::from_secs(11), task).await {
                        Ok(Some(result)) => return result,
                        Ok(None) => tracing::warn!("private OCR unavailable, using local reader"),
                        Err(_) => return Err(Error::PhotoTimeout),
                    }
                }
                let mut args = vec!["ocr", mime];
                if let Some(language) = source {
                    args.push(language);
                }
                let raw = crate::local_media::run(&args, &bytes).await?;
                Ok(Extraction {
                    job_id: uuid::Uuid::now_v7().to_string(),
                    status: "completed".into(),
                    document: serde_json::from_slice(&raw).map_err(|_| Error::Unreadable)?,
                })
            }
        }
    }
}

async fn private_photo(
    http: &reqwest::Client,
    owner: &str,
    source: &str,
    mime: &str,
    bytes: &[u8],
) -> Option<Result<Extraction>> {
    use base64::Engine;
    const URL: &str = concat!(
        "https://lambda.ap-south-1.amazonaws.com/2015-03-31/functions/",
        "roamie-production-photo-ocr/invocations"
    );
    #[derive(Deserialize)]
    struct Reply {
        status: String,
        document: Option<DocResult>,
        #[serde(default)]
        cached: bool,
    }
    let body = serde_json::to_vec(&json!({
        "owner": owner, "source": source, "mime": mime,
        "data": base64::engine::general_purpose::STANDARD.encode(bytes)
    }))
    .ok()?;
    let raw = crate::lambda::invoke(http, URL, body, 2 * 1024 * 1024).await?;
    let reply: Reply = serde_json::from_slice(&raw).ok()?;
    if reply.status == "unreadable" {
        return Some(Err(Error::Unreadable));
    }
    if reply.status == "timeout" {
        return Some(Err(Error::PhotoTimeout));
    }
    if !matches!(reply.status.as_str(), "completed" | "review_required") {
        return None;
    }
    tracing::info!(cached = reply.cached, "private photo OCR");
    Some(Ok(Extraction {
        job_id: uuid::Uuid::now_v7().to_string(),
        status: reply.status,
        document: reply.document?,
    }))
}

impl Shared {
    async fn extract(&self, bytes: Vec<u8>, mime: &str) -> Result<Extraction> {
        let until = Instant::now() + self.deadline;
        let digest = hex::encode(Sha256::digest(&bytes));
        let key = match &self.owner {
            Some((pool, subject)) => {
                let scoped = hex::encode(Sha256::digest(format!("{subject}\n{digest}")));
                let key = format!("roamie-{}-{}", &scoped[..32], now() / 600);
                sqlx::query("INSERT INTO ocr_resources(subject,request_key) VALUES($1,$2) ON CONFLICT DO NOTHING")
                    .bind(subject).bind(&key).execute(pool).await?;
                key
            }
            None => format!("roamie-{}-{}", &digest[..32], now() / 600),
        };

        let upload: Upload = self
            .call(
                Method::POST,
                &self.upload_base,
                "/v1/ocr/uploads".into(),
                Some(json!({ "content_type": mime, "content_length": bytes.len(), "sha256": format!("sha256:{digest}") })),
                Some(&format!("{key}-u")),
            )
            .await?;
        let id = &upload.upload_id;
        if let Some((pool, subject)) = &self.owner {
            sqlx::query(
                "UPDATE ocr_resources SET upload_id=$3 WHERE subject=$1 AND request_key=$2",
            )
            .bind(subject)
            .bind(&key)
            .bind(id)
            .execute(pool)
            .await?;
        }
        // The idempotency key replays a recent upload of the same photo, which is already stored.
        let current: Upload = self
            .call(
                Method::GET,
                &self.upload_base,
                format!("/v1/ocr/uploads/{id}"),
                None,
                None,
            )
            .await?;
        if current.status == "reserved" {
            let mut put = self.http.put(&upload.upload_url).body(bytes);
            for (k, v) in &upload.required_headers {
                put = put.header(k, v);
            }
            let stored = put.send().await?.status();
            if !stored.is_success() {
                return Err(Error::Upstream(format!("ocr upload put {stored}")));
            }
            let _: Upload = self
                .call(
                    Method::POST,
                    &self.upload_base,
                    format!("/v1/ocr/uploads/{id}/complete"),
                    None,
                    None,
                )
                .await?;
        }
        self.wait(
            until,
            |s: &Upload| match s.status.as_str() {
                "accepted" => Some(Ok(())),
                "rejected" | "expired" => Some(Err(Error::Unreadable)),
                _ => None,
            },
            &self.upload_base,
            format!("/v1/ocr/uploads/{id}"),
        )
        .await?;

        let job: Job = self
            .call(
                Method::POST,
                &self.job_base,
                "/v1/ocr/jobs".into(),
                Some(json!({
                    "source": { "upload_id": id },
                    "document_type": "general",
                    "output": { "text": true, "markdown": false, "layout": true, "evidence": false },
                    "processing_class": "interactive"
                })),
                Some(&format!("{key}-j")),
            )
            .await?;
        let jid = job.job_id.clone();
        if let Some((pool, subject)) = &self.owner {
            sqlx::query("UPDATE ocr_resources SET job_id=$3 WHERE subject=$1 AND request_key=$2")
                .bind(subject)
                .bind(&key)
                .bind(&jid)
                .execute(pool)
                .await?;
        }
        if !done(&job.status) {
            self.wait(
                until,
                |j: &Job| {
                    if done(&j.status) {
                        Some(Ok(()))
                    } else if matches!(j.status.as_str(), "rejected" | "cancelled" | "cancelling") {
                        Some(Err(Error::Unreadable))
                    } else {
                        None
                    }
                },
                &self.job_base,
                format!("/v1/ocr/jobs/{jid}"),
            )
            .await?;
        }
        let result: DocResult = self
            .call(
                Method::GET,
                &self.job_base,
                format!("/v1/ocr/jobs/{jid}/result"),
                None,
                None,
            )
            .await?;
        let final_job: Job = self
            .call(
                Method::GET,
                &self.job_base,
                format!("/v1/ocr/jobs/{jid}"),
                None,
                None,
            )
            .await?;
        if !done(&final_job.status) || final_job.job_id != jid {
            return Err(Error::Unavailable("Photo reading"));
        }
        Ok(Extraction {
            job_id: jid,
            status: final_job.status,
            document: result,
        })
    }

    async fn wait<T: DeserializeOwned>(
        &self,
        until: Instant,
        settled: impl Fn(&T) -> Option<Result<()>>,
        base: &str,
        path: String,
    ) -> Result<()> {
        let mut pause = Duration::from_millis(250);
        loop {
            let state: T = self
                .call(Method::GET, base, path.clone(), None, None)
                .await?;
            if let Some(outcome) = settled(&state) {
                return outcome;
            }
            if Instant::now() + pause > until {
                return Err(Error::Upstream("ocr deadline exceeded".into()));
            }
            tokio::time::sleep(pause).await;
            pause = (pause * 3 / 2).min(Duration::from_secs(1));
        }
    }

    async fn call<T: DeserializeOwned>(
        &self,
        method: Method,
        base: &str,
        path: String,
        body: Option<Value>,
        idempotency: Option<&str>,
    ) -> Result<T> {
        let ts = now();
        let signature = sign(
            &self.secret,
            &self.key_id,
            &self.tenant,
            ts,
            method.as_str(),
            &path,
        );
        let mut req = self
            .http
            .request(method.clone(), format!("{base}{path}"))
            .header("X-OCR-Key-Id", &self.key_id)
            .header("X-OCR-Tenant-Id", &self.tenant)
            .header("X-OCR-Timestamp", ts.to_string())
            .header("X-OCR-Signature", signature);
        if let Some(key) = idempotency {
            req = req.header("Idempotency-Key", key);
        }
        if let Some(body) = body {
            req = req.json(&body);
        }
        let res = req.send().await?;
        let status = res.status();
        if !status.is_success() {
            tracing::warn!(
                status = status.as_u16(),
                method = method.as_str(),
                path,
                "OCR request rejected"
            );
            return Err(Error::Unavailable("Photo reading"));
        }
        let mut res = res;
        let mut bytes = Vec::new();
        while let Some(chunk) = res.chunk().await? {
            if bytes.len() + chunk.len() > 4 * 1024 * 1024 {
                return Err(Error::Unavailable("Photo reading"));
            }
            bytes.extend_from_slice(&chunk);
        }
        serde_json::from_slice(&bytes).map_err(|error| {
            tracing::warn!(category = ?error.classify(), method = method.as_str(), path, "OCR response invalid");
            Error::Unavailable("Photo reading")
        })
    }
}

fn done(status: &str) -> bool {
    matches!(status, "completed" | "partial" | "review_required")
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signs_like_the_ocr_service_verifies() {
        let got = sign(
            &hex::decode("00112233445566778899aabbccddeeff").unwrap(),
            "roamie-v1",
            "roamie-public",
            1_790_000_000,
            "POST",
            "/v1/ocr/uploads",
        );
        assert_eq!(
            got,
            "b7f53c908733d93e2b1e1fa1104ea4623851f33171565154079c8674644e606d"
        );
    }

    #[test]
    fn accepts_only_tenants_the_ocr_service_accepts() {
        let cases = [
            ("ten_roamie_public", true),
            ("ten_A1", true),
            ("roamie-public", false),
            ("ten_", false),
            ("ten_roamie-public", false),
            (&*format!("ten_{}", "a".repeat(65)), false),
        ];
        for (tenant, ok) in cases {
            assert_eq!(valid_tenant(tenant), ok, "case {tenant}");
        }
    }

    fn p(x: f32, y: f32) -> Point {
        Point { x, y }
    }

    #[test]
    fn boxes_a_polygon() {
        let got = Rect::around(&[p(0.2, 0.5), p(0.6, 0.4), p(0.6, 0.6), p(0.2, 0.6)]).unwrap();
        assert!(
            (got.x - 0.2).abs() < 1e-6 && (got.y - 0.4).abs() < 1e-6,
            "{got:?}"
        );
        assert!(
            (got.w - 0.4).abs() < 1e-6 && (got.h - 0.2).abs() < 1e-6,
            "{got:?}"
        );
        assert_eq!(
            Rect::around(&[p(0.3, 0.3), p(0.3, 0.3), p(0.3, 0.3)]),
            None,
            "degenerate"
        );
    }

    fn obs(level: &str, text: &str, order: u32) -> Observation {
        Observation {
            level: level.into(),
            text: text.into(),
            reading_order: order,
            confidence: Some(0.9),
            polygon: Polygon {
                points: vec![p(0.1, 0.1), p(0.5, 0.1), p(0.5, 0.2)],
            },
        }
    }

    #[test]
    fn picks_lines_in_reading_order() {
        let result = DocResult {
            pages: vec![Page {
                observations: vec![
                    obs("word", "出口", 0),
                    obs("line", "Exit", 2),
                    obs("line", "出口", 1),
                    obs("line", "   ", 3),
                ],
            }],
        };
        let got: Vec<String> = lines(result).into_iter().map(|l| l.text).collect();
        assert_eq!(got, ["出口", "Exit"]);
    }

    #[test]
    fn falls_back_to_paragraphs() {
        let result = DocResult {
            pages: vec![Page {
                observations: vec![obs("paragraph", "禁止停车", 0), obs("word", "禁止", 1)],
            }],
        };
        assert_eq!(lines(result)[0].text, "禁止停车");
        assert!(lines(DocResult { pages: vec![] }).is_empty(), "no pages");
    }
}

#[cfg(test)]
mod local_scope_tests {
    use super::*;
    #[tokio::test]
    async fn local_media_requires_a_verified_owner_before_parsing() {
        let local = Ocr::Local {
            owner: None,
            worker: None,
        };
        assert!(matches!(
            local.read(vec![1], "image/png").await,
            Err(Error::Unavailable("Document owner"))
        ));
    }
}
