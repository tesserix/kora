//! Revokes Sign in with Apple when an account is deleted (ADR-0028).
use crate::error::{Error, Result};
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine,
};
use jsonwebtoken::{encode, Algorithm, EncodingKey, Header};
use serde_json::{json, Value};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

// The native app's bundle ID, which is the client the app's codes are issued to.
const CLIENT_ID: &str = "app.tesserix.kora";

fn unavailable() -> Error {
    Error::Unavailable("Apple sign-in removal")
}

pub struct Apple {
    pub url: String,
    pub team_id: String,
    pub key_id: String,
    pub private_key: String,
}

impl Apple {
    pub fn from_env() -> Option<Self> {
        let env = |name: &str| std::env::var(name).ok().filter(|v| !v.is_empty());
        Some(Self {
            url: "https://appleid.apple.com".into(),
            team_id: env("APPLE_TEAM_ID")?,
            key_id: env("APPLE_KEY_ID")?,
            private_key: env("APPLE_PRIVATE_KEY")?,
        })
    }

    fn client_secret(&self) -> Result<String> {
        let body: String = self
            .private_key
            .lines()
            .filter(|line| !line.starts_with("-----"))
            .flat_map(|line| line.chars().filter(|c| !c.is_whitespace()))
            .collect();
        let der = STANDARD.decode(body).map_err(|_| unavailable())?;
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| unavailable())?
            .as_secs();
        let mut header = Header::new(Algorithm::ES256);
        header.kid = Some(self.key_id.clone());
        let claims = json!({"iss":self.team_id,"iat":now,"exp":now+300,"aud":"https://appleid.apple.com","sub":CLIENT_ID});
        encode(&header, &claims, &EncodingKey::from_ec_der(&der)).map_err(|_| unavailable())
    }

    /// Exchanges a fresh authorisation code, then revokes it if it belongs to this traveller.
    pub async fn revoke(&self, code: &str, apple_subject: &str) -> Result<()> {
        if code.is_empty() || code.len() > 2048 {
            return Err(unavailable());
        }
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(8))
            .build()
            .map_err(|_| unavailable())?;
        let secret = self.client_secret()?;
        let response = client
            .post(format!("{}/auth/token", self.url))
            .form(&[
                ("client_id", CLIENT_ID),
                ("client_secret", &secret),
                ("code", code),
                ("grant_type", "authorization_code"),
            ])
            .send()
            .await
            .map_err(|_| unavailable())?;
        if !response.status().is_success() {
            return Err(unavailable());
        }
        let tokens: Value = response.json().await.map_err(|_| unavailable())?;
        // Received straight from Apple over TLS, so the payload is read without re-verifying.
        let owner = tokens["id_token"]
            .as_str()
            .and_then(|token| token.split('.').nth(1))
            .and_then(|part| URL_SAFE_NO_PAD.decode(part).ok())
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
        if owner.is_none_or(|claims| claims["sub"] != apple_subject) {
            return Err(unavailable());
        }
        let refresh = tokens["refresh_token"].as_str().ok_or_else(unavailable)?;
        let response = client
            .post(format!("{}/auth/revoke", self.url))
            .form(&[
                ("client_id", CLIENT_ID),
                ("client_secret", &secret),
                ("token", refresh),
                ("token_type_hint", "refresh_token"),
            ])
            .send()
            .await
            .map_err(|_| unavailable())?;
        if !response.status().is_success() {
            return Err(unavailable());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use aws_lc_rs::signature::{EcdsaKeyPair, ECDSA_P256_SHA256_FIXED_SIGNING};
    use std::sync::{Arc, Mutex};

    async fn fake() -> (Apple, Arc<Mutex<Vec<(String, String)>>>) {
        let calls = Arc::new(Mutex::new(Vec::new()));
        let seen = calls.clone();
        let app = axum::Router::new().fallback(move |uri: axum::http::Uri, body: String| {
            let seen = seen.clone();
            async move {
                seen.lock().unwrap().push((uri.path().to_owned(), body));
                let id = format!("x.{}.y", URL_SAFE_NO_PAD.encode(r#"{"sub":"000.abc"}"#));
                json!({"id_token":id,"refresh_token":"apple-refresh"}).to_string()
            }
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let key = EcdsaKeyPair::generate(&ECDSA_P256_SHA256_FIXED_SIGNING).unwrap();
        let der = STANDARD.encode(key.to_pkcs8v1().unwrap().as_ref());
        let apple = Apple {
            url,
            team_id: "TEAM".into(),
            key_id: "KEY".into(),
            private_key: format!("-----BEGIN PRIVATE KEY-----\n{der}\n-----END PRIVATE KEY-----\n"),
        };
        (apple, calls)
    }

    #[tokio::test]
    async fn exchanges_the_code_then_revokes_the_refresh_token() {
        let (apple, calls) = fake().await;
        apple.revoke("one-time", "000.abc").await.unwrap();
        let calls = calls.lock().unwrap();
        assert_eq!(calls[0].0, "/auth/token");
        assert!(calls[0].1.contains("code=one-time"));
        assert!(calls[0].1.contains("client_id=app.tesserix.kora"));
        assert_eq!(calls[1].0, "/auth/revoke");
        assert!(calls[1].1.contains("token=apple-refresh"));
    }

    #[tokio::test]
    async fn never_revokes_another_apple_account() {
        let (apple, calls) = fake().await;
        assert!(apple.revoke("one-time", "999.other").await.is_err());
        assert_eq!(calls.lock().unwrap().len(), 1);
    }
}
