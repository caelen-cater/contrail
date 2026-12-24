//! What goes to and comes from the app's HTTP client.

use contrail_core::api;

use crate::number::{code, signed, unsigned};

/// One HTTP request for the app to make.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct HttpRequest {
    /// Goes back with the answer to `http_done`. 0 when no engine has asked.
    pub id: i64,
    /// `GET` or `POST`.
    pub method: String,
    /// The full URL.
    pub url: String,
    /// When there is one, send `Authorization: Bearer <token>`.
    pub bearer: Option<String>,
    /// When there is one, send it with `Content-Type: application/json`.
    pub body: Option<String>,
}

impl From<api::HttpRequest> for HttpRequest {
    fn from(request: api::HttpRequest) -> Self {
        Self {
            id: signed(request.id),
            method: request.method,
            url: request.url,
            bearer: request.bearer,
            body: request.body,
        }
    }
}

/// The answer to an `HttpRequest`.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct HttpResponse {
    /// The status code.
    pub status: i32,
    /// The `Retry-After` header, when it is a number of seconds.
    #[uniffi(default = None)]
    pub retry_after: Option<i64>,
    /// The body.
    pub body: Vec<u8>,
}

impl From<HttpResponse> for api::HttpResponse {
    fn from(response: HttpResponse) -> Self {
        Self {
            status: code(Some(response.status)).unwrap_or(0),
            retry_after: response.retry_after.map(unsigned),
            body: response.body,
        }
    }
}

/// One entry of WebRTC's list of ICE servers.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct IceServer {
    /// `stun:`, `turn:` and `turns:` URLs.
    pub urls: Vec<String>,
    /// For TURN.
    pub username: Option<String>,
    /// For TURN.
    pub credential: Option<String>,
}

pub(crate) fn ice_servers(servers: api::IceServers) -> (Vec<IceServer>, i64) {
    let list = servers.servers.into_iter().map(|server| IceServer {
        urls: server.urls,
        username: server.username,
        credential: server.credential,
    });
    (list.collect(), signed(servers.ttl))
}
