// Deterministic provider data only. Never infer visas or forecasts from model output.
use super::{invalid, observed};
use crate::{
    error::{Error, Result},
    trips, AppState,
};
use serde_json::{json, Value};
use std::{
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};
use time::{format_description::well_known::Rfc3339, OffsetDateTime, UtcOffset};

const MET: &str = "https://api.met.no/weatherapi/locationforecast/2.0/compact";
const SOURCE: &str = "https://api.met.no/weatherapi/locationforecast/2.0/documentation";
fn unavailable() -> Error {
    Error::Unavailable("Weather forecast")
}

fn entry(country: &str) -> Value {
    let (name, url) = match country {
        "JP" => (
            "Japan National Tourism Organization",
            "https://www.japan.travel/en/plan/visa-info/",
        ),
        "AU" => (
            "Australian Home Affairs",
            "https://immi.homeaffairs.gov.au/visas/getting-a-visa/visa-finder",
        ),
        "NZ" => (
            "Immigration New Zealand",
            "https://www.immigration.govt.nz/",
        ),
        "IN" => ("Indian Visa Online", "https://indianvisaonline.gov.in/"),
        "GB" => (
            "UK Visas and Immigration",
            "https://www.gov.uk/check-uk-visa",
        ),
        "US" => (
            "US Department of State",
            "https://travel.state.gov/content/travel/en/us-visas.html",
        ),
        "CA" => (
            "Immigration Canada",
            "https://www.canada.ca/en/immigration-refugees-citizenship/services/visit-canada.html",
        ),
        "SG" => (
            "Singapore Immigration and Checkpoints Authority",
            "https://www.ica.gov.sg/enter-transit-depart/entering-singapore",
        ),
        _ => (
            "Country directory · UK travel advice for British passport holders",
            "https://www.gov.uk/foreign-travel-advice",
        ),
    };
    json!({"id":"entry","name":name,"source_url":url,"observed_at":observed(),
 "entry":{"verification":"unverified","checklist":["Check passport validity and transit rules for every stop.","Confirm visa, arrival forms and fees with the destination’s embassy for your passport before booking."],"missing_information":["passport country","residency","travel purpose","transit stops"]}})
}

// Cache only public forecasts keyed by coarse city coordinates, never profiles.
struct Cached {
    key: String,
    expires: Instant,
    data: Value,
}
static FORECASTS: LazyLock<Mutex<Vec<Cached>>> = LazyLock::new(|| Mutex::new(Vec::new()));
async fn fetch(state: &AppState, request: &Value) -> Result<Value> {
    let lat = request["origin"]["latitude"]
        .as_f64()
        .filter(|n| n.abs() <= 90.)
        .ok_or_else(invalid)?;
    let lon = request["origin"]["longitude"]
        .as_f64()
        .filter(|n| n.abs() <= 180.)
        .ok_or_else(invalid)?;
    let key = format!("lat={lat:.2}&lon={lon:.2}");
    if let Some(hit) = FORECASTS
        .lock()
        .map_err(|_| unavailable())?
        .iter()
        .find(|item| item.key == key && item.expires > Instant::now())
    {
        return Ok(hit.data.clone());
    }
    let response = state
        .http
        .get(format!("{MET}?{key}"))
        .header("User-Agent", "Kora/1.1.6 https://roamie.tesserix.app")
        .timeout(Duration::from_secs(8))
        .send()
        .await
        .map_err(|_| unavailable())?;
    if !response.status().is_success() {
        return Err(unavailable());
    }
    let ttl = response
        .headers()
        .get("expires")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| OffsetDateTime::parse(s, &time::format_description::well_known::Rfc2822).ok())
        .map(|t| {
            (t - OffsetDateTime::now_utc())
                .whole_seconds()
                .clamp(0, 3600) as u64
        })
        .unwrap_or(600);
    let data: Value = response.json().await.map_err(|_| unavailable())?;
    let mut cache = FORECASTS.lock().map_err(|_| unavailable())?;
    cache.retain(|item| item.expires > Instant::now() && item.key != key);
    if cache.len() >= 16 {
        cache.remove(0);
    }
    cache.push(Cached {
        key,
        expires: Instant::now() + Duration::from_secs(ttl),
        data: data.clone(),
    });
    Ok(data)
}

pub(super) fn forecast(data: &Value, dates: &[String], country: &str) -> Result<Vec<Value>> {
    let props = &data["properties"];
    let updated = props["meta"]["updated_at"]
        .as_str()
        .ok_or_else(unavailable)?;
    OffsetDateTime::parse(updated, &Rfc3339).map_err(|_| unavailable())?;
    // Use only unambiguous fixed offsets. Label UTC explicitly elsewhere.
    let minutes = match country {
        "JP" | "KR" => 540,
        "IN" => 330,
        "SG" | "CN" | "MY" | "PH" => 480,
        "TH" | "VN" => 420,
        "AE" => 240,
        _ => 0,
    };
    let offset = UtcOffset::from_whole_seconds(minutes * 60).map_err(|_| invalid())?;
    let mut days = std::collections::BTreeMap::<String, Vec<f64>>::new();
    for point in props["timeseries"].as_array().ok_or_else(unavailable)? {
        let Some(at) = point["time"]
            .as_str()
            .and_then(|t| OffsetDateTime::parse(t, &Rfc3339).ok())
        else {
            continue;
        };
        let Some(temp) = point["data"]["instant"]["details"]["air_temperature"]
            .as_f64()
            .filter(|n| (-100.0..=70.0).contains(n))
        else {
            continue;
        };
        days.entry(at.to_offset(offset).date().to_string())
            .or_default()
            .push(temp);
    }
    if days.is_empty() {
        return Err(unavailable());
    }
    let mut facts = vec![];
    let mut missing = vec![];
    for date in dates {
        let Some(temps) = days.get(date) else {
            missing.push(date);
            continue;
        };
        let low = temps.iter().copied().fold(f64::INFINITY, f64::min);
        let high = temps.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        let zone = if minutes == 0 { " UTC" } else { "" };
        facts.push(json!({"id":date,"name":format!("{date}{zone} · forecast samples"),"observed_at":updated,"source_url":SOURCE,
        "weather":{"coverage":"forecast","local_date":date,"minimum_celsius":low,"maximum_celsius":high,"missing_dates":[],"suggestions":[]}}));
    }
    if !missing.is_empty() {
        facts.push(json!({"id":"coverage","name":"Outside the available forecast","observed_at":updated,"source_url":SOURCE,"weather":{"coverage":"unavailable","missing_dates":missing,"suggestions":["Only dates covered by MET Norway are shown."]}}));
    }
    Ok(facts)
}

pub(super) async fn check(
    state: &AppState,
    request: &Value,
    specialist: &str,
    revision: &str,
) -> Result<Value> {
    let country = request["destination_country"]
        .as_str()
        .filter(|s| s.len() == 2 && s.bytes().all(|v| v.is_ascii_uppercase()))
        .ok_or_else(invalid)?;
    let records = if specialist == "entry-guidance" {
        vec![entry(country)]
    } else {
        let dates = trips::dates(
            request["start_date"].as_str().ok_or_else(invalid)?,
            request["end_date"].as_str().ok_or_else(invalid)?,
        )?;
        forecast(&fetch(state, request).await?, &dates, country)?
    };
    Ok(
        json!({"profile_revision":revision,"response":{"specialist":specialist,"status":"ok","recommendations":records,"limitations":[]}}),
    )
}
