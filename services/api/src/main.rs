mod account_deletion;
mod account_erasure;
mod accounts;
mod admin;
#[cfg(test)]
mod admin_tests;
mod api_docs;
mod apple;
mod ask;
mod audio;
#[cfg(test)]
mod audit_tests;
mod auth;
#[cfg(test)]
mod auth_tests;
mod cache;
mod database;
mod decisions;
mod destinations;
mod docs_login;
mod documents;
#[cfg(test)]
mod erasure_tests;
mod error;
mod fx;
mod gateway;
mod gemini;
mod glossary;
mod group_budget;
mod group_budget_api;
mod journeys;
mod lambda;
mod lang;
mod local_media;
mod mail;
mod memories;
mod money;
mod nearby;
mod ocr;
mod phrasebook;
mod planning_jobs;
mod postcards;
mod privacy;
mod rate_limit;
mod receipts;
mod regional_manager;
mod runtime;
mod scheduled_erasure;
mod signs;
mod speech;
mod statements;
mod talk;
#[cfg(test)]
mod tests;
mod translate;
mod translation;
mod travel_mcp;
mod travel_profiles;
mod trip_manager;
mod trips;

use std::sync::Arc;
use std::time::Duration;

use axum::extract::{Extension, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, post, put};
use axum::{Json, Router};
use serde::Deserialize;
use tower_http::limit::RequestBodyLimitLayer;
use tower_http::timeout::TimeoutLayer;
use tower_http::trace::TraceLayer;

use error::{Error, Result};

struct AppState {
    limits: rate_limit::Limits,
    mail: Option<mail::Sender>,
    trip_manager: Option<trip_manager::Manager>,
    travel_mcp_key: Option<String>,
    auth: Option<auth::Verifier>,
    development_auth_disabled: bool,
    database: Option<database::Database>,
    http: reqwest::Client,
    ai: Option<gemini::Gemini>,
    translation: translation::Translation,
    fx: fx::Fx,
    places: Option<nearby::Places>,
    ocr: Option<ocr::Ocr>,
    jev: Option<decisions::Jev>,
    memories: Option<memories::Renderer>,
    audio: audio::Gate,
    talk_turns: cache::Recent<talk::TurnResponse>,
    spoken_translations: cache::Recent<Option<(String, String)>>,
    detected_languages: cache::Recent<lang::Lang>,
    text_translations: cache::Recent<translate::TextResponse>,
    phrasebook: Option<phrasebook::Phrasebook>,
}

fn env_or(key: &str, default: &str) -> String {
    std::env::var(key).unwrap_or_else(|_| default.to_string())
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .json()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .init();

    // Admin mode reads no auth, gateway or provider configuration.
    if std::env::args().nth(1).as_deref() == Some("admin") {
        let database = database::Database::from_env(false)
            .await?
            .ok_or_else(|| anyhow::anyhow!("database configuration required"))?;
        let listener =
            tokio::net::TcpListener::bind(format!("0.0.0.0:{}", env_or("PORT", "8080"))).await?;
        axum::serve(listener, admin::router(database))
            .with_graceful_shutdown(shutdown())
            .await?;
        return Ok(());
    }

    let runtime = runtime::Runtime::from_env()?;

    let development_auth_disabled =
        auth::development_mode(&env_or("AUTH_ENABLED", "true"), cfg!(debug_assertions))?;
    let database = database::Database::from_env(development_auth_disabled).await?;
    anyhow::ensure!(
        cfg!(debug_assertions) || database.is_some(),
        "database configuration required in release builds"
    );
    if std::env::args().nth(1).as_deref() == Some("migrate") {
        database
            .as_ref()
            .ok_or_else(|| anyhow::anyhow!("database configuration required"))?
            .migrate()
            .await?;
        tracing::info!("database migrations complete");
        return Ok(());
    }
    let auth = if development_auth_disabled {
        None
    } else {
        Some(auth::Verifier::new(auth::Config::from_env()?)?)
    };
    let http = reqwest::Client::builder()
        .timeout(Duration::from_secs(25))
        .build()?;
    let gateway = if runtime.ai {
        gateway::Gateway::from_env()?
    } else {
        tracing::info!("AI intentionally deferred in authenticated development");
        None
    };
    anyhow::ensure!(
        !runtime.ai || gateway.is_some(),
        "AI_GATEWAY_ORIGIN required when AI is enabled"
    );
    let model = gemini::GATEWAY_MODEL;
    let ai = gateway.clone().map(gemini::Gemini::with_gateway);
    let translation = translation::Translation::new(gateway.clone());
    let places = std::env::var("PLACES_API_KEY")
        .ok()
        .filter(|k| !k.is_empty())
        .map(|key| nearby::Places {
            key,
            base: nearby::PLACES_BASE.into(),
        });
    if places.is_none() {
        tracing::warn!("PLACES_API_KEY unset; nearby will return 503");
    }
    let ocr = if runtime.ai && std::env::var("OCR_UPLOAD_URL").is_ok() {
        Some(ocr_from_env(&http)?)
    } else if ai.as_ref().is_some_and(gemini::Gemini::is_platform) {
        Some(ocr::Ocr::Local {
            owner: None,
            worker: (std::env::var("ROAMIE_PHOTO_OCR").as_deref() == Ok("enabled"))
                .then(|| {
                    reqwest::Client::builder()
                        .https_only(true)
                        .no_proxy()
                        .redirect(reqwest::redirect::Policy::none())
                        .build()
                })
                .transpose()?,
        })
    } else {
        None
    };
    let jev = gateway.map(decisions::Jev::with_gateway);
    anyhow::ensure!(
        ocr.is_none() || jev.is_some(),
        "AI_GATEWAY_ORIGIN required when OCR is configured"
    );
    let recall_ms: u64 = env_or("PHRASEBOOK_RECALL_MS", "150").parse()?;
    anyhow::ensure!(
        (1..=150).contains(&recall_ms),
        "PHRASEBOOK_RECALL_MS must be 1..=150"
    );
    let retriever = (std::env::var("ROAMIE_GLOSSARY").as_deref() == Ok("enabled"))
        .then(glossary::Retriever::new)
        .transpose()?
        .map(Arc::new);
    let phrasebook = database.as_ref().filter(|_| runtime.ai).map(|db| {
        phrasebook::Phrasebook::new(db.pool.clone(), model)
            .with_budget(Duration::from_millis(recall_ms))
            .with_retriever(retriever)
    });
    let audio = audio::Gate::new();
    audio
        .warm()
        .expect("speech detection runtime must initialize");
    let state = Arc::new(AppState {
        limits: rate_limit::Limits::new(),
        translation,
        mail: mail::Sender::from_env()?,
        trip_manager: if runtime.ai {
            trip_manager::Manager::from_env()?
        } else {
            None
        },
        travel_mcp_key: if runtime.ai {
            std::env::var("TRAVEL_MCP_API_KEY").ok()
        } else {
            None
        },
        auth,
        development_auth_disabled,
        database,
        ocr,
        jev,
        http,
        ai,
        fx: fx::Fx::new(fx::FX_BASE),
        places,
        memories: runtime.inline_video.then(memories::Renderer::new),
        audio,
        talk_turns: cache::Recent::default(),
        spoken_translations: cache::Recent::default(),
        detected_languages: cache::Recent::default(),
        text_translations: cache::Recent::default(),
        phrasebook,
    });

    let host = if development_auth_disabled {
        "127.0.0.1"
    } else {
        "0.0.0.0"
    };
    let addr = format!("{host}:{}", env_or("PORT", "8080"));
    let listener = tokio::net::TcpListener::bind(&addr).await?;
    tracing::info!(%addr, "roamie-api listening");
    let (jobs_stop, jobs_shutdown) = tokio::sync::watch::channel(false);
    let mut workers = tokio::task::JoinSet::new();
    if runtime.workers {
        workers.spawn(mail::run(state.clone(), jobs_shutdown.clone()));
        if runtime.ai {
            workers.spawn(planning_jobs::run(state.clone(), jobs_shutdown));
        }
    }
    let served = axum::serve(
        listener,
        router(state).into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .with_graceful_shutdown(async move {
        shutdown().await;
        let _ = jobs_stop.send(true);
    })
    .await;
    while let Some(worker) = workers.join_next().await {
        worker?;
    }
    served?;
    Ok(())
}

fn timeout(seconds: u64) -> TimeoutLayer {
    TimeoutLayer::with_status_code(StatusCode::GATEWAY_TIMEOUT, Duration::from_secs(seconds))
}

fn router(state: Arc<AppState>) -> Router {
    let v1 = Router::new()
        .route(
            "/groups",
            get(group_budget_api::list)
                .post(group_budget_api::create)
                .layer(RequestBodyLimitLayer::new(8192)),
        )
        .route("/groups/{id}", get(group_budget_api::get))
        .route("/groups/{id}/join", post(group_budget_api::join))
        .route(
            "/groups/{id}/commands",
            post(group_budget_api::command).layer(RequestBodyLimitLayer::new(16384)),
        )
        .route(
            "/trips/{trip}/planning",
            get(planning_jobs::get)
                .post(planning_jobs::start)
                .delete(planning_jobs::cancel)
                .layer(RequestBodyLimitLayer::new(32768)),
        )
        .route(
            "/trips/{trip}/profile",
            get(travel_profiles::get)
                .put(travel_profiles::put)
                .layer(RequestBodyLimitLayer::new(32768)),
        )
        // The gateway checks the live Cognito session and consumes a
        // shared admission token before opening a billable provider stream.
        .route(
            "/talk/live",
            post(|| async { StatusCode::NO_CONTENT }).layer(RequestBodyLimitLayer::new(32)),
        )
        .route("/talk/turn", post(talk_turn))
        .route(
            "/talk/speech",
            post(speech::synthesize).layer(RequestBodyLimitLayer::new(8192)),
        )
        .route("/translate/text", post(translate_text))
        .route("/destinations/search", post(destinations::search))
        .route("/nearby", get(nearby_search))
        .route("/fx", get(fx_latest))
        .route("/auth/me", get(accounts::me))
        .route(
            "/auth/avatar",
            put(accounts::set_avatar).layer(RequestBodyLimitLayer::new(256)),
        )
        .route("/auth/audit", get(accounts::audit))
        .route(
            "/auth/account",
            get(scheduled_erasure::status).delete(account_erasure::erase),
        )
        .route("/auth/account/restore", post(scheduled_erasure::restore))
        .route(
            "/auth/deletion-request",
            get(account_deletion::get)
                .post(account_deletion::create)
                .layer(RequestBodyLimitLayer::new(1024)),
        )
        .route("/reference/trip-styles", get(accounts::styles))
        .route("/trips/plan", post(trips::plan))
        .route("/journeys/trips", get(journeys::get_trips))
        .route(
            "/journeys/trips/{trip}",
            axum::routing::put(journeys::put_trip)
                .delete(journeys::remove_trip)
                .layer(RequestBodyLimitLayer::new(600_000)),
        )
        .route("/journeys/trips/{trip}/notes", get(journeys::get_notes))
        .route(
            "/journeys/trips/{trip}/notes/{id}",
            axum::routing::put(journeys::put_note)
                .delete(journeys::remove_note)
                .layer(RequestBodyLimitLayer::new(8192)),
        )
        .route(
            "/journeys/wallet",
            get(journeys::get_wallet)
                .put(journeys::put_wallet)
                .layer(RequestBodyLimitLayer::new(600_000)),
        )
        .route(
            "/trips/{trip}/postcard",
            get(postcards::load)
                .put(postcards::save)
                .delete(postcards::remove)
                .layer(RequestBodyLimitLayer::new(1350000)),
        )
        .route(
            "/ask",
            post(ask::ask).layer(RequestBodyLimitLayer::new(32768)),
        )
        .route(
            "/memories/caption",
            post(postcards::caption).layer(RequestBodyLimitLayer::new(4096)),
        )
        .route("/memories/capabilities", post(memories::capabilities))
        .layer(timeout(60))
        .layer(axum::extract::DefaultBodyLimit::max(12 * 1024 * 1024))
        .layer(RequestBodyLimitLayer::new(12 * 1024 * 1024))
        .route(
            "/trip-manager",
            post(trip_manager::recommend)
                .layer::<_, std::convert::Infallible>(RequestBodyLimitLayer::new(32768))
                .layer(timeout(90)),
        )
        .route(
            "/signs/translate",
            post(sign_translate)
                .layer::<_, std::convert::Infallible>(axum::extract::DefaultBodyLimit::max(
                    12 * 1024 * 1024,
                ))
                .layer::<_, std::convert::Infallible>(RequestBodyLimitLayer::new(12 * 1024 * 1024))
                .layer(timeout(90)),
        )
        .route(
            "/receipts/extract",
            post(receipt_extract)
                .layer::<_, std::convert::Infallible>(axum::extract::DefaultBodyLimit::max(
                    12 * 1024 * 1024,
                ))
                .layer::<_, std::convert::Infallible>(RequestBodyLimitLayer::new(12 * 1024 * 1024))
                .layer(timeout(90)),
        )
        .route(
            "/statements/extract",
            post(statement_extract)
                .layer::<_, std::convert::Infallible>(axum::extract::DefaultBodyLimit::max(
                    12 * 1024 * 1024,
                ))
                .layer::<_, std::convert::Infallible>(RequestBodyLimitLayer::new(12 * 1024 * 1024))
                .layer(timeout(90)),
        )
        // Rendering outlasts the standard budget but must finish inside Cloudflare's 100s origin limit.
        .route(
            "/memories/render",
            post(memories::render)
                .layer::<_, std::convert::Infallible>(axum::extract::DefaultBodyLimit::max(
                    18 * 1024 * 1024,
                ))
                .layer::<_, std::convert::Infallible>(RequestBodyLimitLayer::new(18 * 1024 * 1024))
                .layer(timeout(90)),
        )
        .route_layer(axum::middleware::from_fn_with_state(
            state.clone(),
            rate_limit::customer,
        ))
        .route_layer(axum::middleware::from_fn_with_state(
            state.clone(),
            auth::require_customer,
        ));
    let docs = Router::new()
        .route("/", get(api_docs::index))
        .route("/docs", get(api_docs::index))
        .route("/docs/", get(api_docs::index))
        .route("/openapi.json", get(api_docs::specification))
        .route("/docs/swagger-ui-bundle.js", get(api_docs::bundle))
        .route("/docs/swagger-ui.css", get(api_docs::stylesheet))
        .route("/docs/oauth2-redirect.html", get(api_docs::callback))
        .route("/docs/oauth2-redirect.js", get(api_docs::callback_script))
        .route_layer(axum::middleware::from_fn_with_state(
            state.clone(),
            docs_login::require_docs,
        ));
    Router::new()
        .route("/internal/v1/travel/nearby", get(travel_mcp::nearby))
        .route("/internal/v1/travel/planning", get(travel_mcp::planning))
        .route(
            "/internal/v1/travel/profile/verify",
            post(travel_profiles::verify).layer(RequestBodyLimitLayer::new(32768)),
        )
        .route("/privacy", get(privacy::privacy))
        .route("/account-deletion", get(privacy::account_deletion))
        .merge(docs)
        .route("/docs/login", get(docs_login::login))
        .route("/docs/login/start", get(docs_login::start))
        .route("/docs/login/callback", get(docs_login::callback))
        .route("/docs/logout", post(docs_login::logout))
        .route("/healthz", get(|| async { "ok" }))
        .route("/readyz", get(readiness))
        .route("/readyz/glossary", get(glossary_readiness))
        .route("/v1/auth/config", get(auth::configuration))
        .layer(timeout(60))
        .layer(RequestBodyLimitLayer::new(12 * 1024 * 1024))
        .nest("/v1", v1)
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            rate_limit::source,
        ))
        // Outside the source limiter: the timer's event has no source address.
        .route("/events", post(scheduled_erasure::timer))
        .with_state(state)
        .layer(TraceLayer::new_for_http().make_span_with(|request: &axum::http::Request<axum::body::Body>| {
            tracing::debug_span!("request", method = %request.method(), path = request.uri().path(), version = ?request.version())
        }))
}

fn ocr_from_env(http: &reqwest::Client) -> anyhow::Result<ocr::Ocr> {
    let var = |k: &str| std::env::var(k).map_err(|_| anyhow::anyhow!("{k} unset"));
    let tenant = env_or("OCR_TENANT", "ten_roamie_public");
    anyhow::ensure!(
        ocr::valid_tenant(&tenant),
        "OCR_TENANT must match ten_[A-Za-z0-9_]{{1,64}}"
    );
    Ok(ocr::Ocr::Shared(Box::new(ocr::Shared {
        http: http.clone(),
        upload_base: var("OCR_UPLOAD_URL")?,
        job_base: var("OCR_JOB_URL")?,
        key_id: var("OCR_KEY_ID")?,
        secret: hex::decode(var("OCR_KEY_SECRET")?.trim())?,
        tenant,
        deadline: Duration::from_secs(env_or("OCR_DEADLINE_SECS", "40").parse()?),
        owner: None,
    })))
}

async fn shutdown() {
    let ctrl_c = async {
        tokio::signal::ctrl_c()
            .await
            .expect("install ctrl-c handler")
    };
    let term = async {
        tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            .expect("install SIGTERM handler")
            .recv()
            .await;
    };
    tokio::select! { _ = ctrl_c => {}, _ = term => {} }
}

async fn talk_turn(
    State(s): State<Arc<AppState>>,
    Extension(customer): Extension<auth::Customer>,
    input: talk::Input,
) -> Result<Json<talk::TurnResponse>> {
    let start = std::time::Instant::now();
    let ai = s.ai.as_ref().ok_or(Error::Unavailable("Translation"))?;
    let mut req = match input {
        talk::Input::Binary(packet) => s.audio.binary(packet).await?,
        talk::Input::Json(mut req) => {
            req.utterance()?;
            if let Some(audio) = &mut req.audio {
                s.audio.verify(audio, ai.is_platform()).await?;
            }
            req
        }
    };
    let audio_ms = start.elapsed().as_millis() as u64;
    if !ai.is_platform() {
        req.playback = None;
    }
    if req.playback.is_some() && rate_limit::reserve_speech(&s, &customer.sub).await.is_err() {
        // Do not start speculative work if speech quota cannot be reserved.
        req.playback = None;
    }
    let key = req.cache_key().map(|k| cache::key(&customer.sub, &k));
    let interpret = async {
        let book = s.phrasebook.as_ref().map(|b| b.for_customer(&customer.sub));
        let memory = talk::Memory {
            owner: &customer.sub,
            cache: &s.spoken_translations,
            book: book.as_ref(),
        };
        let turn = talk::interpret(ai, &s.translation, s.jev.as_ref(), &req, Some(memory)).await?;
        tracing::info!(
            audio_ms,
            total_ms = start.elapsed().as_millis() as u64,
            prepared = turn.prepared.is_some(),
            "talk turn timing"
        );
        Ok::<_, Error>(turn)
    };
    let turn = match key {
        Some(key) => s.talk_turns.get_or_try_insert(key, interpret).await?,
        None => interpret.await?,
    };
    Ok(Json(turn))
}

async fn translate_text(
    State(s): State<Arc<AppState>>,
    Extension(customer): Extension<auth::Customer>,
    Json(req): Json<translate::TextRequest>,
) -> Result<Json<translate::TextResponse>> {
    let ai = s.ai.as_ref().ok_or(Error::Unavailable("Translation"))?;
    let mut req = req;
    if req.from.is_none() {
        let body = req.body()?;
        let key = cache::key(&customer.sub, &serde_json::Value::String(body.to_owned()));
        req.from = Some(
            s.detected_languages
                .get_or_try_insert(key, translate::detect(ai, body))
                .await?,
        );
    }
    let key = cache::key(&customer.sub, &req.cache_key());
    let translated = s
        .text_translations
        .get_or_try_insert(key, async {
            let book = s
                .phrasebook
                .as_ref()
                .map(|book| book.for_customer(&customer.sub));
            translate::text(ai, book.as_ref(), &req).await
        })
        .await?;
    Ok(Json(translated))
}

async fn sign_translate(
    State(s): State<Arc<AppState>>,
    Extension(customer): Extension<auth::Customer>,
    Json(req): Json<signs::SignRequest>,
) -> Result<Json<signs::SignResponse>> {
    let (Some(jev), Some(ai)) = (s.jev.as_ref(), s.ai.as_ref()) else {
        return Err(Error::Unavailable("Photo translation"));
    };
    let translated = match signs::vision::read(jev, ai, &req).await? {
        Some(result) => result,
        None => {
            let ocr = s
                .ocr
                .as_ref()
                .ok_or(Error::Unavailable("Photo translation"))?;
            let ocr = customer_ocr(&s, ocr, &customer.sub)?;
            signs::translate(&ocr, jev, ai, &req).await?
        }
    };
    if let Some(book) = &s.phrasebook {
        book.for_customer(&customer.sub)
            .remember(translated.phrases(&req.to))
            .await;
    }
    Ok(Json(translated))
}

async fn receipt_extract(
    State(s): State<Arc<AppState>>,
    Extension(customer): Extension<auth::Customer>,
    Json(req): Json<receipts::ReceiptRequest>,
) -> Result<Json<receipts::Receipt>> {
    let ai =
        s.ai.as_ref()
            .ok_or(Error::Unavailable("Receipt scanning"))?;
    let ocr = s
        .ocr
        .as_ref()
        .map(|ocr| customer_ocr(&s, ocr, &customer.sub))
        .transpose()?;
    Ok(Json(
        receipts::extract(ai, ocr.as_ref(), s.jev.as_ref(), &req).await?,
    ))
}

async fn statement_extract(
    State(s): State<Arc<AppState>>,
    Extension(customer): Extension<auth::Customer>,
    Json(req): Json<statements::StatementRequest>,
) -> Result<Json<statements::Statement>> {
    let ai =
        s.ai.as_ref()
            .ok_or(Error::Unavailable("Statement import"))?;
    let ocr = s
        .ocr
        .as_ref()
        .map(|ocr| customer_ocr(&s, ocr, &customer.sub))
        .transpose()?;
    Ok(Json(
        statements::extract(ai, ocr.as_ref(), s.jev.as_ref(), &req).await?,
    ))
}

fn customer_ocr(state: &AppState, ocr: &ocr::Ocr, subject: &str) -> Result<ocr::Ocr> {
    match &state.database {
        Some(db) => Ok(ocr.for_customer(db.pool.clone(), subject)),
        None if cfg!(debug_assertions) && state.development_auth_disabled => Ok(ocr.clone()),
        None => Err(Error::Unavailable("Document ownership storage")),
    }
}

async fn nearby_search(
    State(s): State<Arc<AppState>>,
    Query(q): Query<nearby::Query>,
) -> Result<Json<nearby::Results>> {
    let places = s.places.as_ref().ok_or(Error::Unavailable("Nearby"))?;
    Ok(Json(nearby::search(&s.http, places, &q).await?))
}

#[derive(Deserialize)]
struct FxQuery {
    base: money::Currency,
}

async fn fx_latest(
    State(s): State<Arc<AppState>>,
    Query(q): Query<FxQuery>,
) -> Result<Json<fx::Rates>> {
    Ok(Json(s.fx.latest(&s.http, q.base).await?))
}

// IAM-only Lambda probe in production. API Gateway exposes only /v1.
async fn glossary_readiness(State(state): State<Arc<AppState>>) -> StatusCode {
    let Some(book) = &state.phrasebook else {
        return StatusCode::SERVICE_UNAVAILABLE;
    };
    let source = lang::Lang::parse("en").expect("en");
    let target = lang::Lang::parse("fr").expect("fr");
    let result = book
        .for_customer("internal-glossary-probe")
        .glossary_hint(&source, &target, "Where is the train station?")
        .await;
    if result.is_some_and(|hint| hint.contains("gare")) {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    }
}

async fn readiness(State(state): State<Arc<AppState>>) -> StatusCode {
    match &state.database {
        Some(database) if !database.healthy().await => StatusCode::SERVICE_UNAVAILABLE,
        _ => StatusCode::OK,
    }
}
