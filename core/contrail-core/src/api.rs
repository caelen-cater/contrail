//! The relay's HTTP API (PROTOCOL.md section 5.3), without the HTTP.
//!
//! This module writes requests and reads answers. The engines ask for a request
//! with an output, and the caller hands the answer back. The functions here are for
//! the two calls that come before there is an engine.

use core::fmt;

use serde_json::Value;
use thiserror::Error;

use crate::{address::RelayAddress, ids::DeviceId, pairing::is_public_half};

/// One HTTP request. The caller sends it and gives the [`HttpResponse`] back.
#[derive(Clone, PartialEq, Eq)]
pub struct HttpRequest {
    /// Tells the answers of one engine apart. `0` when there is no engine.
    pub id: u64,
    /// `GET` or `POST`.
    pub method: String,
    /// The full URL.
    pub url: String,
    /// Goes into `Authorization: Bearer <token>`.
    pub bearer: Option<String>,
    /// A JSON body, for `Content-Type: application/json`.
    pub body: Option<String>,
}

impl fmt::Debug for HttpRequest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "HttpRequest({} {} {})", self.id, self.method, self.url)
    }
}

/// The answer to an [`HttpRequest`].
#[derive(Clone, PartialEq, Eq)]
pub struct HttpResponse {
    /// The status code.
    pub status: u16,
    /// The `Retry-After` header, in seconds.
    pub retry_after: Option<u64>,
    /// The body.
    pub body: Vec<u8>,
}

impl HttpResponse {
    fn json(&self) -> Option<Value> {
        serde_json::from_slice(&self.body).ok()
    }
}

impl fmt::Debug for HttpResponse {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "HttpResponse({}, {} bytes)",
            self.status,
            self.body.len()
        )
    }
}

fn get(relay: &RelayAddress, path: &str) -> HttpRequest {
    HttpRequest {
        id: 0,
        method: "GET".to_owned(),
        url: format!("{}{path}", relay.origin()),
        bearer: None,
        body: None,
    }
}

/// Asks a relay which receiver has a public half. Never put more of a code in it.
pub fn resolve_code(relay: &RelayAddress, public_half: &str) -> HttpRequest {
    get(relay, &format!("/v1/pair/code/{public_half}"))
}

/// Why a relay did not say which receiver has a code.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Error)]
pub enum ResolveError {
    /// The relay knows no such code.
    #[error("no receiver has this code")]
    NoSuchCode,
    /// Too many lookups.
    #[error("too many tries, wait before the next one")]
    RateLimited {
        /// Seconds.
        retry_after: Option<u64>,
    },
    /// The relay did not answer, or not with sense.
    #[error("the relay did not answer")]
    Failed,
}

/// Reads the answer to [`resolve_code`].
pub fn resolved_code(response: &HttpResponse) -> Result<DeviceId, ResolveError> {
    match response.status {
        200 => response
            .json()
            .and_then(|json| DeviceId::parse(json.get("deviceId")?.as_str()?).ok())
            .ok_or(ResolveError::Failed),
        400 | 404 => Err(ResolveError::NoSuchCode),
        429 => Err(ResolveError::RateLimited {
            retry_after: response.retry_after,
        }),
        _ => Err(ResolveError::Failed),
    }
}

/// Asks a relay what it is.
pub fn relay_info(relay: &RelayAddress) -> HttpRequest {
    get(relay, "/.well-known/contrail")
}

/// What a relay says about itself.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RelayInfo {
    /// Name and version of its software.
    pub software: String,
    /// The protocol versions it speaks.
    pub protocol: Vec<u64>,
    /// Its host value.
    pub host: String,
    /// `pair-code`, `turn`, `web`, or something from a later version.
    pub features: Vec<String>,
    /// How many characters the longest code here has. An app may connect as soon as
    /// that many are typed. Without it, a shorter text may be the beginning of a longer
    /// code, and the person has to say that it is complete.
    pub code_length: Option<u64>,
}

/// Reads the answer to [`relay_info`]. `None` when this is not a relay.
pub fn read_relay_info(response: &HttpResponse) -> Option<RelayInfo> {
    let json = (response.status == 200)
        .then(|| response.json())
        .flatten()?;
    let text = |key: &str| json.get(key)?.as_str().map(str::to_owned);
    Some(RelayInfo {
        software: text("software")?,
        protocol: json
            .get("protocol")?
            .as_array()?
            .iter()
            .filter_map(Value::as_u64)
            .collect(),
        host: text("host")?,
        features: texts(json.get("features")?)?,
        code_length: json.get("codeLength").and_then(Value::as_u64),
    })
}

fn texts(json: &Value) -> Option<Vec<String>> {
    Some(
        json.as_array()?
            .iter()
            .filter_map(|t| t.as_str().map(str::to_owned))
            .collect(),
    )
}

/// A public half that the relay gave this receiver.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CodeGrant {
    /// The public half.
    pub code: String,
    /// How many seconds it lasts without a renewal.
    pub ttl: u64,
}

pub(crate) fn code_body(renew: Option<&str>) -> String {
    match renew {
        Some(code) => serde_json::json!({ "renew": code }).to_string(),
        None => "{}".to_owned(),
    }
}

pub(crate) fn read_code_grant(response: &HttpResponse) -> Option<CodeGrant> {
    let json = response.json()?;
    let code = json.get("code")?.as_str()?;
    let ttl = json.get("ttl")?.as_u64().filter(|ttl| *ttl > 0)?;
    is_public_half(code).then(|| CodeGrant {
        code: code.to_owned(),
        ttl,
    })
}

/// One entry of WebRTC's `iceServers`.
#[derive(Clone, PartialEq, Eq)]
pub struct IceServer {
    /// `stun:`, `turn:` and `turns:` URLs.
    pub urls: Vec<String>,
    /// For TURN.
    pub username: Option<String>,
    /// For TURN.
    pub credential: Option<String>,
}

impl fmt::Debug for IceServer {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "IceServer({:?})", self.urls)
    }
}

/// The servers for one WebRTC connection.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct IceServers {
    /// Empty when the relay has none, or could not be asked.
    pub servers: Vec<IceServer>,
    /// How many seconds the credentials last. `0` when there are none.
    pub ttl: u64,
}

pub(crate) fn read_ice_servers(response: &HttpResponse) -> Option<IceServers> {
    let json = response.json()?;
    let servers = json
        .get("iceServers")?
        .as_array()?
        .iter()
        .filter_map(|server| {
            let urls = match server.get("urls")? {
                Value::String(url) => vec![url.clone()],
                urls => texts(urls)?,
            };
            let text = |key: &str| server.get(key).and_then(Value::as_str).map(str::to_owned);
            Some(IceServer {
                urls,
                username: text("username"),
                credential: text("credential"),
            })
        });
    Some(IceServers {
        servers: servers.collect(),
        ttl: json.get("ttl")?.as_u64()?,
    })
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    fn answer(status: u16, body: &str) -> HttpResponse {
        HttpResponse {
            status,
            retry_after: Some(7),
            body: body.as_bytes().to_vec(),
        }
    }

    #[test]
    fn a_lookup_says_which_receiver_or_why_not() {
        let relay = RelayAddress::parse("http://10.0.0.7:8080").unwrap();
        assert_eq!(
            resolve_code(&relay, "K7").url,
            "http://10.0.0.7:8080/v1/pair/code/K7"
        );
        let found = resolved_code(&answer(200, r#"{"deviceId":"mfrggzdfmztwq2lknnwg"}"#));
        assert_eq!(found.unwrap().as_str(), "mfrggzdfmztwq2lknnwg");
        for (status, body, error) in [
            (404, "", ResolveError::NoSuchCode),
            (
                429,
                "",
                ResolveError::RateLimited {
                    retry_after: Some(7),
                },
            ),
            (502, "<html>", ResolveError::Failed),
            (200, r#"{"deviceId":"../../etc"}"#, ResolveError::Failed),
            (200, "[", ResolveError::Failed),
        ] {
            assert_eq!(resolved_code(&answer(status, body)), Err(error));
        }
    }

    #[test]
    fn a_relay_may_say_how_long_its_codes_are() {
        let read = |more: &str| {
            let body = format!(
                r#"{{"software":"x/1","protocol":[1,"?"],"host":"a","features":["turn"]{more}}}"#
            );
            read_relay_info(&answer(200, &body)).unwrap()
        };
        assert_eq!(read("").code_length, None);
        assert_eq!(read(r#","codeLength":7"#).code_length, Some(7));
        assert_eq!(read("").protocol, [1]);
        assert_eq!(read_relay_info(&answer(200, "<html>")), None);
    }

    #[test]
    fn a_grant_needs_a_code_that_can_be_shown() {
        let read = |body: &str| read_code_grant(&answer(200, body)).map(|grant| grant.code);
        assert_eq!(read(r#"{"code":"K7","ttl":600}"#).as_deref(), Some("K7"));
        assert_eq!(read(r#"{"code":"k7","ttl":600}"#), None);
        assert_eq!(read(r#"{"code":"K7","ttl":0}"#), None);
        assert_eq!(read(r#"{"code":"<b>","ttl":600}"#), None);
    }

    #[test]
    fn ice_servers_are_read_and_their_secrets_are_not_printed() {
        let body = r#"{"iceServers":[{"urls":["turn:a"],"username":"u","credential":"hush"},{"urls":"stun:b"},3],"ttl":3600}"#;
        let servers = read_ice_servers(&answer(200, body)).unwrap();
        assert_eq!(servers.servers.len(), 2);
        assert_eq!(servers.servers[0].credential.as_deref(), Some("hush"));
        assert!(!format!("{servers:?}").contains("hush"));
    }
}
