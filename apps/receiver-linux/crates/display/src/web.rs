//! The receiver's own web server: the UI for its display, the local API
//! (spec/openapi/receiver.yaml) and the socket for apps on the same network.

use std::convert::Infallible;
use std::net::SocketAddr;
use std::sync::Arc;

use axum::extract::ws::{WebSocket, WebSocketUpgrade};
use axum::extract::{ConnectInfo, Path, Query, Request, State};
use axum::http::{HeaderMap, Method, StatusCode, Uri, header};
use axum::middleware::{self, Next};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use futures_util::{Stream, StreamExt};
use include_dir::{Dir, include_dir};
use serde::Deserialize;
use serde_json::{Value, json};
use subtle::ConstantTimeEq;
use tokio::sync::{mpsc, oneshot, watch};
use tokio_stream::wrappers::WatchStream;

use crate::config::{
    self, Approval, ApprovalMethod, Card, Clock, Corner, Degrees, HomeWeather, Outlook, Size,
    UnitChoice,
};

static UI: Dir<'_> = include_dir!("$CARGO_MANIFEST_DIR/../../ui");
const MAX_BODY: usize = 64 * 1024;

/// What the web server asks of the app.
pub enum Ask {
    Api(Call, oneshot::Sender<Result<Value, ApiError>>),
    Ui(UiAction),
    /// An app on the same network opened a socket.
    Direct(Box<WebSocket>),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Call {
    Status,
    Display(DisplayChange),
    Home(HomeChange),
    Show {
        url: String,
        seconds: u64,
    },
    EndSession,
    Policy(PolicyChange),
    Overlay(OverlayChange),
    RotateCode,
    Approve {
        id: String,
        allow: bool,
        remember: Option<bool>,
    },
    Devices,
    Forget(String),
    /// The towns of this name.
    Places(String),
    /// Where the display is. `None` when nobody is to know any more.
    Place(Option<PlaceChange>),
    Weather(WeatherChange),
    AirPlay(AirPlayChange),
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DisplayChange {
    pub name: Option<String>,
    /// 0 to 100.
    pub volume: Option<u8>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HomeChange {
    /// `Some(None)` goes back to our own screen.
    #[serde(default, deserialize_with = "present")]
    pub url: Option<Option<String>>,
    pub refresh_sec: Option<u32>,
    pub screen: Option<String>,
    pub clock: Option<Clock>,
    #[serde(default, deserialize_with = "switch")]
    pub show_name: Option<bool>,
    #[serde(default, deserialize_with = "switch")]
    pub show_clock: Option<bool>,
    #[serde(default, deserialize_with = "switch")]
    pub show_date: Option<bool>,
    pub weather: Option<HomeWeather>,
    pub card: Option<Card>,
    pub view: Option<Outlook>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PlaceChange {
    /// What the home screen calls the place. Left out for a place without a name.
    #[serde(default)]
    pub name: String,
    pub lat: Degrees,
    pub lon: Degrees,
    /// Two letters, such as `US`. Decides between Celsius and Fahrenheit.
    pub country: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WeatherChange {
    pub unit: Option<UnitChoice>,
    pub service: Option<String>,
    pub lookup: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PolicyChange {
    pub approval: Option<Approval>,
    pub rotate_code: Option<bool>,
    pub remember: Option<bool>,
    pub approval_method: Option<ApprovalMethod>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OverlayChange {
    pub qr: Option<bool>,
    pub corner: Option<Corner>,
    pub size: Option<Size>,
    pub during_cast: Option<bool>,
}

/// Which program it is and what else it is told is for the settings file alone: whoever
/// can write that file can run programs here already.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AirPlayChange {
    #[serde(default, deserialize_with = "switch")]
    pub enabled: Option<bool>,
    /// Four digits, or empty for none.
    pub code: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ShowBody {
    url: Option<String>,
    duration_sec: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ApproveBody {
    id: String,
    allow: bool,
    remember: Option<bool>,
}

/// What the UI page reports back.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum UiAction {
    Shown {
        what: Shown,
    },
    Approve {
        id: String,
        allow: bool,
        remember: bool,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Shown {
    Home,
    Black,
    Cast,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApiError {
    pub status: StatusCode,
    pub code: &'static str,
    pub message: String,
}

impl ApiError {
    pub fn bad_request(message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::BAD_REQUEST,
            code: "bad_request",
            message: message.into(),
        }
    }

    pub fn not_supported(message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::CONFLICT,
            code: "not_supported",
            message: message.into(),
        }
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::NOT_FOUND,
            code: "not_found",
            message: message.into(),
        }
    }

    /// A service that the receiver had to ask did not help.
    pub fn no_answer(message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::BAD_GATEWAY,
            code: "internal",
            message: message.into(),
        }
    }

    fn unauthorized() -> Self {
        Self {
            status: StatusCode::UNAUTHORIZED,
            code: "unauthorized",
            message: "send the token as \"Authorization: Bearer ...\"".into(),
        }
    }

    fn internal() -> Self {
        Self {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            code: "internal",
            message: "the receiver is shutting down".into(),
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (
            self.status,
            Json(json!({ "error": { "code": self.code, "message": self.message } })),
        )
            .into_response()
    }
}

#[derive(Clone)]
pub struct Web {
    pub asks: mpsc::UnboundedSender<Ask>,
    /// The state for the UI page, as JSON text.
    pub ui: watch::Receiver<Arc<str>>,
    pub api_token: Arc<str>,
    /// Made anew on each start. Only the receiver's own page gets it.
    pub ui_key: Arc<str>,
}

pub fn router(web: Web) -> Router {
    let api = Router::new()
        .route(
            "/v1/status",
            get(|State(web): State<Web>| ask(web, Call::Status)),
        )
        .route(
            "/v1/display",
            put(
                |State(web): State<Web>, Body(change): Body<DisplayChange>| {
                    ask(web, Call::Display(change))
                },
            ),
        )
        .route(
            "/v1/home",
            put(|State(web): State<Web>, Body(change): Body<HomeChange>| {
                ask(web, Call::Home(change))
            }),
        )
        .route("/v1/show", post(show))
        .route(
            "/v1/session/end",
            post(|State(web): State<Web>| ask(web, Call::EndSession)),
        )
        .route(
            "/v1/policy",
            put(|State(web): State<Web>, Body(change): Body<PolicyChange>| {
                ask(web, Call::Policy(change))
            }),
        )
        .route(
            "/v1/overlay",
            put(
                |State(web): State<Web>, Body(change): Body<OverlayChange>| {
                    ask(web, Call::Overlay(change))
                },
            ),
        )
        .route(
            "/v1/code/rotate",
            post(|State(web): State<Web>| ask(web, Call::RotateCode)),
        )
        .route("/v1/approval", post(approve))
        .route(
            "/v1/devices",
            get(|State(web): State<Web>| ask(web, Call::Devices)),
        )
        .route(
            "/v1/devices/{id}",
            delete(|State(web): State<Web>, Path(id): Path<String>| ask(web, Call::Forget(id))),
        )
        .route("/v1/places", get(places))
        .route(
            "/v1/place",
            put(|State(web): State<Web>, Body(place): Body<PlaceChange>| {
                ask(web, Call::Place(Some(place)))
            })
            .delete(|State(web): State<Web>| ask(web, Call::Place(None))),
        )
        .route(
            "/v1/weather",
            put(
                |State(web): State<Web>, Body(change): Body<WeatherChange>| {
                    ask(web, Call::Weather(change))
                },
            ),
        )
        .route(
            "/v1/airplay",
            put(
                |State(web): State<Web>, Body(change): Body<AirPlayChange>| {
                    ask(web, Call::AirPlay(change))
                },
            ),
        )
        .route_layer(middleware::from_fn_with_state(web.clone(), check_token));

    let ui = Router::new()
        .route("/ui/events", get(events))
        .route("/ui/action", post(action))
        .route_layer(middleware::from_fn_with_state(web.clone(), check_ui_key))
        .route("/ui/", get(|| file("index.html")))
        .route(
            "/ui/{*path}",
            get(|Path(path): Path<String>| async move { file(&path).await }),
        );

    Router::new()
        .merge(api)
        .merge(ui)
        .route("/v1/ws", get(direct))
        .route("/", get(|| file("settings.html")))
        .method_not_allowed_fallback(|method: Method, uri: Uri| async move {
            ApiError {
                status: StatusCode::METHOD_NOT_ALLOWED,
                ..ApiError::bad_request(format!("{} does not take {method}", uri.path()))
            }
        })
        .fallback(
            |uri: Uri| async move { ApiError::not_found(format!("nothing at {}", uri.path())) },
        )
        .layer(axum::extract::DefaultBodyLimit::max(MAX_BODY))
        .with_state(web)
}

async fn ask(web: Web, call: Call) -> Result<Json<Value>, ApiError> {
    let (sender, answer) = oneshot::channel();
    web.asks
        .send(Ask::Api(call, sender))
        .map_err(|_| ApiError::internal())?;
    answer.await.map_err(|_| ApiError::internal())?.map(Json)
}

async fn show(State(web): State<Web>, Body(body): Body<ShowBody>) -> Result<Json<Value>, ApiError> {
    if body.duration_sec > 86_400 {
        return Err(ApiError::bad_request("durationSec is at most 86400"));
    }
    let url = match body.url {
        Some(url) => url,
        None if body.duration_sec == 0 => String::new(),
        None => return Err(ApiError::bad_request("url is missing")),
    };
    ask(
        web,
        Call::Show {
            url,
            seconds: body.duration_sec,
        },
    )
    .await
}

async fn approve(
    State(web): State<Web>,
    Body(body): Body<ApproveBody>,
) -> Result<Json<Value>, ApiError> {
    ask(
        web,
        Call::Approve {
            id: body.id,
            allow: body.allow,
            remember: body.remember,
        },
    )
    .await
}

async fn places(
    State(web): State<Web>,
    Query(mut query): Query<std::collections::HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let name = query
        .remove("q")
        .ok_or_else(|| ApiError::bad_request("q is missing: the name of a town"))?;
    ask(web, Call::Places(name)).await
}

/// A JSON body, whatever its content type, with our kind of error.
struct Body<T>(T);

impl<S: Send + Sync, T: serde::de::DeserializeOwned> axum::extract::FromRequest<S> for Body<T> {
    type Rejection = ApiError;

    async fn from_request(request: Request, state: &S) -> Result<Self, ApiError> {
        let bytes = axum::body::Bytes::from_request(request, state)
            .await
            .map_err(|error| ApiError::bad_request(error.to_string()))?;
        serde_json::from_slice(&bytes)
            .map(Self)
            .map_err(|error| ApiError::bad_request(error.to_string()))
    }
}

fn present<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Option<String>>, D::Error> {
    Option::<String>::deserialize(deserializer).map(Some)
}

/// A switch of the home screen, with the same answer to `"on"` as the settings file gives.
fn switch<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Option<bool>, D::Error> {
    #[derive(Deserialize)]
    struct Given(#[serde(deserialize_with = "config::switch")] bool);
    Ok(Option::<Given>::deserialize(deserializer)?.map(|Given(on)| on))
}

async fn check_token(
    State(web): State<Web>,
    headers: HeaderMap,
    request: Request,
    next: Next,
) -> Response {
    if let Err(error) = same_origin(&headers) {
        return error.into_response();
    }
    let given = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "));
    if !given.is_some_and(|given| fits(given, &web.api_token)) {
        return ApiError::unauthorized().into_response();
    }
    next.run(request).await
}

async fn check_ui_key(
    State(web): State<Web>,
    ConnectInfo(from): ConnectInfo<SocketAddr>,
    Query(query): Query<std::collections::HashMap<String, String>>,
    request: Request,
    next: Next,
) -> Response {
    // The key is in the browser's command line, which every user of this computer can
    // read. Our page comes over IPv4, so a connection without a known user is not ours.
    let allowed = from.ip().to_canonical().is_loopback()
        && query.get("k").is_some_and(|key| same(key, &web.ui_key))
        && crate::owner::is_ours(from);
    if allowed {
        next.run(request).await
    } else {
        ApiError::unauthorized().into_response()
    }
}

/// A key as somebody has copied it from a screen: in small letters, without the dashes or
/// with spaces in their place.
fn fits(given: &str, expected: &str) -> bool {
    let plain = |key: &str| {
        let kept = key.chars().filter(char::is_ascii_alphanumeric);
        kept.collect::<String>().to_ascii_uppercase()
    };
    let wanted = plain(expected);
    // A key of somebody's own making may be all dots and dashes.
    if wanted.len() < 16 {
        return same(given, expected);
    }
    same(&plain(given), &wanted)
}

fn same(given: &str, expected: &str) -> bool {
    given.as_bytes().ct_eq(expected.as_bytes()).into()
}

/// A page from elsewhere has no business here, even with the token.
fn same_origin(headers: &HeaderMap) -> Result<(), ApiError> {
    let text = |name| headers.get(name).and_then(|value| value.to_str().ok());
    let Some(origin) = text(header::ORIGIN) else {
        return Ok(());
    };
    let host = origin.split_once("://").map(|(_, host)| host);
    if host.is_some() && host == text(header::HOST) {
        return Ok(());
    }
    Err(ApiError {
        status: StatusCode::FORBIDDEN,
        code: "not_allowed",
        message: "pages from other sites may not use this".into(),
    })
}

async fn events(State(web): State<Web>) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let states =
        WatchStream::new(web.ui).map(|state| Ok(Event::default().event("state").data(&*state)));
    Sse::new(states).keep_alive(KeepAlive::default())
}

async fn action(State(web): State<Web>, Body(action): Body<UiAction>) -> StatusCode {
    let _ = web.asks.send(Ask::Ui(action));
    StatusCode::NO_CONTENT
}

async fn direct(State(web): State<Web>, upgrade: WebSocketUpgrade) -> Response {
    // Browsers cannot be stopped from opening a socket here. They get as far as
    // anyone without a code or a pairing: nowhere.
    upgrade
        .max_message_size(65_536)
        .on_upgrade(move |socket| async move {
            let _ = web.asks.send(Ask::Direct(Box::new(socket)));
        })
}

/// A file of the UI. Built into the program, unless CONTRAIL_UI_DIR points to a
/// folder, which saves a build after every change of a stylesheet.
async fn file(path: &str) -> Response {
    let kind = match path.rsplit('.').next() {
        Some("html") => "text/html; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("js") => "text/javascript; charset=utf-8",
        Some("json") => "application/json",
        Some("svg") => "image/svg+xml",
        Some("webp") => "image/webp",
        Some("woff2") => "font/woff2",
        _ => return ApiError::not_found("no such file").into_response(),
    };
    let bytes = match std::env::var_os("CONTRAIL_UI_DIR") {
        Some(folder) if !path.split('/').any(|part| part == "..") => {
            std::fs::read(std::path::Path::new(&folder).join(path)).ok()
        }
        Some(_) => None,
        None => UI.get_file(path).map(|file| file.contents().to_vec()),
    };
    match bytes {
        Some(bytes) => (
            [
                (header::CONTENT_TYPE, kind),
                (header::CACHE_CONTROL, "no-cache"),
            ],
            bytes,
        )
            .into_response(),
        None => ApiError::not_found("no such file").into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    fn web() -> (Web, mpsc::UnboundedReceiver<Ask>) {
        let (asks, inbox) = mpsc::unbounded_channel();
        let (_, ui) = watch::channel(Arc::from("{\"name\":\"TV\"}"));
        let web = Web {
            asks,
            ui,
            api_token: "secret".into(),
            ui_key: "key".into(),
        };
        (web, inbox)
    }

    /// The sky lies in a folder of its own, which a link brings here. A copy of the code without links would build without it.
    #[test]
    fn the_page_and_its_sky_are_inside() {
        for file in [
            "index.html",
            "screens/sky/scene/live.js",
            "screens/sky/stills/list.js",
            "sky/index.js",
            "sky/clouds/clouds.js",
        ] {
            assert!(UI.get_file(file).is_some(), "{file} is missing");
        }
    }

    #[test]
    fn a_key_fits_however_it_was_copied() {
        let key = "4T9MAC-X7KDQ2-HH5YPV-93RWEN";
        for typed in [
            key,
            "4t9mac-x7kdq2-hh5ypv-93rwen",
            "4T9MACX7KDQ2HH5YPV93RWEN",
            "4t9mac x7kdq2 hh5ypv 93rwen",
        ] {
            assert!(fits(typed, key), "{typed}");
        }
        for wrong in ["", "4T9MAC", "4T9MAC-X7KDQ2-HH5YPV-93RWEM", "-"] {
            assert!(!fits(wrong, key), "{wrong}");
        }
        // Somebody's own.
        assert!(fits("--..--..--..--..", "--..--..--..--.."));
        assert!(!fits("", "--..--..--..--.."));
        assert!(!fits("..--..--..--..--", "--..--..--..--.."));
    }

    async fn server() -> (SocketAddr, mpsc::UnboundedReceiver<Ask>) {
        let (web, inbox) = web();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(crate::serve::serve(listener, router(web)));
        (address, inbox)
    }

    async fn call(address: SocketAddr, head: &str, body: &str) -> (u16, String) {
        let mut stream = tokio::net::TcpStream::connect(address).await.unwrap();
        let request = format!(
            "{head}\r\nHost: tv.local\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        );
        stream.write_all(request.as_bytes()).await.unwrap();
        let mut answer = String::new();
        let _ = tokio::time::timeout(
            std::time::Duration::from_millis(800),
            stream.read_to_string(&mut answer),
        )
        .await;
        (
            answer
                .split(' ')
                .nth(1)
                .and_then(|s| s.parse().ok())
                .unwrap_or(0),
            answer,
        )
    }

    fn answer_with(mut inbox: mpsc::UnboundedReceiver<Ask>) -> mpsc::UnboundedReceiver<Call> {
        let (seen, calls) = mpsc::unbounded_channel();
        tokio::spawn(async move {
            while let Some(ask) = inbox.recv().await {
                if let Ask::Api(call, answer) = ask {
                    let _ = answer.send(Ok(json!({ "ok": true })));
                    let _ = seen.send(call);
                }
            }
        });
        calls
    }

    #[tokio::test]
    async fn a_setting_that_nobody_knows_is_refused_with_the_right_ones() {
        let (address, mut inbox) = server().await;
        let put = |path: &str| format!("PUT {path} HTTP/1.1\r\nAuthorization: Bearer secret");
        for (path, body, right) in [
            ("home", r#"{"shwName":false}"#, "`showName`"),
            ("home", r#"{"show_name":false}"#, "`showName`"),
            ("display", r#"{"loud":1}"#, "`volume`"),
            ("policy", r#"{"rotate":true}"#, "`rotateCode`"),
            ("overlay", r#"{"during":true}"#, "`duringCast`"),
            ("place", r#"{"lat":1,"lon":2,"town":"X"}"#, "`name`"),
            ("weather", r#"{"units":"c"}"#, "`unit`"),
            ("airplay", r#"{"pin":"1234"}"#, "`code`"),
        ] {
            let (status, answer) = call(address, &put(&format!("/v1/{path}")), body).await;
            assert_eq!(status, 400, "{path}: {answer}");
            assert!(
                answer.contains("unknown field") && answer.contains(right),
                "{path}: {answer}"
            );
        }
        for (path, body) in [
            ("show", r#"{"url":"https://a.example","seconds":5}"#),
            ("approval", r#"{"id":"1","allow":true,"always":true}"#),
        ] {
            let head = format!("POST /v1/{path} HTTP/1.1\r\nAuthorization: Bearer secret");
            assert_eq!(call(address, &head, body).await.0, 400, "{path}");
        }
        assert!(inbox.try_recv().is_err(), "something was changed");

        let (status, answer) = call(address, &put("/v1/status"), "").await;
        assert_eq!(status, 405);
        assert!(answer.contains("/v1/status does not take PUT"), "{answer}");
    }

    #[tokio::test]
    async fn the_api_needs_the_token_and_no_foreign_page() {
        let (address, inbox) = server().await;
        let _calls = answer_with(inbox);
        assert_eq!(call(address, "GET /v1/status HTTP/1.1", "").await.0, 401);
        assert_eq!(
            call(
                address,
                "GET /v1/status HTTP/1.1\r\nAuthorization: Bearer wrong",
                ""
            )
            .await
            .0,
            401
        );
        assert_eq!(
            call(
                address,
                "GET /v1/status HTTP/1.1\r\nAuthorization: Bearer secret",
                ""
            )
            .await
            .0,
            200
        );
        assert_eq!(call(address, "GET /v1/status HTTP/1.1\r\nAuthorization: Bearer secret\r\nOrigin: https://evil.example", "").await.0, 403);
        assert_eq!(call(address, "GET /v1/status HTTP/1.1\r\nAuthorization: Bearer secret\r\nOrigin: http://tv.local", "").await.0, 200);
        assert_eq!(call(address, "GET /v1/nothing HTTP/1.1", "").await.0, 404);
    }

    #[tokio::test]
    async fn home_can_be_changed_reset_or_left_alone() {
        let (address, inbox) = server().await;
        let mut calls = answer_with(inbox);
        let head = "PUT /v1/home HTTP/1.1\r\nAuthorization: Bearer secret";
        for (body, url) in [
            (
                "{\"url\":\"https://example.org\"}",
                Some(Some("https://example.org".to_owned())),
            ),
            ("{\"url\":null}", Some(None)),
            ("{\"refreshSec\":5}", None),
        ] {
            assert_eq!(call(address, head, body).await.0, 200);
            let Some(Call::Home(change)) = calls.recv().await else {
                panic!("not a home change")
            };
            assert_eq!(change.url, url, "{body}");
        }
        assert_eq!(call(address, head, "{").await.0, 400);
    }

    #[tokio::test]
    async fn the_place_can_be_looked_up_said_and_forgotten() {
        let (address, inbox) = server().await;
        let mut calls = answer_with(inbox);
        let token = "Authorization: Bearer secret";
        let get = format!("GET /v1/places?q=S%C3%A3o%20Paulo HTTP/1.1\r\n{token}");
        assert_eq!(call(address, &get, "").await.0, 200);
        assert_eq!(calls.recv().await, Some(Call::Places("São Paulo".into())));
        let nameless = format!("GET /v1/places HTTP/1.1\r\n{token}");
        assert_eq!(call(address, &nameless, "").await.0, 400);
        assert_eq!(
            call(address, "GET /v1/places?q=Chicago HTTP/1.1", "")
                .await
                .0,
            401
        );

        let put = format!("PUT /v1/place HTTP/1.1\r\n{token}");
        let body = "{\"name\":\"Chicago\",\"lat\":41.85003,\"lon\":-87.65005,\"country\":\"US\"}";
        assert_eq!(call(address, &put, body).await.0, 200);
        let Some(Call::Place(Some(place))) = calls.recv().await else {
            panic!("not a place")
        };
        // Nothing finer than a kilometre gets past the door.
        assert_eq!(
            (
                place.name.as_str(),
                place.lat.to_string(),
                place.lon.to_string()
            ),
            ("Chicago", "41.85".to_owned(), "-87.65".to_owned())
        );
        assert_eq!(place.country.as_deref(), Some("US"));
        assert_eq!(call(address, &put, "{\"lat\":41}").await.0, 400);
        assert_eq!(
            call(address, &put, "{\"lat\":\"41\",\"lon\":2}").await.0,
            400
        );
        assert_eq!(call(address, &put, "{\"lat\":41,\"lon\":200}").await.0, 400);

        let forget = format!("DELETE /v1/place HTTP/1.1\r\n{token}");
        assert_eq!(call(address, &forget, "").await.0, 200);
        assert_eq!(calls.recv().await, Some(Call::Place(None)));
    }

    #[tokio::test]
    async fn the_unit_and_the_clock_are_settings() {
        let (address, inbox) = server().await;
        let mut calls = answer_with(inbox);
        let weather = "PUT /v1/weather HTTP/1.1\r\nAuthorization: Bearer secret";
        assert_eq!(call(address, weather, "{\"unit\":\"f\"}").await.0, 200);
        assert_eq!(
            calls.recv().await,
            Some(Call::Weather(WeatherChange {
                unit: Some(UnitChoice::F),
                ..WeatherChange::default()
            }))
        );
        assert_eq!(call(address, weather, "{\"unit\":\"kelvin\"}").await.0, 400);

        let home = "PUT /v1/home HTTP/1.1\r\nAuthorization: Bearer secret";
        // The command line sends a number, the settings page a word.
        for (body, clock) in [
            ("{\"clock\":24}", Clock::TwentyFour),
            ("{\"clock\":\"12\"}", Clock::Twelve),
            ("{\"clock\":\"auto\"}", Clock::Auto),
        ] {
            assert_eq!(call(address, home, body).await.0, 200);
            let Some(Call::Home(change)) = calls.recv().await else {
                panic!("not a home change")
            };
            assert_eq!(change.clock, Some(clock), "{body}");
        }
        assert_eq!(call(address, home, "{\"clock\":13}").await.0, 400);
    }

    #[tokio::test]
    async fn what_the_home_screen_shows_is_changed_one_thing_at_a_time() {
        let (address, inbox) = server().await;
        let mut calls = answer_with(inbox);
        let home = "PUT /v1/home HTTP/1.1\r\nAuthorization: Bearer secret";
        let nothing = HomeChange::default;
        for (body, change) in [
            (
                "{\"showName\":false}",
                HomeChange {
                    show_name: Some(false),
                    ..nothing()
                },
            ),
            (
                "{\"showClock\":false}",
                HomeChange {
                    show_clock: Some(false),
                    ..nothing()
                },
            ),
            (
                "{\"showDate\":true}",
                HomeChange {
                    show_date: Some(true),
                    ..nothing()
                },
            ),
            (
                "{\"weather\":\"off\"}",
                HomeChange {
                    weather: Some(HomeWeather::Off),
                    ..nothing()
                },
            ),
            (
                "{\"weather\":\"simple\"}",
                HomeChange {
                    weather: Some(HomeWeather::Simple),
                    ..nothing()
                },
            ),
            (
                "{\"weather\":\"detailed\"}",
                HomeChange {
                    weather: Some(HomeWeather::Detailed),
                    ..nothing()
                },
            ),
            (
                "{\"card\":\"tall\"}",
                HomeChange {
                    card: Some(Card::Tall),
                    ..nothing()
                },
            ),
            (
                "{\"card\":\"wide\"}",
                HomeChange {
                    card: Some(Card::Wide),
                    ..nothing()
                },
            ),
            (
                "{\"view\":\"above\"}",
                HomeChange {
                    view: Some(Outlook::Above),
                    ..nothing()
                },
            ),
            // Nothing said is nothing changed.
            ("{\"showName\":null,\"card\":null}", nothing()),
        ] {
            assert_eq!(call(address, home, body).await.0, 200, "{body}");
            assert_eq!(calls.recv().await, Some(Call::Home(change)), "{body}");
        }

        // Another word is answered with the ones there are, and reaches nobody.
        for (body, right) in [
            (
                "{\"weather\":\"loud\"}",
                "expected \"off\", \"simple\" or \"detailed\"",
            ),
            (
                "{\"weather\":false}",
                "expected \"off\", \"simple\" or \"detailed\"",
            ),
            ("{\"card\":\"square\"}", "expected \"tall\" or \"wide\""),
            (
                "{\"view\":\"space\"}",
                "expected \"ground\", \"above\" or \"turns\"",
            ),
            ("{\"showName\":\"on\"}", "expected true or false"),
            ("{\"showDate\":1}", "expected true or false"),
        ] {
            let (status, answer) = call(address, home, body).await;
            let said: Value =
                serde_json::from_str(answer.split("\r\n\r\n").nth(1).unwrap_or_default()).unwrap();
            let message = said["error"]["message"].as_str().unwrap_or_default();
            assert!(status == 400 && message.contains(right), "{body}: {answer}");
        }
        assert!(calls.try_recv().is_err());
    }

    #[tokio::test]
    async fn a_page_is_shown_for_a_while() {
        let (address, inbox) = server().await;
        let mut calls = answer_with(inbox);
        let head = "POST /v1/show HTTP/1.1\r\nAuthorization: Bearer secret";
        assert_eq!(
            call(
                address,
                head,
                "{\"url\":\"https://example.org\",\"durationSec\":300}"
            )
            .await
            .0,
            200
        );
        assert_eq!(
            calls.recv().await,
            Some(Call::Show {
                url: "https://example.org".into(),
                seconds: 300
            })
        );
        assert_eq!(call(address, head, "{\"durationSec\":300}").await.0, 400);
        assert_eq!(
            call(
                address,
                head,
                "{\"url\":\"https://example.org\",\"durationSec\":90000}"
            )
            .await
            .0,
            400
        );
    }

    #[tokio::test]
    async fn the_display_gets_its_page_and_its_state_with_its_key() {
        let (address, mut inbox) = server().await;
        assert_eq!(call(address, "GET /ui/ HTTP/1.1", "").await.0, 200);
        assert_eq!(
            call(address, "GET /ui/design/tokens.css HTTP/1.1", "")
                .await
                .0,
            200
        );
        assert_eq!(call(address, "GET /ui/events HTTP/1.1", "").await.0, 401);
        let (status, stream) = call(address, "GET /ui/events?k=key HTTP/1.1", "").await;
        assert!(
            status == 200
                && stream.contains("event: state")
                && stream.contains("{\"name\":\"TV\"}"),
            "{stream}"
        );
        assert_eq!(
            call(
                address,
                "POST /ui/action?k=key HTTP/1.1",
                "{\"type\":\"shown\",\"what\":\"black\"}"
            )
            .await
            .0,
            204
        );
        assert!(matches!(
            inbox.recv().await,
            Some(Ask::Ui(UiAction::Shown { what: Shown::Black }))
        ));
    }

    /// Every user of this computer can read the key in the browser's command line.
    #[tokio::test]
    async fn the_right_key_from_an_unknown_user_is_not_enough() {
        use tower_service::Service;
        for from in ["[::1]:50000", "127.0.0.1:1"] {
            let (web, _inbox) = web();
            let from: SocketAddr = from.parse().unwrap();
            let mut router = router(web).layer(axum::Extension(ConnectInfo(from)));
            let request = axum::http::Request::post("/ui/action?k=key")
                .body(axum::body::Body::from(
                    "{\"type\":\"shown\",\"what\":\"black\"}",
                ))
                .unwrap();
            let answer = router.call(request).await.unwrap();
            assert_eq!(answer.status(), StatusCode::UNAUTHORIZED, "{from}");
        }
    }
}
