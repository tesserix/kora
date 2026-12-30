use std::{
    future::Future,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::sync::Mutex;

const PLATFORM: &str = "https://agentgateway.tesserix.app";
const TOKEN_URL: &str =
    "https://tesserix-platform-agents.auth.ap-south-1.amazoncognito.com/oauth2/token";

struct Machine {
    endpoint: String,
    client: String,
    secret: String,
    token: Mutex<Option<(Instant, String)>>,
}

#[derive(serde::Deserialize)]
struct Grant {
    access_token: String,
    expires_in: u64,
    token_type: String,
}

impl Machine {
    fn new(endpoint: String, client: String, secret: String) -> Self {
        Self {
            endpoint,
            client,
            secret,
            token: Mutex::new(None),
        }
    }

    async fn access(&self, http: &reqwest::Client) -> Result<String> {
        let mut cached = self.token.lock().await;
        let now = Instant::now();
        if let Some((expires, token)) = cached.as_ref() {
            if now < *expires {
                return Ok(token.clone());
            }
        }
        let unavailable = || Error::Unavailable("AI gateway authentication");
        let grant = http
            .post(&self.endpoint)
            .timeout(Duration::from_secs(5))
            .basic_auth(&self.client, Some(&self.secret))
            .form(&[
                ("grant_type", "client_credentials"),
                ("scope", "agentgateway/invoke"),
            ])
            .send()
            .await
            .map_err(|_| unavailable())?;
        if !grant.status().is_success() {
            return Err(unavailable());
        }
        let grant: Grant = grant.json().await.map_err(|_| unavailable())?;
        if !grant.token_type.eq_ignore_ascii_case("bearer")
            || grant.access_token.is_empty()
            || grant.expires_in <= 60
        {
            return Err(unavailable());
        }
        *cached = Some((
            now + Duration::from_secs(grant.expires_in.min(1800) - 60),
            grant.access_token.clone(),
        ));
        Ok(grant.access_token)
    }
}

use crate::error::{Error, Result};

tokio::task_local! {
    static IDENTITY: Identity;
}

struct Identity {
    token: String,
    capability: String,
    trace: uuid::Uuid,
}

#[cfg(test)]
pub async fn scope<T>(token: String, capability: String, future: impl Future<Output = T>) -> T {
    traced_scope(token, capability, None, future).await
}

pub async fn traced_scope<T>(
    token: String,
    capability: String,
    trace: Option<uuid::Uuid>,
    future: impl Future<Output = T>,
) -> T {
    IDENTITY
        .scope(
            Identity {
                token,
                capability,
                trace: trace.unwrap_or_else(uuid::Uuid::now_v7),
            },
            future,
        )
        .await
}

#[derive(Clone)]
pub struct Gateway {
    http: reqwest::Client,
    origin: String,
    machine: Option<Arc<Machine>>,
}

// Each cloud stage has its own Platform machine client; local runs never get one.
fn platform_allowed(stage: Option<&str>, auth: Option<&str>) -> bool {
    matches!(stage, Some("production" | "development")) && auth == Some("true")
}

impl Gateway {
    pub fn from_env() -> anyhow::Result<Option<Self>> {
        let origin = std::env::var("AI_GATEWAY_ORIGIN").ok();
        if origin.as_deref() != Some(PLATFORM) {
            return Self::from_origin(origin.as_deref());
        }
        anyhow::ensure!(
            platform_allowed(
                std::env::var("ROAMIE_STAGE").ok().as_deref(),
                std::env::var("AUTH_ENABLED").ok().as_deref()
            ),
            "Platform requires an authenticated cloud stage"
        );
        let client = std::env::var("ROAMIE_GATEWAY_CLIENT_ID")?;
        let secret = std::env::var("ROAMIE_GATEWAY_CLIENT_SECRET")?;
        anyhow::ensure!(
            !client.is_empty() && secret.len() >= 16,
            "Missing gateway machine identity"
        );
        Ok(Some(Self {
            origin: PLATFORM.into(),
            machine: Some(Arc::new(Machine::new(TOKEN_URL.into(), client, secret))),
            http: reqwest::Client::builder()
                .no_proxy()
                .https_only(true)
                .redirect(reqwest::redirect::Policy::none())
                .build()?,
        }))
    }

    pub fn is_platform(&self) -> bool {
        self.machine.is_some()
    }

    fn from_origin(origin: Option<&str>) -> anyhow::Result<Option<Self>> {
        let Some(origin) = origin else {
            return Ok(None);
        };
        anyhow::ensure!(
            origin == "http://roamie-ai.agentgateway-system.svc.cluster.local:8080",
            "AI_GATEWAY_ORIGIN must be the private Kora gateway"
        );
        Ok(Some(Self {
            http: reqwest::Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .build()?,
            origin: origin.to_owned(),
            machine: None,
        }))
    }

    pub async fn post(
        &self,
        path: &str,
        body: Vec<u8>,
        deadline: Duration,
    ) -> Result<reqwest::Response> {
        if let Some(machine) = &self.machine {
            let allowed = IDENTITY.try_with(|identity| {
                !identity.token.is_empty()
                    && (path == "/v1/chat/completions"
                        || (path == "/v1/speech"
                            && matches!(identity.capability.as_str(), "talk/speech" | "talk/turn")))
            });
            if !allowed.unwrap_or(false) {
                return Err(Error::Unavailable("AI gateway identity or capability"));
            }
            let token = machine.access(&self.http).await?;
            return self
                .http
                .post(format!("{}{path}", self.origin))
                .bearer_auth(token)
                .header("x-roamie-trace", IDENTITY.with(|i| i.trace.to_string()))
                .header(reqwest::header::CONTENT_TYPE, "application/json")
                .timeout(deadline)
                .body(body)
                .send()
                .await
                .map_err(|_| Error::Unavailable("AI gateway"));
        }
        let (token, capability) = IDENTITY
            .try_with(|identity| (identity.token.clone(), identity.capability.clone()))
            .map_err(|_| Error::Unavailable("AI gateway identity"))?;
        self.http
            .post(format!("{}{path}", self.origin))
            .bearer_auth(token)
            .header("x-roamie-ai-service", "roamie-api")
            .header("x-roamie-ai-capability", capability)
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .timeout(deadline)
            .body(body)
            .send()
            .await
            .map_err(|_| Error::Unavailable("AI gateway"))
    }

    #[cfg(test)]
    pub fn camera_fixture(origin: String) -> Self {
        let mut gateway = Self::for_test(origin.clone());
        gateway.machine = Some(Arc::new(Machine::new(
            format!("{origin}/oauth2/token"),
            "fixture".into(),
            "fixture-secret".into(),
        )));
        gateway
    }

    #[cfg(test)]
    pub fn for_test(origin: String) -> Self {
        Self {
            http: reqwest::Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .unwrap(),
            origin,
            machine: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{http::HeaderMap, routing::post, Json, Router};
    use serde_json::Value;

    #[test]
    fn gateway_origin_cannot_redirect_credentials_to_another_service() {
        for origin in [
            "https://evil.invalid",
            "http://roamie-api:8080",
            "",
            "http://roamie-ai.agentgateway-system.svc.cluster.local:8080?key=x",
        ] {
            assert!(Gateway::from_origin(Some(origin)).is_err(), "{origin}");
        }
        assert!(Gateway::from_origin(Some(
            "http://roamie-ai.agentgateway-system.svc.cluster.local:8080"
        ))
        .unwrap()
        .is_some());
        assert!(Gateway::from_origin(None).unwrap().is_none());
    }

    #[tokio::test]
    async fn gateway_requests_require_verified_request_context_and_keep_accounts_separate() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let app = Router::new().route("/v1/decisions", post(|headers: HeaderMap, Json(body): Json<Value>| async move {
            assert_eq!(headers["x-roamie-ai-service"], "roamie-api");
            assert_eq!(headers["x-roamie-ai-capability"], "receipts/extract");
            assert!(headers.get("x-roamie-user-id").is_none());
            Json(serde_json::json!({"token":headers["authorization"].to_str().unwrap(),"body":body}))
        }));
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let client = Gateway {
            http: reqwest::Client::new(),
            origin,
            machine: None,
        };
        assert!(client
            .post("/v1/decisions", b"{}".to_vec(), Duration::from_secs(1))
            .await
            .is_err());
        let call = |token: &str| {
            scope(token.into(), "receipts/extract".into(), async {
                client
                    .post("/v1/decisions", b"{}".to_vec(), Duration::from_secs(1))
                    .await
                    .unwrap()
                    .json::<Value>()
                    .await
                    .unwrap()
            })
        };
        let (a, b) = tokio::join!(call("account-a"), call("account-b"));
        assert_eq!(a["token"], "Bearer account-a");
        assert_eq!(b["token"], "Bearer account-b");
        assert!(client
            .post("/v1/decisions", b"{}".to_vec(), Duration::from_secs(1))
            .await
            .is_err());
        server.abort();
        let _ = server.await;
    }
}

#[cfg(test)]
mod platform_tests {
    use super::*;

    #[test]
    fn platform_needs_an_authenticated_cloud_stage() {
        assert!(platform_allowed(Some("production"), Some("true")));
        assert!(platform_allowed(Some("development"), Some("true")));
        assert!(!platform_allowed(Some("development"), Some("false")));
        assert!(!platform_allowed(Some("local"), Some("true")));
        assert!(!platform_allowed(None, Some("true")));
    }
    use axum::{http::HeaderMap, routing::post, Json, Router};
    use serde_json::{json, Value};
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };

    #[tokio::test]
    async fn platform_chat_uses_cached_machine_auth_for_text_and_speech() {
        let requests = Arc::new(AtomicUsize::new(0));
        let count = requests.clone();
        let app=Router::new()
          .route("/oauth2/token",post(move |headers:HeaderMap,body:String|async move{
            assert!(headers["authorization"].to_str().unwrap().starts_with("Basic "));
            assert!(body.contains("grant_type=client_credentials") && body.contains("scope=agentgateway%2Finvoke"));
            count.fetch_add(1,Ordering::SeqCst);
            Json(json!({"access_token":"fixture-machine","token_type":"Bearer","expires_in":1800}))
          }))
          .route("/v1/speech",post(|headers:HeaderMap,Json(body):Json<Value>|async move{
            assert_eq!(headers["authorization"],"Bearer fixture-machine");
            assert_eq!(body,json!({"text":"ଧନ୍ୟବାଦ","voice":"Sulafat"}));
            Json(json!({"candidates":[]}))
          }))
          .route("/v1/chat/completions",post(|headers:HeaderMap,Json(body):Json<Value>|async move{
            assert_eq!(headers["authorization"],"Bearer fixture-machine");
            assert_eq!(body["model"],"vertex-chat");
            let content = &body["messages"][1]["content"];
            if content.is_array() {
                assert_eq!(content[0],json!({"type":"input_audio","input_audio":{"format":"mp3","data":"SUQzBAAA"}}));
                assert_eq!(content[1],json!({"type":"text","text":"context"}));
            } else {
                assert_eq!(content,"hello");
            }
            assert_eq!(body["response_format"]["json_schema"]["schema"]["type"],"object");
            assert_eq!(body["max_tokens"],2048);
            assert!(body.get("thinking_config").is_none());
            Json(json!({"choices":[{"message":{"content":"{\"answer\":\"OK\"}"}}]}))
          }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let mut gateway = Gateway::for_test(origin.clone());
        gateway.machine = Some(Arc::new(Machine::new(
            format!("{origin}/oauth2/token"),
            "fixture".into(),
            "fixture-secret".into(),
        )));
        assert!(gateway
            .post("/v1/chat/completions", vec![], Duration::from_secs(1))
            .await
            .is_err());
        let model = crate::gemini::Gemini::with_gateway(gateway.clone());
        let odia = crate::lang::Lang::parse("or").unwrap();
        for (capability, allowed) in [
            ("translate", false),
            ("talk/speech", true),
            ("talk/turn", true),
        ] {
            let response = scope(
                "customer".into(),
                capability.into(),
                model.speech("ଧନ୍ୟବାଦ", &odia, crate::speech::Voice::Female),
            )
            .await;
            assert_eq!(response.is_ok(), allowed);
        }
        for customer in ["customer-a", "customer-b"] {
            let result: Value = scope(
                customer.into(),
                "translate".into(),
                model.json(
                    "test",
                    vec![json!({"text":"hello"})],
                    json!({"type":"OBJECT"}),
                ),
            )
            .await
            .unwrap();
            assert_eq!(result["answer"], "OK");
        }
        scope(
            "customer".into(),
            "talk/turn".into(),
            model.json::<Value>(
                "transcribe",
                vec![
                    json!({"inlineData":{"mimeType":"audio/mpeg","data":"SUQzBAAA"}}),
                    json!({"text":"context"}),
                ],
                json!({"type":"OBJECT"}),
            ),
        )
        .await
        .unwrap();
        assert_eq!(requests.load(Ordering::SeqCst), 1);
        assert!(scope(
            "customer".into(),
            "talk".into(),
            model.json::<Value>(
                "test",
                vec![json!({"inlineData":{}})],
                json!({"type":"OBJECT"})
            )
        )
        .await
        .is_err());
        assert!(scope(
            "customer".into(),
            "decisions".into(),
            gateway.post("/v1/decisions", vec![], Duration::from_secs(1))
        )
        .await
        .is_err());
        server.abort();
    }
}

#[cfg(all(test, media_tests))]
#[tokio::test]
async fn verified_short_reply_reaches_studio_in_the_translated_language() {
    use axum::{
        body::{to_bytes, Body},
        http::Request,
        routing::post,
        Json, Router,
    };
    use base64::Engine;
    use serde_json::{json, Value};
    use tower::ServiceExt;

    use std::sync::atomic::{AtomicUsize, Ordering};
    let counts = Arc::new([const { AtomicUsize::new(0) }; 3]);
    let requests = counts.clone();
    let provider = Router::new()
        .route("/oauth2/token",post(|| async {Json(json!({"access_token":"fixture-machine","token_type":"Bearer","expires_in":1800}))}))
        .route("/v1/chat/completions",post(move |Json(body):Json<Value>| {let requests=requests.clone();async move {
            let properties=&body["response_format"]["json_schema"]["schema"]["properties"];
            let answer=if properties.get("speaker_voice").is_some() {
                requests[0].fetch_add(1,Ordering::SeqCst);
                let audio=&body["messages"][1]["content"][0]["input_audio"];
                assert_eq!(audio["format"],"mp3");
                assert!(audio["data"].as_str().unwrap().starts_with("SUQz"));
                json!({"language":"en","transcript":"Yes","confidence":0.99,"speaker_voice":"higher"})
            } else if properties.get("translation").is_some() {
                assert!(body["messages"][0]["content"].as_str().unwrap().contains("Hindi"));
                assert!(!body["messages"][0]["content"].as_str().unwrap().contains("Odia"));
                requests[1].fetch_add(1,Ordering::SeqCst);
                json!({"translation":"हाँ","romanized":"haan","source_romanized":"","alternatives":[]})
            } else {
                let index=requests[2].fetch_add(1,Ordering::SeqCst);
                assert!(properties.get("choice").is_some());
                json!({"choice":if index==2 {"review"} else {"accept"}})
            };
            Json(json!({"choices":[{"message":{"content":answer.to_string()}}]}))
        }}))
        .route("/v1/speech",post(|Json(body):Json<Value>|async move{
            assert_eq!(body,json!({"text":"हाँ","voice":"Sulafat"}));
            Json(json!({"candidates":[{"content":{"parts":[{"inlineData":{"mimeType":"audio/L16;codec=pcm;rate=24000","data":"AQD//w=="}}]}}]}))
        }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, provider).await.unwrap() });
    let mut gateway = Gateway::for_test(origin.clone());
    gateway.machine = Some(Arc::new(Machine::new(
        format!("{origin}/oauth2/token"),
        "fixture".into(),
        "fixture-secret".into(),
    )));
    let mut state = crate::tests::state("http://unused", "http://unused", None);
    let owner = Arc::get_mut(&mut state).unwrap();
    owner.development_auth_disabled = false;
    owner.auth = Some(crate::auth_tests::verifier(crate::auth_tests::profile()).0);
    owner.ai = Some(crate::gemini::Gemini::with_gateway(gateway.clone()));
    owner.jev = Some(crate::decisions::Jev::with_gateway(gateway));
    let app = crate::router(state);
    let send = |path: &str, payload: Value| {
        app.clone().oneshot(
            Request::post(path)
                .header(
                    "authorization",
                    format!("Bearer {}", crate::auth_tests::token(json!({}))),
                )
                .header("content-type", "application/json")
                .body(Body::from(payload.to_string()))
                .unwrap(),
        )
    };
    let base64 = base64::engine::general_purpose::STANDARD;
    let recording = base64.encode(include_bytes!("../testdata/short-en.m4a"));
    let response = send(
        "/v1/talk/turn",
        json!({"mine":"en","partner":"hi","audio":{"data":recording,"mimeType":"audio/mp4"}}),
    )
    .await
    .unwrap();
    assert_eq!(response.status(), 200);
    assert!(response.headers().get("server-timing").is_some());
    let turn: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 8192).await.unwrap()).unwrap();
    assert_eq!(turn["studioVoice"], true);
    assert_eq!(turn["reviewRequired"], false);
    assert_eq!(turn["target"], "hi");
    let response = send(
        "/v1/talk/speech",
        json!({"text":turn["translation"],"language":turn["target"],"voice":turn["voice"]}),
    )
    .await
    .unwrap();
    assert_eq!(response.status(), 200);
    let audio: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 8192).await.unwrap()).unwrap();
    assert_eq!(audio["mimeType"], "audio/wav");
    let bytes = base64.decode(audio["data"].as_str().unwrap()).unwrap();
    assert_eq!(&bytes[24..28], &24000u32.to_le_bytes());
    assert_eq!(&bytes[44..], &[1, 0, 255, 255]);
    // Use a real short speech fixture and the same canonical mono layout as
    // the phone, with no network calls outside the loopback provider.
    use std::io::Write;
    let pcm = std::process::Command::new("ffmpeg")
        .args([
            "-loglevel",
            "error",
            "-i",
            "testdata/short-en.m4a",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-f",
            "s16le",
            "pipe:1",
        ])
        .output()
        .unwrap();
    assert!(pcm.status.success());
    let mut wav =
        b"RIFF____WAVEfmt \x10\0\0\0\x01\0\x01\0\x80\x3e\0\0\0\x7d\0\0\x02\0\x10\0data____"
            .to_vec();
    let n = pcm.stdout.len() as u32;
    wav[4..8].copy_from_slice(&(n + 36).to_le_bytes());
    wav[40..44].copy_from_slice(&n.to_le_bytes());
    wav.extend_from_slice(&pcm.stdout);
    let mut gz = flate2::write::GzEncoder::new(
        b"{\"mine\":\"en\",\"partner\":\"hi\",\"playback\":\"match\"}\n".to_vec(),
        flate2::Compression::fast(),
    );
    gz.write_all(&wav).unwrap();
    let packet = gz.finish().unwrap();
    let replay = || {
        app.clone().oneshot(
            Request::post("/v1/talk/turn")
                .header(
                    "authorization",
                    format!("Bearer {}", crate::auth_tests::token(json!({}))),
                )
                .header("content-type", "application/octet-stream")
                .body(Body::from(packet.clone()))
                .unwrap(),
        )
    };
    let response = replay().await.unwrap();
    assert_eq!(response.status(), 200);
    let fast: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 8192).await.unwrap()).unwrap();
    assert_eq!(fast["prepared"]["text"], "हाँ");
    assert_eq!(fast["prepared"]["voice"], "female");
    assert_eq!(fast["prepared"]["audio"], audio);
    assert!(turn.get("prepared").is_none());
    assert_eq!(
        counts.each_ref().map(|c| c.load(Ordering::SeqCst)),
        [2, 1, 2],
        "both recordings need recognition and review, only the first needs translation"
    );
    let flagged = replay().await.unwrap();
    assert_eq!(flagged.status(), 200);
    let flagged: Value =
        serde_json::from_slice(&to_bytes(flagged.into_body(), 8192).await.unwrap()).unwrap();
    assert!(flagged.get("prepared").is_none());
    assert_eq!(replay().await.unwrap().status(), 200);
    assert_eq!(
        counts.each_ref().map(|c| c.load(Ordering::SeqCst)),
        [4, 2, 4],
        "after a failed review the next recording must get a fresh translation"
    );
    server.abort();
}

#[tokio::test]
async fn trace_is_opaque_and_scoped_to_one_request() {
    let id = uuid::Uuid::now_v7();
    traced_scope("fixture".into(), "talk/turn".into(), Some(id), async {
        assert_eq!(IDENTITY.with(|i| i.trace), id);
    })
    .await;
    assert!(IDENTITY.try_with(|i| i.trace).is_err());
}
