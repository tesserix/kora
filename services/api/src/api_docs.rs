use crate::{auth::PublicConfig, AppState};
use axum::{
    extract::State,
    http::header,
    response::{IntoResponse, Response},
    Json,
};
use schemars::{
    gen::{SchemaGenerator, SchemaSettings},
    JsonSchema,
};
use serde_json::{json, Map, Value};
use std::sync::Arc;

const CALLBACK: &str = include_str!("../docs/oauth2-redirect.html");

fn asset(body: &'static str, mime: &'static str, state: &AppState) -> Response {
    let mut response = (
        [
            (header::CONTENT_TYPE, mime),
            (header::CACHE_CONTROL, "no-store"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (header::REFERRER_POLICY, "no-referrer"),
        ],
        body,
    )
        .into_response();
    let origin = state
        .auth
        .as_ref()
        .and_then(|verifier| verifier.public_configuration())
        .and_then(|config| reqwest::Url::parse(&config.token_endpoint).ok())
        .map(|url| url.origin().ascii_serialization())
        .unwrap_or_else(|| crate::auth::DEVELOPMENT_HOSTED.into());
    let csp = format!("default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' {origin}; base-uri 'none'; frame-ancestors 'none'; form-action 'self' {origin}");
    let Ok(csp) = csp.parse() else {
        return axum::http::StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    response
        .headers_mut()
        .insert(header::CONTENT_SECURITY_POLICY, csp);
    response
}

pub async fn index(State(state): State<Arc<AppState>>) -> Response {
    asset(
        include_str!("../docs/index.html"),
        "text/html; charset=utf-8",
        &state,
    )
}
pub async fn bundle(State(state): State<Arc<AppState>>) -> Response {
    asset(
        concat!(
            include_str!("../docs/swagger-ui-bundle.js"),
            "\n",
            include_str!("../docs/init.js")
        ),
        "text/javascript; charset=utf-8",
        &state,
    )
}
pub async fn stylesheet(State(state): State<Arc<AppState>>) -> Response {
    asset(
        include_str!("../docs/swagger-ui.css"),
        "text/css; charset=utf-8",
        &state,
    )
}
pub async fn callback(State(state): State<Arc<AppState>>) -> Response {
    asset(CALLBACK, "text/html; charset=utf-8", &state)
}

pub async fn callback_script(State(state): State<Arc<AppState>>) -> Response {
    asset(
        include_str!("../docs/oauth2-redirect.js"),
        "text/javascript; charset=utf-8",
        &state,
    )
}

fn body<T: JsonSchema>(generator: &mut SchemaGenerator) -> Value {
    json!({"required":true,"content":{"application/json":{"schema":generator.subschema_for::<T>()}}})
}

fn add(
    paths: &mut Map<String, Value>,
    path: &str,
    method: &str,
    tag: &str,
    summary: &str,
    body: Option<Value>,
) {
    let mut operation = json!({"summary":summary,"tags":[tag],"responses":{
        "2XX":{"description":"Successful response"},
        "400":{"description":"Invalid input"},"401":{"description":"Sign in required"},
        "403":{"description":"Account or ownership not authorized"},"404":{"description":"Resource not found"},
        "409":{"description":"Revision conflict"},"413":{"description":"Payload too large"},
        "429":{"description":"Retry after reducing request rate"},"503":{"description":"Feature or dependency unavailable"}}});
    if let Some(body) = body {
        operation["requestBody"] = body;
    }
    let parameters: Vec<Value> = path
        .split('/')
        .filter_map(|segment| segment.strip_prefix('{').and_then(|s| s.strip_suffix('}')))
        .map(|name| json!({"name":name,"in":"path","required":true,"schema":{"type":"string"}}))
        .collect();
    if !parameters.is_empty() {
        operation["parameters"] = json!(parameters);
    }
    if tag == "Health" || tag == "Configuration" {
        operation["security"] = json!([]);
    }
    if tag == "AI (deferred in AWS dev)" {
        operation["description"] = json!("AI-dependent functionality is deferred on AWS development. Sign-in is still required; a valid request can return 503 while its provider is unavailable.");
    }
    paths.entry(path.to_owned()).or_insert_with(|| json!({}))[method] = operation;
}

pub async fn specification(State(state): State<Arc<AppState>>) -> impl IntoResponse {
    let config = state.auth.as_ref().and_then(|v| v.public_configuration());
    (
        [
            (header::CACHE_CONTROL, "no-store"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        Json(document(config.as_ref())),
    )
}

fn document(config: Option<&PublicConfig>) -> Value {
    let mut settings = SchemaSettings::draft2019_09();
    settings.definitions_path = "#/components/schemas/".into();
    let mut generator = settings.into_generator();
    let mut paths = Map::new();
    macro_rules! route {
        ($path:expr,$method:expr,$tag:expr,$summary:expr) => {
            add(&mut paths, $path, $method, $tag, $summary, None);
        };
        ($path:expr,$method:expr,$tag:expr,$summary:expr,$request:ty) => {
            add(
                &mut paths,
                $path,
                $method,
                $tag,
                $summary,
                Some(body::<$request>(&mut generator)),
            );
        };
    }
    route!("/healthz", "get", "Health", "Process health");
    route!("/readyz", "get", "Health", "Database readiness");
    route!(
        "/v1/auth/config",
        "get",
        "Configuration",
        "Public sign-in configuration"
    );
    route!("/v1/auth/me", "get", "Account", "Current verified account");
    route!("/v1/auth/avatar", "put", "Account", "Choose profile avatar");
    route!(
        "/v1/auth/deletion-request",
        "get",
        "Account",
        "Read account deletion request"
    );
    route!(
        "/v1/auth/deletion-request",
        "post",
        "Account",
        "Request account deletion"
    );
    route!("/v1/groups", "get", "Groups", "List accessible groups");
    route!(
        "/v1/groups",
        "post",
        "Groups",
        "Create a group",
        crate::group_budget_api::Create
    );
    route!(
        "/v1/groups/{id}",
        "get",
        "Groups",
        "Read an accessible group"
    );
    route!(
        "/v1/groups/{id}/join",
        "post",
        "Groups",
        "Accept a group invitation"
    );
    route!(
        "/v1/groups/{id}/commands",
        "post",
        "Groups",
        "Apply a revision-checked group change",
        crate::group_budget_api::Command
    );
    route!(
        "/v1/trips/{trip}/profile",
        "get",
        "Travel profiles",
        "Read current travel preferences"
    );
    route!(
        "/v1/trips/{trip}/profile",
        "put",
        "Travel profiles",
        "Save travel preferences with revision check",
        crate::travel_profiles::SaveRequest
    );
    route!(
        "/v1/trips/{trip}/planning",
        "get",
        "AI (deferred in AWS dev)",
        "Read planning job"
    );
    route!(
        "/v1/trips/{trip}/planning",
        "post",
        "AI (deferred in AWS dev)",
        "Enqueue planning job",
        crate::trip_manager::Request
    );
    route!(
        "/v1/trips/{trip}/planning",
        "delete",
        "AI (deferred in AWS dev)",
        "Cancel planning job",
        crate::planning_jobs::Cancellation
    );
    route!(
        "/v1/trip-manager",
        "post",
        "AI (deferred in AWS dev)",
        "Invoke trip specialist",
        crate::trip_manager::Request
    );
    route!(
        "/v1/destinations/search",
        "post",
        "Destinations",
        "Search travel destinations",
        crate::destinations::Search
    );
    route!(
        "/v1/ask",
        "post",
        "Ask",
        "Answer a travel question in conversation",
        crate::ask::Ask
    );
    route!(
        "/v1/memories/caption",
        "post",
        "Memories",
        "Draft a postcard line from destination and note",
        crate::postcards::Caption
    );
    route!(
        "/v1/trips/{trip}/postcard",
        "put",
        "Memories",
        "Store a private JPEG postcard for 30 days",
        crate::postcards::Upload
    );
    route!(
        "/v1/trips/{trip}/postcard",
        "get",
        "Memories",
        "Read the current private postcard"
    );
    route!(
        "/v1/trips/{trip}/postcard",
        "delete",
        "Memories",
        "Remove the current private postcard"
    );
    route!("/v1/nearby", "get", "Destinations", "Find nearby places");
    route!(
        "/v1/fx",
        "get",
        "Currency",
        "Reference currency exchange rates"
    );
    route!(
        "/v1/memories/capabilities",
        "post",
        "Memories",
        "Available rendering features"
    );
    route!(
        "/v1/memories/render",
        "post",
        "Memories",
        "Render a private memory video",
        crate::memories::MemoryRequest
    );
    paths["/v1/memories/render"]["post"]["responses"]["2XX"]["content"] =
        json!({"video/mp4":{"schema":{"type":"string","format":"binary"}}});
    route!(
        "/v1/talk/live",
        "post",
        "AI (deferred in AWS dev)",
        "Reserve one gateway recognition turn"
    );
    route!(
        "/v1/talk/turn",
        "post",
        "AI (deferred in AWS dev)",
        "Translate a conversation turn",
        crate::talk::TurnRequest
    );
    paths["/v1/talk/turn"]["post"]["requestBody"]["content"]["application/octet-stream"] = json!({
        "schema":{"type":"string","format":"binary"},
        "description":"UTF-8 JSON turn metadata without text, audio or prior turns, LF, then one gzip member containing a 16 kHz mono 16-bit PCM WAV."
    });
    route!(
        "/v1/translate/text",
        "post",
        "AI (deferred in AWS dev)",
        "Translate text",
        crate::translate::TextRequest
    );
    route!(
        "/v1/talk/speech",
        "post",
        "AI (deferred in AWS dev)",
        "Generate speech",
        crate::speech::Request
    );
    route!(
        "/v1/signs/translate",
        "post",
        "AI (deferred in AWS dev)",
        "Read a photographed sign",
        crate::signs::SignRequest
    );
    route!(
        "/v1/receipts/extract",
        "post",
        "AI (deferred in AWS dev)",
        "Parse a receipt",
        crate::receipts::ReceiptRequest
    );
    route!(
        "/v1/statements/extract",
        "post",
        "AI (deferred in AWS dev)",
        "Parse a statement",
        crate::statements::StatementRequest
    );
    route!(
        "/v1/auth/audit",
        "get",
        "Account",
        "Read your private account audit history"
    );
    route!(
        "/v1/reference/trip-styles",
        "get",
        "Travel profiles",
        "List supported travel styles"
    );
    route!(
        "/v1/trips/plan",
        "post",
        "AI (deferred in AWS dev)",
        "Create a travel plan",
        crate::trips::PlanRequest
    );
    let nearby = generator.subschema_for::<crate::nearby::Query>();
    let schema = generator
        .definitions()
        .get(
            nearby
                .into_object()
                .reference
                .as_ref()
                .unwrap()
                .trim_start_matches("#/components/schemas/"),
        )
        .unwrap();
    let object = schema.clone().into_object().object.unwrap();
    paths["/v1/nearby"]["get"]["parameters"] = json!(object.properties.iter().map(|(name,schema)|json!({"name":name,"in":"query","required":object.required.contains(name),"schema":schema})).collect::<Vec<_>>());
    paths["/v1/fx"]["get"]["parameters"] = json!([{"name":"base","in":"query","required":true,"schema":{"type":"string","pattern":"^[A-Za-z]{3}$"}}]);
    paths["/v1/groups"]["get"]["parameters"] = json!([{"name":"after","in":"query","required":false,"schema":{"type":"string","format":"uuid"}}]);
    let scopes = json!({"openid":"Verify account identity","email":"Verified email","profile":"Account profile"});
    let hosted = crate::auth::DEVELOPMENT_HOSTED;
    let authorization_url = config.map_or_else(
        || format!("{hosted}/oauth2/authorize"),
        |c| c.authorization_endpoint.clone(),
    );
    let token_url = config.map_or_else(
        || format!("{hosted}/oauth2/token"),
        |c| c.token_endpoint.clone(),
    );
    json!({"openapi":"3.1.0","info":{"title":"Kora API","version":env!("CARGO_PKG_VERSION"),"description":"Sign in with Google using Authorize (authorization code with PKCE). API requests use your verified Kora account and enforce ownership. AI-dependent flows remain deferred on AWS development. Destructive operations modify development data."},
        "servers":[{"url":"/"}],"security":[{"google":["openid","email","profile"]},{"bearer":[]}],"paths":paths,
        "components":{"schemas":generator.take_definitions(),"securitySchemes":{
            "bearer":{"type":"http","scheme":"bearer","bearerFormat":"JWT"},
            "google":{"type":"oauth2","description":"Google sign-in through Kora's Cognito pool; public client using S256 PKCE, no client secret.","flows":{"authorizationCode":{"authorizationUrl":authorization_url,"tokenUrl":token_url,"scopes":scopes}}}}}})
}

#[cfg(test)]
mod cognito_docs_tests {
    use super::*;
    #[test]
    fn cognito_spec_uses_hosted_endpoints_and_only_supported_scopes() {
        let hosted = "https://kora-development-737498657979.auth.ap-south-1.amazoncognito.com";
        let config = PublicConfig {
            provider: "cognito".into(),
            issuer: "https://cognito-idp.ap-south-1.amazonaws.com/ap-south-1_VLy4QDVv9".into(),
            authorization_endpoint: format!("{hosted}/oauth2/authorize"),
            token_endpoint: format!("{hosted}/oauth2/token"),
            client_ids: json!({"ios":"ios","android":"android"}),
            providers: json!({"google":"Google"}),
            browser_client_id: Some("browser".into()),
        };
        let spec = document(Some(&config));
        let flow = &spec["components"]["securitySchemes"]["google"]["flows"]["authorizationCode"];
        assert_eq!(
            flow["authorizationUrl"],
            format!("{hosted}/oauth2/authorize")
        );
        assert_eq!(flow["tokenUrl"], format!("{hosted}/oauth2/token"));
        assert_eq!(flow["scopes"].as_object().unwrap().len(), 3);
    }
}
