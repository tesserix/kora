//! A traveller's own journal, synced from the phone: trips, day-page notes and
//! the personal wallet. Each is stored per account and versioned with a
//! revision, so a stale phone gets a conflict instead of overwriting newer work.
use crate::{
    auth::Customer,
    error::{Error, Result},
    AppState,
};
use axum::{
    extract::{Path, Query, State},
    http::{header, StatusCode},
    response::IntoResponse,
    Extension, Json,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{PgPool, Postgres, Transaction};
use std::sync::Arc;
use uuid::Uuid;

const MAX_DOCUMENT: usize = 512 * 1024;
const MAX_TRIPS: i64 = 50;

fn pool(state: &AppState) -> Result<&PgPool> {
    state
        .database
        .as_ref()
        .map(|db| &db.pool)
        .ok_or(Error::Unavailable("Journey storage"))
}

fn no_store<T: Serialize>(body: T) -> impl IntoResponse {
    ([(header::CACHE_CONTROL, "no-store")], Json(body))
}

fn validate_trip_id(trip: &str) -> Result<()> {
    // "plan" is taken by POST /trips/plan.
    if trip.is_empty() || trip.len() > 120 || trip.chars().any(char::is_control) || trip == "plan" {
        return Err(Error::Invalid("Invalid trip identity.".into()));
    }
    Ok(())
}

fn validate_document(body: &Value) -> Result<()> {
    if !body.is_object() {
        return Err(Error::Invalid("Expected an object.".into()));
    }
    if serde_json::to_vec(body).map_or(true, |bytes| bytes.len() > MAX_DOCUMENT) {
        return Err(Error::Invalid("This is too large to save.".into()));
    }
    Ok(())
}

async fn begin<'a>(pool: &'a PgPool, subject: &str) -> Result<Transaction<'a, Postgres>> {
    let mut tx = pool.begin().await?;
    sqlx::query("SELECT set_config('roamie.actor',$1,true)")
        .bind(subject)
        .execute(&mut *tx)
        .await?;
    Ok(tx)
}

/// A missing account row means the phone has not registered via /auth/me yet.
fn unregistered(error: sqlx::Error) -> Error {
    match &error {
        sqlx::Error::Database(db) if db.code().as_deref() == Some("23503") => {
            Error::Invalid("Open your profile once so Roamie can set up your account.".into())
        }
        _ => Error::Storage(error),
    }
}

/// An RFC 3339 UTC or offset timestamp, checked before Postgres parses it.
fn is_timestamp(value: &str) -> bool {
    time::OffsetDateTime::parse(value, &time::format_description::well_known::Rfc3339).is_ok()
}

// ---------- Trips ----------

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SyncedTrip {
    pub trip_id: String,
    pub revision: Uuid,
    pub deleted: bool,
    pub updated_at: String,
    pub trip: Option<Value>,
}

#[derive(Debug, Serialize)]
pub struct TripList {
    pub trips: Vec<SyncedTrip>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveTrip {
    pub expected_revision: Option<Uuid>,
    pub trip: Value,
}

#[derive(Debug, Deserialize)]
pub struct Revision {
    pub revision: Uuid,
}

pub async fn list_trips(pool: &PgPool, subject: &str) -> Result<TripList> {
    let rows: Vec<(String, Uuid, bool, String, Value)> = sqlx::query_as(
        "SELECT trip_id, revision, deleted, (to_jsonb(updated_at)#>>'{}'), body FROM personal_trips WHERE subject=$1 ORDER BY updated_at DESC",
    )
    .bind(subject)
    .fetch_all(pool)
    .await?;
    Ok(TripList {
        trips: rows
            .into_iter()
            .map(
                |(trip_id, revision, deleted, updated_at, body)| SyncedTrip {
                    trip_id,
                    revision,
                    deleted,
                    updated_at,
                    trip: (!deleted).then_some(body),
                },
            )
            .collect(),
    })
}

pub async fn save_trip(
    pool: &PgPool,
    subject: &str,
    trip_id: &str,
    input: SaveTrip,
) -> Result<SyncedTrip> {
    validate_trip_id(trip_id)?;
    validate_document(&input.trip)?;
    if input.trip.get("id").and_then(Value::as_str) != Some(trip_id) {
        return Err(Error::Invalid(
            "The trip does not match its address.".into(),
        ));
    }
    let revision = Uuid::now_v7();
    let mut tx = begin(pool, subject).await?;
    let saved: Option<String> = match input.expected_revision {
        Some(expected) => sqlx::query_scalar(
            "UPDATE personal_trips SET body=$3, revision=$4, deleted=false, updated_at=now() WHERE subject=$1 AND trip_id=$2 AND revision=$5 RETURNING (to_jsonb(updated_at)#>>'{}')",
        )
        .bind(subject)
        .bind(trip_id)
        .bind(&input.trip)
        .bind(revision)
        .bind(expected)
        .fetch_optional(&mut *tx)
        .await?,
        None => {
            let live: i64 = sqlx::query_scalar("SELECT count(*) FROM personal_trips WHERE subject=$1 AND NOT deleted")
                .bind(subject)
                .fetch_one(&mut *tx)
                .await?;
            if live >= MAX_TRIPS {
                return Err(Error::Invalid(format!("You can keep {MAX_TRIPS} trips. Delete one first.")));
            }
            sqlx::query_scalar(
                "INSERT INTO personal_trips(subject,trip_id,revision,body) VALUES($1,$2,$3,$4) ON CONFLICT(subject,trip_id) DO NOTHING RETURNING (to_jsonb(updated_at)#>>'{}')",
            )
            .bind(subject)
            .bind(trip_id)
            .bind(revision)
            .bind(&input.trip)
            .fetch_optional(&mut *tx)
            .await
            .map_err(unregistered)?
        }
    };
    let updated_at = saved.ok_or(Error::JourneyChanged)?;
    tx.commit().await?;
    Ok(SyncedTrip {
        trip_id: trip_id.into(),
        revision,
        deleted: false,
        updated_at,
        trip: None,
    })
}

pub async fn delete_trip(
    pool: &PgPool,
    subject: &str,
    trip_id: &str,
    expected: Uuid,
) -> Result<SyncedTrip> {
    validate_trip_id(trip_id)?;
    let revision = Uuid::now_v7();
    let mut tx = begin(pool, subject).await?;
    let done: Option<String> = sqlx::query_scalar(
        "UPDATE personal_trips SET body='{}'::jsonb, revision=$3, deleted=true, updated_at=now() WHERE subject=$1 AND trip_id=$2 AND revision=$4 RETURNING (to_jsonb(updated_at)#>>'{}')",
    )
    .bind(subject)
    .bind(trip_id)
    .bind(revision)
    .bind(expected)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(updated_at) = done else {
        let exists: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM personal_trips WHERE subject=$1 AND trip_id=$2)",
        )
        .bind(subject)
        .bind(trip_id)
        .fetch_one(&mut *tx)
        .await?;
        return Err(if exists {
            Error::JourneyChanged
        } else {
            Error::NotFound
        });
    };
    // The day's notes go with the trip.
    sqlx::query("UPDATE personal_journal_notes SET deleted=true, text='-', updated_at=now() WHERE subject=$1 AND trip_id=$2 AND NOT deleted")
        .bind(subject)
        .bind(trip_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(SyncedTrip {
        trip_id: trip_id.into(),
        revision,
        deleted: true,
        updated_at,
        trip: None,
    })
}

pub async fn get_trips(
    State(state): State<Arc<AppState>>,
    Extension(customer): Extension<Customer>,
) -> Result<impl IntoResponse> {
    Ok(no_store(list_trips(pool(&state)?, &customer.sub).await?))
}

pub async fn put_trip(
    State(state): State<Arc<AppState>>,
    Extension(customer): Extension<Customer>,
    Path(trip): Path<String>,
    Json(input): Json<SaveTrip>,
) -> Result<impl IntoResponse> {
    Ok(no_store(
        save_trip(pool(&state)?, &customer.sub, &trip, input).await?,
    ))
}

pub async fn remove_trip(
    State(state): State<Arc<AppState>>,
    Extension(customer): Extension<Customer>,
    Path(trip): Path<String>,
    Query(query): Query<Revision>,
) -> Result<impl IntoResponse> {
    Ok(no_store(
        delete_trip(pool(&state)?, &customer.sub, &trip, query.revision).await?,
    ))
}

// ---------- Notes ----------

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    pub id: Uuid,
    pub day: i32,
    pub text: String,
    pub written_at: String,
    pub deleted: bool,
}

#[derive(Debug, Serialize)]
pub struct NoteList {
    pub notes: Vec<Note>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveNote {
    pub day: i32,
    pub text: String,
    pub written_at: String,
}

pub async fn list_notes(pool: &PgPool, subject: &str, trip_id: &str) -> Result<NoteList> {
    validate_trip_id(trip_id)?;
    let rows: Vec<(Uuid, i32, String, String, bool)> = sqlx::query_as(
        "SELECT id, day, text, (to_jsonb(written_at)#>>'{}'), deleted FROM personal_journal_notes WHERE subject=$1 AND trip_id=$2 ORDER BY day, written_at",
    )
    .bind(subject)
    .bind(trip_id)
    .fetch_all(pool)
    .await?;
    Ok(NoteList {
        notes: rows
            .into_iter()
            .map(|(id, day, text, written_at, deleted)| Note {
                id,
                day,
                text: if deleted { String::new() } else { text },
                written_at,
                deleted,
            })
            .collect(),
    })
}

/// Saving the same note id again is a no-op if it is unchanged, so retries are safe.
pub async fn save_note(
    pool: &PgPool,
    subject: &str,
    trip_id: &str,
    id: Uuid,
    input: SaveNote,
) -> Result<Note> {
    validate_trip_id(trip_id)?;
    let text = input.text.trim();
    if !is_timestamp(&input.written_at) {
        return Err(Error::Invalid("Invalid note time.".into()));
    }
    if text.is_empty() || text.chars().count() > 2000 || !(0..=365).contains(&input.day) {
        return Err(Error::Invalid(
            "Notes need 1 to 2000 characters on a day of the trip.".into(),
        ));
    }
    let mut tx = begin(pool, subject).await?;
    let saved: Option<bool> = sqlx::query_scalar(
        "INSERT INTO personal_journal_notes(subject,id,trip_id,day,text,written_at) VALUES($1,$2,$3,$4,$5,$6::timestamptz)
         ON CONFLICT(subject,id) DO UPDATE SET text=excluded.text, day=excluded.day, updated_at=now()
           WHERE personal_journal_notes.trip_id=excluded.trip_id AND NOT personal_journal_notes.deleted
         RETURNING deleted",
    )
    .bind(subject)
    .bind(id)
    .bind(trip_id)
    .bind(input.day)
    .bind(text)
    .bind(&input.written_at)
    .fetch_optional(&mut *tx)
    .await
    .map_err(unregistered)?;
    if saved.is_none() {
        return Err(Error::JourneyChanged);
    }
    tx.commit().await?;
    Ok(Note {
        id,
        day: input.day,
        text: text.into(),
        written_at: input.written_at,
        deleted: false,
    })
}

pub async fn delete_note(pool: &PgPool, subject: &str, trip_id: &str, id: Uuid) -> Result<()> {
    validate_trip_id(trip_id)?;
    let mut tx = begin(pool, subject).await?;
    sqlx::query("UPDATE personal_journal_notes SET deleted=true, text='-', updated_at=now() WHERE subject=$1 AND trip_id=$2 AND id=$3")
        .bind(subject)
        .bind(trip_id)
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

pub async fn get_notes(
    State(state): State<Arc<AppState>>,
    Extension(customer): Extension<Customer>,
    Path(trip): Path<String>,
) -> Result<impl IntoResponse> {
    Ok(no_store(
        list_notes(pool(&state)?, &customer.sub, &trip).await?,
    ))
}

pub async fn put_note(
    State(state): State<Arc<AppState>>,
    Extension(customer): Extension<Customer>,
    Path((trip, id)): Path<(String, Uuid)>,
    Json(input): Json<SaveNote>,
) -> Result<impl IntoResponse> {
    Ok(no_store(
        save_note(pool(&state)?, &customer.sub, &trip, id, input).await?,
    ))
}

pub async fn remove_note(
    State(state): State<Arc<AppState>>,
    Extension(customer): Extension<Customer>,
    Path((trip, id)): Path<(String, Uuid)>,
) -> Result<impl IntoResponse> {
    delete_note(pool(&state)?, &customer.sub, &trip, id).await?;
    Ok(StatusCode::NO_CONTENT)
}

// ---------- Wallet ----------

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SyncedWallet {
    pub revision: Uuid,
    pub updated_at: String,
    pub wallet: Option<Value>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveWallet {
    pub expected_revision: Option<Uuid>,
    pub wallet: Value,
}

pub async fn load_wallet(pool: &PgPool, subject: &str) -> Result<SyncedWallet> {
    let row: Option<(Uuid, String, Value)> =
        sqlx::query_as("SELECT revision, (to_jsonb(updated_at)#>>'{}'), body FROM personal_wallets WHERE subject=$1")
            .bind(subject)
            .fetch_optional(pool)
            .await?;
    let (revision, updated_at, wallet) = row.ok_or(Error::NotFound)?;
    Ok(SyncedWallet {
        revision,
        updated_at,
        wallet: Some(wallet),
    })
}

pub async fn save_wallet(pool: &PgPool, subject: &str, input: SaveWallet) -> Result<SyncedWallet> {
    validate_document(&input.wallet)?;
    let revision = Uuid::now_v7();
    let mut tx = begin(pool, subject).await?;
    let saved: Option<String> = match input.expected_revision {
        Some(expected) => sqlx::query_scalar(
            "UPDATE personal_wallets SET body=$2, revision=$3, updated_at=now() WHERE subject=$1 AND revision=$4 RETURNING (to_jsonb(updated_at)#>>'{}')",
        )
        .bind(subject)
        .bind(&input.wallet)
        .bind(revision)
        .bind(expected)
        .fetch_optional(&mut *tx)
        .await?,
        None => sqlx::query_scalar(
            "INSERT INTO personal_wallets(subject,revision,body) VALUES($1,$2,$3) ON CONFLICT(subject) DO NOTHING RETURNING (to_jsonb(updated_at)#>>'{}')",
        )
        .bind(subject)
        .bind(revision)
        .bind(&input.wallet)
        .fetch_optional(&mut *tx)
        .await
        .map_err(unregistered)?,
    };
    let updated_at = saved.ok_or(Error::JourneyChanged)?;
    tx.commit().await?;
    Ok(SyncedWallet {
        revision,
        updated_at,
        wallet: None,
    })
}

pub async fn get_wallet(
    State(state): State<Arc<AppState>>,
    Extension(customer): Extension<Customer>,
) -> Result<impl IntoResponse> {
    Ok(no_store(load_wallet(pool(&state)?, &customer.sub).await?))
}

pub async fn put_wallet(
    State(state): State<Arc<AppState>>,
    Extension(customer): Extension<Customer>,
    Json(input): Json<SaveWallet>,
) -> Result<impl IntoResponse> {
    Ok(no_store(
        save_wallet(pool(&state)?, &customer.sub, input).await?,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    async fn traveller() -> (PgPool, String) {
        let pool = PgPool::connect(&std::env::var("ROAMIE_TEST_DATABASE_URL").unwrap())
            .await
            .unwrap();
        sqlx::migrate!("./migrations").run(&pool).await.unwrap();
        let subject = format!("journey-{}", Uuid::now_v7());
        sqlx::query(
            "INSERT INTO accounts(subject,issuer,email,display_name) VALUES($1,'qa',$2,'QA')",
        )
        .bind(&subject)
        .bind(format!("{subject}@example.test"))
        .execute(&pool)
        .await
        .unwrap();
        (pool, subject)
    }

    #[tokio::test]
    #[ignore = "requires isolated ROAMIE_TEST_DATABASE_URL"]
    async fn trips_sync_with_revisions_and_tombstones() {
        let (pool, me) = traveller().await;
        let trip = json!({"id":"kyoto","title":"Kyoto"});
        let first = save_trip(
            &pool,
            &me,
            "kyoto",
            SaveTrip {
                expected_revision: None,
                trip: trip.clone(),
            },
        )
        .await
        .unwrap();
        // A second phone creating the same trip, or saving with an old revision, is refused.
        assert!(matches!(
            save_trip(
                &pool,
                &me,
                "kyoto",
                SaveTrip {
                    expected_revision: None,
                    trip: trip.clone()
                }
            )
            .await,
            Err(Error::JourneyChanged)
        ));
        let second = save_trip(
            &pool,
            &me,
            "kyoto",
            SaveTrip {
                expected_revision: Some(first.revision),
                trip: json!({"id":"kyoto","title":"Kyoto again"}),
            },
        )
        .await
        .unwrap();
        assert!(matches!(
            save_trip(
                &pool,
                &me,
                "kyoto",
                SaveTrip {
                    expected_revision: Some(first.revision),
                    trip: trip.clone()
                }
            )
            .await,
            Err(Error::JourneyChanged)
        ));
        // The body must match its address.
        assert!(matches!(
            save_trip(
                &pool,
                &me,
                "kyoto",
                SaveTrip {
                    expected_revision: None,
                    trip: json!({"id":"osaka"})
                }
            )
            .await,
            Err(Error::Invalid(_))
        ));

        save_note(
            &pool,
            &me,
            "kyoto",
            Uuid::now_v7(),
            SaveNote {
                day: 1,
                text: " Tea at dusk ".into(),
                written_at: "2026-12-27T09:00:00Z".into(),
            },
        )
        .await
        .unwrap();
        let listed = list_trips(&pool, &me).await.unwrap();
        assert_eq!(
            listed.trips[0].trip.as_ref().unwrap()["title"],
            "Kyoto again"
        );
        assert_eq!(
            list_notes(&pool, &me, "kyoto").await.unwrap().notes[0].text,
            "Tea at dusk"
        );

        delete_trip(&pool, &me, "kyoto", second.revision)
            .await
            .unwrap();
        let after = list_trips(&pool, &me).await.unwrap();
        assert!(after.trips[0].deleted && after.trips[0].trip.is_none());
        assert!(list_notes(&pool, &me, "kyoto")
            .await
            .unwrap()
            .notes
            .iter()
            .all(|n| n.deleted && n.text.is_empty()));
        assert!(matches!(
            delete_trip(&pool, &me, "nowhere", second.revision).await,
            Err(Error::NotFound)
        ));
    }

    #[tokio::test]
    #[ignore = "requires isolated ROAMIE_TEST_DATABASE_URL"]
    async fn travellers_only_see_their_own_journeys() {
        let (pool, me) = traveller().await;
        let (_, other) = traveller().await;
        save_trip(
            &pool,
            &me,
            "mine",
            SaveTrip {
                expected_revision: None,
                trip: json!({"id":"mine"}),
            },
        )
        .await
        .unwrap();
        save_wallet(
            &pool,
            &me,
            SaveWallet {
                expected_revision: None,
                wallet: json!({"homeCurrency":"INR"}),
            },
        )
        .await
        .unwrap();
        assert!(list_trips(&pool, &other).await.unwrap().trips.is_empty());
        assert!(matches!(
            load_wallet(&pool, &other).await,
            Err(Error::NotFound)
        ));
        // Another traveller cannot reach my note by its id.
        let id = Uuid::now_v7();
        save_note(
            &pool,
            &me,
            "mine",
            id,
            SaveNote {
                day: 0,
                text: "hi".into(),
                written_at: "2026-12-27T09:00:00Z".into(),
            },
        )
        .await
        .unwrap();
        delete_note(&pool, &other, "mine", id).await.unwrap();
        assert!(!list_notes(&pool, &me, "mine").await.unwrap().notes[0].deleted);
    }

    #[tokio::test]
    #[ignore = "requires isolated ROAMIE_TEST_DATABASE_URL"]
    async fn wallet_and_notes_validate_and_retry_safely() {
        let (pool, me) = traveller().await;
        let w = save_wallet(
            &pool,
            &me,
            SaveWallet {
                expected_revision: None,
                wallet: json!({"expenses":[]}),
            },
        )
        .await
        .unwrap();
        assert!(matches!(
            save_wallet(
                &pool,
                &me,
                SaveWallet {
                    expected_revision: None,
                    wallet: json!({})
                }
            )
            .await,
            Err(Error::JourneyChanged)
        ));
        save_wallet(
            &pool,
            &me,
            SaveWallet {
                expected_revision: Some(w.revision),
                wallet: json!({"expenses":[1]}),
            },
        )
        .await
        .unwrap();
        assert_eq!(
            load_wallet(&pool, &me).await.unwrap().wallet.unwrap()["expenses"][0],
            1
        );
        assert!(matches!(
            save_wallet(
                &pool,
                &me,
                SaveWallet {
                    expected_revision: None,
                    wallet: json!([])
                }
            )
            .await,
            Err(Error::Invalid(_))
        ));

        let id = Uuid::now_v7();
        let note = SaveNote {
            day: 2,
            text: "same".into(),
            written_at: "2026-12-27T09:00:00+09:00".into(),
        };
        save_note(&pool, &me, "t", id, note).await.unwrap();
        save_note(
            &pool,
            &me,
            "t",
            id,
            SaveNote {
                day: 2,
                text: "same".into(),
                written_at: "2026-12-27T09:00:00+09:00".into(),
            },
        )
        .await
        .unwrap();
        assert_eq!(list_notes(&pool, &me, "t").await.unwrap().notes.len(), 1);
        for bad in [
            SaveNote {
                day: 2,
                text: "  ".into(),
                written_at: "2026-12-27T09:00:00Z".into(),
            },
            SaveNote {
                day: 400,
                text: "x".into(),
                written_at: "2026-12-27T09:00:00Z".into(),
            },
            SaveNote {
                day: 1,
                text: "x".into(),
                written_at: "yesterday".into(),
            },
        ] {
            assert!(matches!(
                save_note(&pool, &me, "t", Uuid::now_v7(), bad).await,
                Err(Error::Invalid(_))
            ));
        }
        // A deleted note stays deleted; a later retry of the save does not revive it.
        delete_note(&pool, &me, "t", id).await.unwrap();
        assert!(matches!(
            save_note(
                &pool,
                &me,
                "t",
                id,
                SaveNote {
                    day: 2,
                    text: "same".into(),
                    written_at: "2026-12-27T09:00:00Z".into()
                }
            )
            .await,
            Err(Error::JourneyChanged)
        ));
        // Erasing the account removes everything.
        let mut tx = pool.begin().await.unwrap();
        sqlx::query("SELECT set_config('roamie.actor',$1,true)")
            .bind(&me)
            .execute(&mut *tx)
            .await
            .unwrap();
        sqlx::query("SELECT erase_account($1)")
            .bind(&me)
            .execute(&mut *tx)
            .await
            .unwrap();
        tx.commit().await.unwrap();
        let left: i64 = sqlx::query_scalar("SELECT (SELECT count(*) FROM personal_trips WHERE subject=$1)+(SELECT count(*) FROM personal_journal_notes WHERE subject=$1)+(SELECT count(*) FROM personal_wallets WHERE subject=$1)")
            .bind(&me).fetch_one(&pool).await.unwrap();
        assert_eq!(left, 0);
    }

    #[test]
    fn plan_is_not_a_trip_id() {
        assert!(validate_trip_id("plan").is_err());
        assert!(validate_trip_id("seed-japan").is_ok());
        assert!(validate_trip_id("a\nb").is_err());
    }
}
