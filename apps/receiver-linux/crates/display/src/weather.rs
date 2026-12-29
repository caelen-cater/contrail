//! The weather where the display is, and the towns its owner can choose from.
//!
//! Both come from Open-Meteo, or from a copy of it that the owner runs. A display
//! tells nobody where it is, so nothing here asks anything until there is a place,
//! nor while the home screen shows no weather. Then all that is sent is its
//! latitude and longitude with two decimals, and the unit.
//!
//! [`Watch`] decides when to ask and how old an answer may be. Like the protocol
//! engine it has no clock and no socket of its own. [`Service`] does the asking.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use contrail_core::Millis;
use contrail_core::api::HttpRequest;
use contrail_core::rng::Rng;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::mpsc;
use tokio::task::JoinSet;
use tokio::time::timeout;
use tokio_rustls::rustls::ClientConfig;

use crate::config::{Degrees, Place, Settings, UnitChoice};
use crate::{trust, wire};

/// Open-Meteo has new numbers every 15 minutes.
const ASK_EVERY: Millis = 15 * 60_000;
/// Every wait is longer by up to this much, so that the displays of the world do not
/// all ask in the same second, and none asks on the hour.
const SPREAD: u32 = 3 * 60_000;
/// After a failure: a minute, then twice as long every time.
const FIRST_RETRY: Millis = 60_000;
const LONGEST_RETRY: Millis = 30 * 60_000;
/// An older answer is no answer.
const KEEP_FOR: Millis = 2 * 60 * 60_000;
/// When a question counts as failed although nobody said so.
const LOST_AFTER: Millis = 60_000;
/// How long an answer may take. Less than the ten seconds that the command line waits.
pub const PATIENCE: Duration = Duration::from_secs(8);
const MOST_PLACES: usize = 5;
const LONGEST_QUERY: usize = 80;
/// Where people read temperatures in Fahrenheit.
const FAHRENHEIT: [&str; 9] = ["US", "LR", "MM", "BS", "BZ", "KY", "PW", "FM", "MH"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum Unit {
    C,
    F,
}

impl Unit {
    pub fn of(choice: UnitChoice, country: Option<&str>) -> Self {
        match choice {
            UnitChoice::C => Self::C,
            UnitChoice::F => Self::F,
            UnitChoice::Auto if country.is_some_and(|code| FAHRENHEIT.contains(&code)) => Self::F,
            UnitChoice::Auto => Self::C,
        }
    }
}

/// What the page is told about the weather (ui/README.md).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    /// The WMO weather code.
    pub code: u8,
    pub is_day: bool,
    pub temp: f64,
    pub unit: Unit,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub high: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub low: Option<f64>,
    /// Per cent of the sky.
    pub cloud: u8,
    pub sky: Sky,
    pub wind: Wind,
    /// `07:14`, by the clocks of the place.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sunrise: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sunset: Option<String>,
    /// When it was measured, in Unix milliseconds.
    pub at: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Wind {
    /// km/h
    pub speed: f64,
    /// Degrees, 270 for a wind from the west.
    pub from: u16,
}

/// What the home screen draws its sky by, as far as the service knows it.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
pub struct Sky {
    /// Per cent of the sky that clouds cover up to 3 km, up to 8 km, and above that.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub low: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mid: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub high: Option<f64>,
    /// How far one can see, in metres.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sight: Option<f64>,
    /// How deep snow lies on the ground, in metres.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub depth: Option<f64>,
}

impl Report {
    /// Reads an answer of `/v1/forecast`. An answer without the weather of this
    /// moment is none. One without the day's numbers is fine.
    fn read(body: &[u8], unit: Unit) -> Option<Self> {
        let answer: Value = serde_json::from_slice(body).ok()?;
        let number = |value: &Value| value.as_f64().filter(|number| number.is_finite());
        let now = |key: &str| number(&answer["current"][key]);
        let today = |key: &str| number(&answer["daily"][key][0]);
        let offset = answer["utc_offset_seconds"].as_i64().unwrap_or_default();
        let clock = |at: i64| {
            let seconds = (at + offset).rem_euclid(86_400);
            format!("{:02}:{:02}", seconds / 3600, seconds % 3600 / 60)
        };
        let sun = |key: &str| answer["daily"][key][0].as_i64().filter(|at| *at > 0);
        // In the polar night and on a polar day the service gives one moment for both,
        // the start of the day. A sun that rises and sets at midnight would be a lie.
        let (sunrise, sunset) = match (sun("sunrise"), sun("sunset")) {
            (Some(rise), Some(set)) if rise < set => (Some(clock(rise)), Some(clock(set))),
            _ => (None, None),
        };
        Some(Self {
            code: now("weather_code").filter(|code| (0.0..100.0).contains(code))? as u8,
            is_day: now("is_day")? != 0.0,
            temp: now("temperature_2m")?,
            unit,
            high: today("temperature_2m_max"),
            low: today("temperature_2m_min"),
            cloud: now("cloud_cover")?.clamp(0.0, 100.0).round() as u8,
            sky: Sky {
                low: now("cloud_cover_low"),
                mid: now("cloud_cover_mid"),
                high: now("cloud_cover_high"),
                sight: now("visibility"),
                depth: now("snow_depth"),
            },
            wind: Wind {
                speed: now("wind_speed_10m")?.max(0.0),
                from: now("wind_direction_10m")?.rem_euclid(360.0) as u16,
            },
            sunrise,
            sunset,
            at: answer["current"]["time"].as_u64()?.checked_mul(1000)?,
        })
    }

    /// The same weather in the other unit, for the moment between a change of the
    /// setting and the next answer.
    fn convert(&mut self, unit: Unit) {
        let turn = |degrees: f64| {
            let turned = match unit {
                Unit::F => degrees * 9.0 / 5.0 + 32.0,
                Unit::C => (degrees - 32.0) * 5.0 / 9.0,
            };
            (turned * 10.0).round() / 10.0
        };
        if unit != self.unit {
            self.unit = unit;
            self.temp = turn(self.temp);
            self.high = self.high.map(turn);
            self.low = self.low.map(turn);
        }
    }
}

/// What a question is about. When any of it changes, the answers to older questions
/// are worth nothing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Subject {
    pub place: Place,
    pub unit: Unit,
    pub service: String,
}

impl Subject {
    /// Nothing until the owner has said where the display is.
    pub fn of(settings: &Settings) -> Option<Self> {
        let place = settings.place()?;
        Some(Self {
            unit: Unit::of(settings.weather.unit, place.country.as_deref()),
            service: settings.weather.service.clone(),
            place,
        })
    }

    fn url(&self) -> String {
        let fahrenheit = match self.unit {
            Unit::F => "&temperature_unit=fahrenheit",
            Unit::C => "",
        };
        format!(
            "{}latitude={}&longitude={}&current=temperature_2m,weather_code,is_day,cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,visibility,snow_depth,wind_speed_10m,wind_direction_10m&daily=temperature_2m_max,temperature_2m_min,sunrise,sunset&timezone=auto&forecast_days=1&timeformat=unixtime&wind_speed_unit=kmh{fahrenheit}",
            with_query(&self.service),
            self.place.lat,
            self.place.lon,
        )
    }
}

/// An address that more can be added to. The owner's may end in a key.
fn with_query(address: &str) -> String {
    let joint = if address.contains('?') { '&' } else { '?' };
    format!("{address}{joint}")
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Question {
    /// Comes back with the answer.
    pub round: u64,
    pub url: String,
    pub unit: Unit,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Failure {
    /// No connection, or no answer in time.
    Silent,
    /// The service has been asked too often from this network.
    Busy,
    /// It answered something that is not the weather.
    Unreadable,
}

impl Failure {
    /// What the service did, for the log and for the answers of the local API.
    pub fn words(&self) -> &'static str {
        match self {
            Self::Silent => "does not answer",
            Self::Busy => "has been asked too often from this network",
            Self::Unreadable => "gave an answer that makes no sense",
        }
    }
}

/// Decides when to ask, and what the weather is in the meantime.
pub struct Watch {
    rng: Rng,
    subject: Option<Subject>,
    /// Counts the subjects there have been.
    round: u64,
    /// When to ask next. Nothing while a question is out, and without a place.
    ask_at: Option<Millis>,
    /// The question that is out, and since when.
    asked: Option<(u64, Millis)>,
    failures: u32,
    latest: Option<Held>,
    problem: Option<Failure>,
}

struct Held {
    since: Millis,
    /// How much older it is than `since` says, see [`Watch::skipped`].
    older_by: Millis,
    report: Report,
}

impl Held {
    fn is_old(&self, now: Millis) -> bool {
        now.saturating_sub(self.since).saturating_add(self.older_by) >= KEEP_FOR
    }
}

impl Watch {
    pub fn new(rng: Rng) -> Self {
        Self {
            rng,
            subject: None,
            round: 0,
            ask_at: None,
            asked: None,
            failures: 0,
            latest: None,
            problem: None,
        }
    }

    /// At the start, and whenever a setting has changed.
    pub fn set(&mut self, now: Millis, subject: Option<Subject>) {
        if subject == self.subject {
            return;
        }
        let old = std::mem::replace(&mut self.subject, subject);
        self.round += 1;
        let was_out = self.asked.take().is_some();
        let same_sky = match (&old, &self.subject) {
            (Some(old), Some(new)) => {
                (old.place.lat, old.place.lon, &old.service)
                    == (new.place.lat, new.place.lon, &new.service)
            }
            _ => false,
        };
        match &self.subject {
            // Only the unit or the name is new. Nobody has to be asked for that, so
            // someone who tries every unit in turn asks nothing at all.
            Some(new) if same_sky => {
                if let Some(held) = &mut self.latest {
                    held.report.convert(new.unit);
                }
                if was_out {
                    self.ask_at = Some(now);
                }
            }
            new => {
                self.latest = None;
                self.failures = 0;
                self.problem = None;
                self.ask_at = new.as_ref().map(|_| now);
            }
        }
    }

    /// When `tick` has something to do.
    pub fn deadline(&self) -> Option<Millis> {
        let lost = self.asked.map(|(_, since)| since + LOST_AFTER);
        let old = self
            .latest
            .as_ref()
            .map(|held| (held.since + KEEP_FOR).saturating_sub(held.older_by));
        [self.ask_at, lost, old].into_iter().flatten().min()
    }

    /// Gives the question to ask now, if there is one.
    pub fn tick(&mut self, now: Millis) -> Option<Question> {
        self.latest.take_if(|held| held.is_old(now));
        if let Some((round, _)) = self.asked.filter(|(_, since)| now >= since + LOST_AFTER) {
            self.answer(now, round, Err(Failure::Silent));
        }
        let subject = self.subject.as_ref()?;
        if self.asked.is_some() || self.ask_at.is_none_or(|at| now < at) {
            return None;
        }
        self.ask_at = None;
        self.asked = Some((self.round, now));
        Some(Question {
            round: self.round,
            url: subject.url(),
            unit: subject.unit,
        })
    }

    pub fn answer(&mut self, now: Millis, round: u64, result: Result<Report, Failure>) {
        if self.asked.is_none_or(|(asked, _)| asked != round) {
            // About a place that the display has left since.
            return;
        }
        self.asked = None;
        match result {
            Ok(report) => {
                if self.problem.take().is_some() {
                    tracing::info!("the weather is back");
                }
                self.failures = 0;
                self.latest = Some(Held {
                    since: now,
                    older_by: 0,
                    report,
                });
                self.ask_at = Some(now + ASK_EVERY + Millis::from(self.rng.below(SPREAD)));
            }
            Err(failure) => {
                // Once is worth a line. A day without the internet is not worth 60.
                if self.problem.as_ref() != Some(&failure) {
                    tracing::warn!("no weather: the service {}", failure.words());
                }
                let wait = match failure {
                    Failure::Busy => LONGEST_RETRY,
                    _ => (FIRST_RETRY << self.failures.min(8)).min(LONGEST_RETRY),
                };
                self.failures += 1;
                self.problem = Some(failure);
                let spread = self.rng.below((wait / 10) as u32);
                self.ask_at = Some(now + wait + Millis::from(spread));
            }
        }
    }

    /// The clock on the wall is ahead of the receiver's own by this much more than
    /// it was: the computer has slept, or its clock has been set. What is held is
    /// that much older than it looks, and a new answer is wanted now, not in 15
    /// minutes.
    pub fn skipped(&mut self, now: Millis, by: Millis) {
        if let Some(held) = &mut self.latest {
            held.older_by = held.older_by.saturating_add(by);
        }
        self.latest.take_if(|held| held.is_old(now));
        if self.subject.is_some() && self.asked.is_none() {
            self.failures = 0;
            self.ask_at = Some(now);
        }
    }

    /// Something has changed that may have been why nothing answered, such as the
    /// network. The wait after the next failure is as long as it would have been.
    pub fn try_again(&mut self, now: Millis) {
        if self.problem.is_some() && self.asked.is_none() && self.subject.is_some() {
            self.ask_at = Some(now);
        }
    }

    /// Whether there is anything to ask about. Not that a question is out.
    pub fn asks(&self) -> bool {
        self.subject.is_some()
    }

    /// The weather, unless nobody knows.
    pub fn now(&self, now: Millis) -> Option<&Report> {
        self.latest
            .as_ref()
            .filter(|held| !held.is_old(now))
            .map(|held| &held.report)
    }

    /// Why there is no weather although there is a place.
    pub fn problem(&self) -> Option<&Failure> {
        self.problem.as_ref()
    }
}

/// A town that matches what the owner typed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    pub name: String,
    /// The state or the province.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub region: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub country: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub country_code: Option<String>,
    pub lat: Degrees,
    pub lon: Degrees,
}

impl Found {
    /// `Chicago, Illinois, United States`
    pub fn full_name(&self) -> String {
        [
            Some(&self.name),
            self.region.as_ref(),
            self.country.as_ref(),
        ]
        .into_iter()
        .flatten()
        .map(String::as_str)
        .collect::<Vec<_>>()
        .join(", ")
    }

    pub fn place(&self) -> Option<Place> {
        Place::new(
            &self.name,
            self.lat.value(),
            self.lon.value(),
            self.country_code.as_deref(),
        )
    }

    fn read(body: &[u8]) -> Option<Vec<Self>> {
        let answer: Value = serde_json::from_slice(body).ok()?;
        answer.as_object()?;
        let text = |value: &Value| {
            let text = value.as_str()?.trim();
            (!text.is_empty()).then(|| text.to_owned())
        };
        // A name that matches nothing has no list at all.
        let results = answer["results"].as_array().map_or(&[][..], Vec::as_slice);
        let places = results.iter().filter_map(|result| {
            Some(Self {
                name: text(&result["name"])?,
                region: text(&result["admin1"]),
                country: text(&result["country"]),
                country_code: text(&result["country_code"]),
                lat: Degrees::new(result["latitude"].as_f64()?)?,
                lon: Degrees::new(result["longitude"].as_f64()?)?,
            })
        });
        Some(
            places
                .filter(|found| found.place().is_some())
                .take(MOST_PLACES)
                .collect(),
        )
    }
}

/// `41.88,-87.63`: a place by its numbers, which needs no looking up.
pub fn coordinates(text: &str) -> Option<Place> {
    let mut numbers = text
        .split(|c: char| c == ',' || c == ';' || c.is_whitespace())
        .filter(|part| !part.is_empty())
        .map(|part| part.parse::<f64>().ok());
    let (lat, lon) = (numbers.next()??, numbers.next()??);
    numbers
        .next()
        .is_none()
        .then(|| Place::new("", lat, lon, None))?
}

/// Asks the weather service once.
pub async fn forecast(
    question: &Question,
    tls: Option<Arc<ClientConfig>>,
    patience: Duration,
) -> Result<Report, Failure> {
    let body = get(&question.url, tls, patience).await?;
    Report::read(&body, question.unit).ok_or(Failure::Unreadable)
}

/// The towns of this name, at most five, in the order the service gives them.
pub async fn search(
    lookup: &str,
    name: &str,
    tls: Option<Arc<ClientConfig>>,
    patience: Duration,
) -> Result<Vec<Found>, Failure> {
    let name: String = name.trim().chars().take(LONGEST_QUERY).collect();
    // The service answers nothing to a single letter, so it need not be asked.
    if name.chars().count() < 2 {
        return Ok(Vec::new());
    }
    let url = format!(
        "{}name={}&count={MOST_PLACES}&language=en&format=json",
        with_query(lookup),
        escape(&name)
    );
    let body = get(&url, tls, patience).await?;
    Found::read(&body).ok_or(Failure::Unreadable)
}

async fn get(
    url: &str,
    tls: Option<Arc<ClientConfig>>,
    patience: Duration,
) -> Result<Vec<u8>, Failure> {
    let request = HttpRequest {
        id: 0,
        method: "GET".into(),
        url: url.to_owned(),
        bearer: None,
        body: None,
    };
    // The address may end in the owner's key, so the log gets the host and no more.
    let host = url.split('/').nth(2).unwrap_or_default();
    match timeout(patience, wire::fetch(request, tls)).await {
        Ok(Ok(answer)) if answer.status == 200 => Ok(answer.body),
        Ok(Ok(answer)) => {
            let reason: Value = serde_json::from_slice(&answer.body).unwrap_or_default();
            let reason = reason["reason"].as_str().unwrap_or_default();
            tracing::debug!(host, status = answer.status, reason, "refused");
            Err(match answer.status {
                429 => Failure::Busy,
                500.. => Failure::Silent,
                _ => Failure::Unreadable,
            })
        }
        Ok(Err(error)) => {
            tracing::debug!(host, %error, "no answer");
            Err(Failure::Silent)
        }
        Err(_) => {
            tracing::debug!(host, "no answer in time");
            Err(Failure::Silent)
        }
    }
}

/// For a query: everything but letters and digits as `%XX`.
pub fn escape(text: &str) -> String {
    let mut escaped = String::with_capacity(text.len());
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~') {
            escaped.push(char::from(byte));
        } else {
            escaped.push_str(&format!("%{byte:02X}"));
        }
    }
    escaped
}

/// Which certificates to believe. Read when the first question is asked, because a
/// display without a place never asks one.
pub struct Trust {
    ca: Option<PathBuf>,
    config: Option<Option<Arc<ClientConfig>>>,
}

impl Trust {
    /// `ca` is the certificate that the settings name for the relay. Someone who
    /// has their own for that may have a weather service behind it as well.
    pub fn new(ca: Option<&Path>) -> Self {
        Self {
            ca: ca.map(Path::to_owned),
            config: None,
        }
    }

    /// Nothing on a machine without certificates. A service over plain http can
    /// still be asked there.
    pub fn config(&mut self) -> Option<Arc<ClientConfig>> {
        let ca = self.ca.as_deref();
        self.config
            .get_or_insert_with(|| match trust::client_config(None, ca) {
                Ok(config) => Some(Arc::new(config)),
                Err(error) => {
                    tracing::warn!(%error, "the weather can only be asked for over plain http");
                    None
                }
            })
            .clone()
    }
}

pub struct Answer {
    pub round: u64,
    pub result: Result<Report, Failure>,
}

/// Asks, and hands the answers back as [`Answer`]s.
pub struct Service {
    answers: mpsc::UnboundedSender<Answer>,
    tasks: JoinSet<()>,
    trust: Trust,
}

impl Service {
    pub fn new(answers: mpsc::UnboundedSender<Answer>, ca: Option<&Path>) -> Self {
        Self {
            answers,
            tasks: JoinSet::new(),
            trust: Trust::new(ca),
        }
    }

    pub fn ask(&mut self, question: Question) {
        let (answers, tls) = (self.answers.clone(), self.trust.config());
        self.spawn(async move {
            let result = forecast(&question, tls, PATIENCE).await;
            let _ = answers.send(Answer {
                round: question.round,
                result,
            });
        });
    }

    /// Looks a town up for the settings page.
    pub fn find(
        &mut self,
        lookup: String,
        name: String,
        done: impl FnOnce(Result<Vec<Found>, Failure>) + Send + 'static,
    ) {
        let tls = self.trust.config();
        self.spawn(async move { done(search(&lookup, &name, tls, PATIENCE).await) });
    }

    fn spawn(&mut self, task: impl Future<Output = ()> + Send + 'static) {
        while self.tasks.try_join_next().is_some() {}
        self.tasks.spawn(task);
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::net::SocketAddr;
    use std::sync::Mutex;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    const MINUTE: Millis = 60_000;
    /// What Open-Meteo said about Chicago in the night before Christmas 2026.
    pub(crate) const CHICAGO: &str = r#"{"latitude":41.879498,"longitude":-87.64974,"generationtime_ms":0.19,"utc_offset_seconds":-21600,"timezone":"America/Chicago","timezone_abbreviation":"GMT-6","elevation":265.0,"current_units":{"time":"unixtime","interval":"seconds","temperature_2m":"°C","weather_code":"wmo code","is_day":"","cloud_cover":"%","wind_speed_10m":"km/h","wind_direction_10m":"°"},"current":{"time":1798101000,"interval":900,"temperature_2m":-4.0,"weather_code":3,"is_day":0,"cloud_cover":100,"cloud_cover_low":100,"cloud_cover_mid":0,"cloud_cover_high":12,"visibility":24140.0,"snow_depth":0.05,"wind_speed_10m":35.0,"wind_direction_10m":242},"daily_units":{"time":"unixtime","temperature_2m_max":"°C","temperature_2m_min":"°C","sunrise":"unixtime","sunset":"unixtime"},"daily":{"time":[1798092000],"temperature_2m_max":[-3.4],"temperature_2m_min":[-8.1],"sunrise":[1798118178],"sunset":[1798151063]}}"#;
    const PARIS: &str = r#"{"utc_offset_seconds":3600,"current":{"time":1798101900,"temperature_2m":6.2,"weather_code":61,"is_day":1,"cloud_cover":88,"wind_speed_10m":12.4,"wind_direction_10m":201},"daily":{"temperature_2m_max":[8.0],"temperature_2m_min":[3.1],"sunrise":[1798098240],"sunset":[1798127820]}}"#;
    /// And what its other service said to "Chicago", without the postcodes.
    pub(crate) const TOWNS: &str = r#"{"results":[{"id":4887398,"name":"Chicago","latitude":41.85003,"longitude":-87.65005,"elevation":179.0,"feature_code":"PPLA2","country_code":"US","timezone":"America/Chicago","population":2664452,"country":"United States","admin1":"Illinois","admin2":"Cook"},{"id":8922857,"name":"Chicago","latitude":22.33944,"longitude":-104.15972,"country_code":"MX","country":"Mexico","admin1":"Jalisco"},{"id":5176830,"name":"Willard","latitude":41.05311,"longitude":-82.72629,"country_code":"US","country":"United States","admin1":"Ohio"},{"id":5590063,"name":"Craigmont","latitude":46.24128,"longitude":-116.46709,"country_code":"US","country":"United States","admin1":"Idaho"},{"id":1049844,"name":"Chicago","latitude":-12.81722,"longitude":34.78583,"country_code":"MZ","country":"Mozambique","admin1":"Niassa Province"},{"id":1,"name":"A sixth","latitude":1.0,"longitude":1.0}],"generationtime_ms":0.28}"#;

    #[derive(Clone)]
    pub(crate) enum Mood {
        Good(&'static str),
        Slow(Duration, &'static str),
        Refuses(u16, &'static str),
        /// Promises more than it sends.
        BreaksOff,
        /// Takes the connection and says nothing.
        Away,
    }

    /// A weather service that does as it is told.
    pub(crate) struct Fake {
        address: SocketAddr,
        mood: Arc<Mutex<Mood>>,
        heard: Arc<Mutex<Vec<String>>>,
    }

    impl Fake {
        pub(crate) async fn start(mood: Mood) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let address = listener.local_addr().unwrap();
            let mood = Arc::new(Mutex::new(mood));
            let heard = Arc::new(Mutex::new(Vec::new()));
            let (its_mood, its_ears) = (mood.clone(), heard.clone());
            tokio::spawn(async move {
                while let Ok((mut stream, _)) = listener.accept().await {
                    let (mood, heard) = (its_mood.clone(), its_ears.clone());
                    tokio::spawn(async move {
                        let mut request = Vec::new();
                        let mut part = [0; 2048];
                        while !request.ends_with(b"\r\n\r\n") {
                            match stream.read(&mut part).await {
                                Ok(read) if read > 0 => request.extend(&part[..read]),
                                _ => return,
                            }
                        }
                        heard
                            .lock()
                            .unwrap()
                            .push(String::from_utf8_lossy(&request).into_owned());
                        let mood = mood.lock().unwrap().clone();
                        let (status, body) = match mood {
                            Mood::Good(body) => (200, body),
                            Mood::Slow(wait, body) => {
                                tokio::time::sleep(wait).await;
                                (200, body)
                            }
                            Mood::Refuses(status, body) => (status, body),
                            Mood::BreaksOff => {
                                let head =
                                    "HTTP/1.1 200 OK\r\nContent-Length: 500\r\n\r\n{\"current\":";
                                let _ = stream.write_all(head.as_bytes()).await;
                                return;
                            }
                            Mood::Away => return,
                        };
                        let answer = format!(
                            "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                            body.len()
                        );
                        let _ = stream.write_all(answer.as_bytes()).await;
                    });
                }
            });
            Self {
                address,
                mood,
                heard,
            }
        }

        pub(crate) fn be(&self, mood: Mood) {
            *self.mood.lock().unwrap() = mood;
        }

        pub(crate) fn heard(&self) -> Vec<String> {
            self.heard.lock().unwrap().clone()
        }

        pub(crate) fn url(&self, path: &str) -> String {
            format!("http://{}{path}", self.address)
        }

        /// The weather of a place, asked of this service.
        fn subject(&self, place: Place, unit: UnitChoice) -> Option<Subject> {
            Some(Subject {
                unit: Unit::of(unit, place.country.as_deref()),
                service: self.url("/v1/forecast"),
                place,
            })
        }
    }

    fn chicago() -> Place {
        Place::new("Chicago", 41.8781, -87.6298, Some("US")).unwrap()
    }

    fn paris() -> Place {
        Place::new("Paris", 48.8534, 2.3488, Some("FR")).unwrap()
    }

    fn watch() -> Watch {
        Watch::new(Rng::seeded_for_tests(7))
    }

    /// What the app does at one moment of its clock: asks when the watch wants to,
    /// and hands it the answer. Says whether it asked.
    async fn turn(watch: &mut Watch, now: Millis) -> bool {
        let Some(question) = watch.tick(now) else {
            return false;
        };
        // Long for a service on the same machine, even when the machine is busy.
        let answer = forecast(&question, None, Duration::from_millis(1500)).await;
        watch.answer(now, question.round, answer);
        true
    }

    #[tokio::test]
    async fn a_good_answer_is_what_the_page_is_told() {
        let fake = Fake::start(Mood::Good(CHICAGO)).await;
        let mut watch = watch();
        assert_eq!(watch.deadline(), None, "nobody is asked without a place");
        assert_eq!(watch.tick(0), None);
        watch.set(5, fake.subject(chicago(), UnitChoice::C));
        assert_eq!(watch.deadline(), Some(5));
        assert!(turn(&mut watch, 5).await);

        let told = serde_json::to_value(watch.now(5).unwrap()).unwrap();
        assert_eq!(
            told,
            serde_json::json!({
                "code": 3, "isDay": false, "temp": -4.0, "unit": "C", "high": -3.4, "low": -8.1,
                "cloud": 100, "wind": { "speed": 35.0, "from": 242 },
                "sky": { "low": 100.0, "mid": 0.0, "high": 12.0, "sight": 24140.0, "depth": 0.05 },
                "sunrise": "07:16", "sunset": "16:24", "at": 1_798_101_000_000_u64,
            })
        );
        // About 15 minutes later, and not on the dot.
        let next = watch.deadline().unwrap();
        assert!(
            (5 + ASK_EVERY..5 + ASK_EVERY + 3 * MINUTE).contains(&next),
            "{next}"
        );
        assert!(!turn(&mut watch, next - 1).await);
        assert!(turn(&mut watch, next).await);
        assert_eq!(fake.heard().len(), 2);
    }

    #[tokio::test]
    async fn the_service_learns_two_decimals_and_the_unit_and_nothing_else() {
        let fake = Fake::start(Mood::Good(CHICAGO)).await;
        let mut watch = watch();
        watch.set(0, fake.subject(chicago(), UnitChoice::Auto));
        assert!(turn(&mut watch, 0).await);
        assert_eq!(watch.now(0).unwrap().unit, Unit::F);

        let heard = fake.heard().remove(0);
        let mut lines = heard.lines();
        assert_eq!(
            lines.next().unwrap(),
            "GET /v1/forecast?latitude=41.88&longitude=-87.63&current=temperature_2m,weather_code,is_day,cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,visibility,snow_depth,wind_speed_10m,wind_direction_10m&daily=temperature_2m_max,temperature_2m_min,sunrise,sunset&timezone=auto&forecast_days=1&timeformat=unixtime&wind_speed_unit=kmh&temperature_unit=fahrenheit HTTP/1.1"
        );
        let mut headers: Vec<String> = lines
            .filter(|line| !line.is_empty())
            .map(str::to_ascii_lowercase)
            .collect();
        headers.sort();
        assert_eq!(
            headers,
            [
                format!("host: {}", fake.address),
                format!(
                    "user-agent: contrail-receiver/{}",
                    env!("CARGO_PKG_VERSION")
                ),
            ]
        );
        assert!(!heard.contains("Chicago"));
    }

    #[test]
    fn fahrenheit_is_for_the_countries_that_use_it() {
        for country in ["US", "LR", "MM", "BS", "BZ", "KY", "PW", "FM", "MH"] {
            assert_eq!(
                Unit::of(UnitChoice::Auto, Some(country)),
                Unit::F,
                "{country}"
            );
        }
        for country in [Some("GB"), Some("CA"), Some("DE"), None] {
            assert_eq!(Unit::of(UnitChoice::Auto, country), Unit::C, "{country:?}");
        }
        assert_eq!(Unit::of(UnitChoice::C, Some("US")), Unit::C);
        assert_eq!(Unit::of(UnitChoice::F, Some("FR")), Unit::F);
        let own = Subject {
            place: paris(),
            unit: Unit::C,
            service: "https://weather.example/v1/forecast?apikey=k".into(),
        };
        assert!(
            own.url().starts_with(
                "https://weather.example/v1/forecast?apikey=k&latitude=48.85&longitude=2.35&"
            ) && !own.url().contains("temperature_unit"),
            "{}",
            own.url()
        );
    }

    #[tokio::test]
    async fn a_slow_answer_is_not_waited_for() {
        let fake = Fake::start(Mood::Slow(Duration::from_secs(30), CHICAGO)).await;
        let mut watch = watch();
        watch.set(0, fake.subject(chicago(), UnitChoice::C));
        let started = std::time::Instant::now();
        assert!(turn(&mut watch, 0).await);
        assert!(started.elapsed() < Duration::from_secs(10));
        assert_eq!(watch.now(0), None);
        assert_eq!(watch.problem(), Some(&Failure::Silent));
        // A minute of patience, then one more try.
        let next = watch.deadline().unwrap();
        assert!((MINUTE..MINUTE + MINUTE / 10).contains(&next), "{next}");
        fake.be(Mood::Good(CHICAGO));
        assert!(!turn(&mut watch, next - 1).await);
        assert!(turn(&mut watch, next).await);
        assert_eq!(watch.now(next).unwrap().temp, -4.0);
        assert_eq!(watch.problem(), None);
    }

    #[tokio::test]
    async fn a_question_that_nobody_answers_is_given_up() {
        let fake = Fake::start(Mood::Good(CHICAGO)).await;
        let mut watch = watch();
        watch.set(0, fake.subject(chicago(), UnitChoice::C));
        // Asked, and the one who was to ask never comes back.
        let lost = watch.tick(0).unwrap();
        assert_eq!(watch.deadline(), Some(LOST_AFTER));
        assert_eq!(watch.tick(LOST_AFTER - 1), None);
        assert_eq!(watch.tick(LOST_AFTER), None);
        assert_eq!(watch.problem(), Some(&Failure::Silent));
        let next = watch.deadline().unwrap();
        assert!(turn(&mut watch, next).await);
        assert!(watch.now(next).is_some());
        // What comes after all is too late to count.
        watch.answer(next + 1, lost.round, Err(Failure::Unreadable));
        assert!(watch.now(next + 1).is_some() && watch.problem().is_none());
    }

    #[tokio::test]
    async fn a_broken_answer_is_no_weather() {
        let fake = Fake::start(Mood::Good("<html>Welcome to the hotel's network</html>")).await;
        let mut watch = watch();
        watch.set(0, fake.subject(chicago(), UnitChoice::C));
        let moods = [
            (
                Mood::Good("<html>Welcome to the hotel's network</html>"),
                Failure::Unreadable,
            ),
            (
                Mood::Good("{\"current\":{\"temperature_2m\":3.0}}"),
                Failure::Unreadable,
            ),
            (
                Mood::Good(
                    "{\"current\":{\"time\":1798101000,\"temperature_2m\":null,\"weather_code\":3,\"is_day\":0,\"cloud_cover\":100,\"wind_speed_10m\":35.0,\"wind_direction_10m\":242}}",
                ),
                Failure::Unreadable,
            ),
            (
                Mood::Refuses(
                    400,
                    "{\"error\":true,\"reason\":\"Latitude must be in range of -90 to 90°.\"}",
                ),
                Failure::Unreadable,
            ),
            (Mood::Refuses(503, "busy"), Failure::Silent),
            (Mood::BreaksOff, Failure::Silent),
            (Mood::Away, Failure::Silent),
        ];
        // Twice as long every time, up to half an hour, and never to the second.
        let mut now = 0;
        for ((mood, failure), minutes) in moods.into_iter().zip([1, 2, 4, 8, 16, 30, 30]) {
            fake.be(mood);
            assert!(turn(&mut watch, now).await);
            assert_eq!(watch.problem(), Some(&failure));
            assert_eq!(watch.now(now), None);
            let next = watch.deadline().unwrap();
            let wait = minutes * MINUTE;
            assert!(
                (wait..wait + wait / 10).contains(&(next - now)),
                "{minutes}"
            );
            now = next;
        }
    }

    #[tokio::test]
    async fn a_service_that_has_had_enough_is_left_alone_for_a_while() {
        let enough = "{\"error\":true,\"reason\":\"Daily API request limit exceeded. Please try again tomorrow.\"}";
        let fake = Fake::start(Mood::Refuses(429, enough)).await;
        let mut watch = watch();
        watch.set(0, fake.subject(chicago(), UnitChoice::C));
        assert!(turn(&mut watch, 0).await);
        assert_eq!(watch.problem(), Some(&Failure::Busy));
        assert!(watch.deadline().unwrap() >= LONGEST_RETRY);
        // A network that comes back is no reason to ask sooner, but it is one to ask.
        watch.try_again(MINUTE);
        assert!(turn(&mut watch, MINUTE).await);
        assert!(watch.deadline().unwrap() >= MINUTE + LONGEST_RETRY);
    }

    #[tokio::test]
    async fn a_service_that_is_away_for_three_hours() {
        let fake = Fake::start(Mood::Good(CHICAGO)).await;
        let mut watch = watch();
        watch.set(0, fake.subject(chicago(), UnitChoice::C));
        assert!(turn(&mut watch, 0).await);

        fake.be(Mood::Away);
        let (mut asked, mut dark_since) = (0, None);
        // The app looks at its clock at least this often.
        for now in (0..=180 * MINUTE).step_by(20_000) {
            asked += u32::from(turn(&mut watch, now).await);
            if watch.now(now).is_none() && dark_since.is_none() {
                dark_since = Some(now);
            }
        }
        // The last answer is good for two hours, and then nobody knows the weather.
        assert_eq!(dark_since, Some(120 * MINUTE));
        assert_eq!(watch.problem(), Some(&Failure::Silent));
        // With patience: a handful of questions in three hours, not one a minute.
        assert!((8..=11).contains(&asked), "{asked}");
        assert_eq!(fake.heard().len() as u32, asked + 1);

        fake.be(Mood::Good(PARIS));
        let mut back = None;
        for now in (180 * MINUTE..=215 * MINUTE).step_by(20_000) {
            turn(&mut watch, now).await;
            if watch.now(now).is_some() {
                back = Some(now);
                break;
            }
        }
        // By the next question, which is half an hour away at most.
        assert!(back.is_some_and(|back| back <= 211 * MINUTE), "{back:?}");
        assert_eq!(watch.problem(), None);
    }

    #[tokio::test]
    async fn the_answer_for_a_place_that_was_left_is_dropped() {
        let fake = Fake::start(Mood::Slow(Duration::from_millis(150), CHICAGO)).await;
        let mut watch = watch();
        watch.set(0, fake.subject(chicago(), UnitChoice::C));
        let old = watch.tick(0).unwrap();
        let on_its_way = tokio::spawn({
            let old = old.clone();
            async move { forecast(&old, None, PATIENCE).await }
        });
        while fake.heard().is_empty() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }

        // The owner says Paris while Chicago's weather is still on its way.
        watch.set(1000, fake.subject(paris(), UnitChoice::C));
        fake.be(Mood::Good(PARIS));
        let new = watch.tick(1000).unwrap();
        assert!(
            new.url.contains("latitude=48.85&longitude=2.35&"),
            "{}",
            new.url
        );

        let late = on_its_way.await.unwrap();
        assert_eq!(late.as_ref().map(|report| report.temp), Ok(-4.0));
        watch.answer(1200, old.round, late.clone());
        assert_eq!(
            watch.now(1200),
            None,
            "Chicago's weather under the name of Paris"
        );

        watch.answer(1300, new.round, forecast(&new, None, PATIENCE).await);
        assert_eq!(watch.now(1300).unwrap().temp, 6.2);
        assert_eq!(watch.now(1300).unwrap().sunrise.as_deref(), Some("08:44"));
        // And should it come a second time, it changes nothing either.
        watch.answer(1400, old.round, late);
        assert_eq!(watch.now(1400).unwrap().temp, 6.2);

        // Forgetting the place forgets the weather, and asks nobody any more.
        watch.set(2000, None);
        assert_eq!((watch.now(2000), watch.deadline()), (None, None));
        assert_eq!(watch.tick(10 * 60 * MINUTE), None);
    }

    #[tokio::test]
    async fn another_unit_needs_no_new_answer() {
        let fake = Fake::start(Mood::Good(CHICAGO)).await;
        let mut watch = watch();
        watch.set(0, fake.subject(chicago(), UnitChoice::C));
        assert!(turn(&mut watch, 0).await);
        let next = watch.deadline();

        for _ in 0..3 {
            watch.set(1000, fake.subject(chicago(), UnitChoice::F));
            let now = watch.now(1000).unwrap();
            assert_eq!(
                (now.unit, now.temp, now.high, now.low),
                (Unit::F, 24.8, Some(25.9), Some(17.4))
            );
            watch.set(2000, fake.subject(chicago(), UnitChoice::C));
            let now = watch.now(2000).unwrap();
            assert_eq!(
                (now.unit, now.temp, now.high, now.low),
                (Unit::C, -4.0, Some(-3.4), Some(-8.1))
            );
        }
        assert_eq!(watch.deadline(), next);
        assert!(!turn(&mut watch, 3000).await);
        assert_eq!(fake.heard().len(), 1);

        // One that is on its way in the old unit is asked again.
        let next = next.unwrap();
        let celsius = watch.tick(next).unwrap();
        watch.set(next + 5, fake.subject(chicago(), UnitChoice::F));
        let fahrenheit = watch.tick(next + 5).unwrap();
        assert!(fahrenheit.url.ends_with("&temperature_unit=fahrenheit"));
        watch.answer(
            next + 9,
            celsius.round,
            forecast(&celsius, None, PATIENCE).await,
        );
        assert_eq!(watch.now(next + 9).unwrap().temp, 24.8);
    }

    #[tokio::test]
    async fn a_computer_that_slept_does_not_show_last_night() {
        let fake = Fake::start(Mood::Good(CHICAGO)).await;
        let mut watch = watch();
        watch.set(0, fake.subject(chicago(), UnitChoice::C));
        assert!(turn(&mut watch, 0).await);

        // A nap: what is held is still good, and a new answer is asked for at once.
        watch.skipped(MINUTE, 40 * MINUTE);
        assert!(watch.now(MINUTE).is_some());
        assert_eq!(watch.deadline(), Some(MINUTE));
        fake.be(Mood::Away);
        assert!(turn(&mut watch, MINUTE).await);
        // It is as old as it is, whatever the receiver's own clock says.
        assert!(watch.now(80 * MINUTE - 1).is_some());
        assert_eq!(watch.now(80 * MINUTE), None);

        // A night: nothing is shown until there is an answer.
        fake.be(Mood::Good(CHICAGO));
        let now = watch.deadline().unwrap();
        assert!(turn(&mut watch, now).await);
        assert!(watch.now(now).is_some());
        watch.skipped(now + MINUTE, 9 * 60 * MINUTE);
        assert_eq!(watch.now(now + MINUTE), None);
        assert!(turn(&mut watch, now + MINUTE).await);
        assert!(watch.now(now + MINUTE).is_some());
    }

    #[test]
    fn the_far_north_has_days_without_a_sunrise() {
        // What the service said about Longyearbyen on the same night.
        let polar = r#"{"latitude":78.20738,"longitude":15.697675,"utc_offset_seconds":3600,"timezone":"Arctic/Longyearbyen","current":{"time":1798102800,"interval":900,"temperature_2m":-15.9,"weather_code":0,"is_day":0,"cloud_cover":13,"wind_speed_10m":8.4,"wind_direction_10m":293},"daily":{"time":[1798066800],"temperature_2m_max":[-14.8],"temperature_2m_min":[-18.1],"sunrise":[1798066800],"sunset":[1798066800]}}"#;
        let report = Report::read(polar.as_bytes(), Unit::C).unwrap();
        assert_eq!((&report.sunrise, &report.sunset), (&None, &None));
        assert_eq!(
            (report.temp, report.is_day, report.cloud),
            (-15.9, false, 13)
        );
        let told = serde_json::to_value(&report).unwrap();
        assert!(told.get("sunrise").is_none() && told.get("sunset").is_none());
        assert_eq!(told["high"], -14.8);

        // Numbers that the service does not have are left out, and nothing else is.
        let gaps = r#"{"utc_offset_seconds":-3600,"current":{"time":1798101900,"temperature_2m":-11.3,"weather_code":71,"is_day":1,"cloud_cover":96.4,"wind_speed_10m":22.0,"wind_direction_10m":360},"daily":{"temperature_2m_max":[null],"temperature_2m_min":[-14.0],"sunrise":[0],"sunset":[1798066800]}}"#;
        let report = Report::read(gaps.as_bytes(), Unit::C).unwrap();
        assert_eq!((&report.sunrise, &report.sunset), (&None, &None));
        assert_eq!((report.high, report.low), (None, Some(-14.0)));
        assert_eq!(
            (report.cloud, report.wind.from, report.is_day),
            (96, 0, true)
        );
        assert!(serde_json::to_value(&report).unwrap().get("high").is_none());
        // No day at all in the answer is fine too.
        let bare = r#"{"current":{"time":1798101900,"temperature_2m":1,"weather_code":0,"is_day":1,"cloud_cover":0,"wind_speed_10m":0,"wind_direction_10m":0}}"#;
        assert_eq!(
            Report::read(bare.as_bytes(), Unit::C).unwrap().sky,
            Sky::default()
        );
    }

    #[tokio::test]
    async fn towns_are_looked_up_five_at_most() {
        let fake = Fake::start(Mood::Good(TOWNS)).await;
        let lookup = fake.url("/v1/search");
        let found = search(&lookup, "  Chicago ", None, PATIENCE).await.unwrap();
        assert_eq!(found.len(), 5);
        assert_eq!(found[0].full_name(), "Chicago, Illinois, United States");
        assert_eq!(found[1].full_name(), "Chicago, Jalisco, Mexico");
        let place = found[0].place().unwrap();
        assert_eq!(
            (place.coordinates().as_str(), place.country.as_deref()),
            ("41.85, -87.65", Some("US"))
        );
        assert_eq!(
            serde_json::to_value(&found[4]).unwrap(),
            serde_json::json!({ "name": "Chicago", "region": "Niassa Province", "country": "Mozambique", "countryCode": "MZ", "lat": -12.82, "lon": 34.79 })
        );

        search(&lookup, "São Paulo & co", None, PATIENCE)
            .await
            .unwrap();
        let heard = fake.heard();
        assert!(
            heard[0].starts_with(
                "GET /v1/search?name=Chicago&count=5&language=en&format=json HTTP/1.1\r\n"
            ),
            "{}",
            heard[0]
        );
        assert!(
            heard[1].starts_with("GET /v1/search?name=S%C3%A3o%20Paulo%20%26%20co&count=5&"),
            "{}",
            heard[1]
        );
    }

    #[tokio::test]
    async fn a_place_that_does_not_exist_is_an_empty_list() {
        let fake = Fake::start(Mood::Good("{\"generationtime_ms\":0.31}")).await;
        let lookup = fake.url("/v1/search");
        assert_eq!(
            search(&lookup, "Xyzzyville", None, PATIENCE).await,
            Ok(Vec::new())
        );
        // One letter finds nothing there, so nobody is asked.
        assert_eq!(search(&lookup, " x ", None, PATIENCE).await, Ok(Vec::new()));
        assert_eq!(fake.heard().len(), 1);

        fake.be(Mood::Good("[]"));
        assert_eq!(
            search(&lookup, "Chicago", None, PATIENCE).await,
            Err(Failure::Unreadable)
        );
        fake.be(Mood::Away);
        assert_eq!(
            search(&lookup, "Chicago", None, PATIENCE).await,
            Err(Failure::Silent)
        );
        // An address over https needs certificates, and a machine may have none.
        let secure = lookup.replace("http://", "https://");
        assert_eq!(
            search(&secure, "Chicago", None, PATIENCE).await,
            Err(Failure::Silent)
        );
    }

    #[test]
    fn numbers_are_a_place_without_a_name() {
        let place = coordinates(" 41.8781, -87.6298 ").unwrap();
        assert_eq!(
            (place.name.as_str(), place.coordinates().as_str()),
            ("", "41.88, -87.63")
        );
        assert_eq!(place.country, None);
        for other in ["41.88 -87.63", "41.88;-87.63", "41.88 ,\t-87.63"] {
            assert_eq!(coordinates(other), Some(place.clone()), "{other}");
        }
        for not in [
            "100 Mile House",
            "41.88,-87.63,5",
            "Chicago",
            "41.88",
            "41.88,",
            "95,3",
            "41.88,-187",
            "x,y",
            "Paris, Texas",
        ] {
            assert_eq!(coordinates(not), None, "{not}");
        }
    }
}
