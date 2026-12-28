//! The sender engine for JavaScript.
//!
//! One [`Link`] talks to one receiver. It has no sockets, no clock and no timers:
//! the JavaScript around it does what `poll()` says and reports back. Messages go
//! in and out as plain objects in the shape of PROTOCOL.md, section 10, so a new
//! field in the protocol needs no change here.
#![forbid(unsafe_code)]

mod convert;

use contrail_core::Millis;
use contrail_core::address::RelayAddress;
use contrail_core::api::{self, HttpResponse, IceServers, ResolveError};
use contrail_core::identity::Identity;
use contrail_core::ids::DeviceId;
use contrail_core::message::{Body, Caps, DeviceKind, Mode, Profile, VideoCap};
use contrail_core::pairing::{Pairing, PairingLink, TypedCode};
use contrail_core::sender::{
    CommandError, Failure, Frame, Path, Phase, SenderEvent, SenderLink, SenderOutput, SocketId,
    Target,
};
use js_sys::{Array, Uint8Array};
use wasm_bindgen::prelude::*;

use convert::{Object, from_js, to_js};

fn fail(error: impl ToString) -> JsError {
    JsError::new(&error.to_string())
}

/// Makes the keys of a new device. Store the bytes, and show them to nobody.
#[wasm_bindgen(js_name = newIdentity)]
pub fn new_identity() -> Vec<u8> {
    Identity::generate().to_bytes().to_vec()
}

/// The device ID that belongs to stored keys.
#[wasm_bindgen(js_name = deviceId)]
pub fn device_id(identity: &[u8]) -> Result<String, JsError> {
    Ok(Identity::from_bytes(identity)
        .map_err(fail)?
        .id()
        .as_str()
        .to_owned())
}

/// Reads a scanned link: `{ receiver, relay, direct }`. `relay` is `null` when the
/// display has none. Throws when it is not a pairing link.
#[wasm_bindgen(js_name = readLink)]
pub fn read_link(link: &str) -> Result<JsValue, JsError> {
    let link = PairingLink::parse(link).map_err(fail)?;
    let direct: Array = link.direct.iter().map(JsValue::from).collect();
    Ok(Object::new()
        .set("receiver", link.receiver.as_str())
        .set(
            "relay",
            link.relay
                .map_or(JsValue::NULL, |relay| relay.to_string().into()),
        )
        .set("direct", direct)
        .into())
}

/// The same link in the form that opens an installed app.
#[wasm_bindgen(js_name = appLink)]
pub fn app_link(link: &str) -> Result<String, JsError> {
    Ok(PairingLink::parse(link).map_err(fail)?.to_app_url())
}

/// The address that says which display has a typed code. It holds only the half of
/// the code that the relay may know.
#[wasm_bindgen(js_name = codeLookup)]
pub fn code_lookup(code: &str, relay: &str) -> Result<String, JsError> {
    let code = TypedCode::parse(code).map_err(fail)?;
    let relay = RelayAddress::parse(relay).map_err(fail)?;
    Ok(api::resolve_code(&relay, code.public_half()).url)
}

/// Reads the answer: `{ receiver }`, or `{ error }` with `no-such-code`,
/// `rate-limited` (and maybe `retryAfter`) or `relay`.
#[wasm_bindgen(js_name = codeLookupResult)]
pub fn code_lookup_result(status: u16, retry_after: Option<u32>, body: Vec<u8>) -> JsValue {
    let response = HttpResponse {
        status,
        retry_after: retry_after.map(u64::from),
        body,
    };
    let result = Object::new();
    match api::resolved_code(&response) {
        Ok(receiver) => result.set("receiver", receiver.as_str()),
        Err(ResolveError::NoSuchCode) => result.set("error", "no-such-code"),
        Err(ResolveError::RateLimited { retry_after }) => result
            .set("error", "rate-limited")
            .set_some("retryAfter", retry_after.map(|s| s as f64)),
        Err(ResolveError::Failed) => result.set("error", "relay"),
    }
    .into()
}

/// The host of a relay address, as people would type it.
#[wasm_bindgen(js_name = relayHost)]
pub fn relay_host(relay: &str) -> Result<String, JsError> {
    Ok(RelayAddress::parse(relay).map_err(fail)?.host_value())
}

/// One sender talking to one display.
#[wasm_bindgen]
pub struct Link(SenderLink);

#[wasm_bindgen]
impl Link {
    /// `target` is `{ link }`, `{ code, receiver, relay }` or `{ pairing }`, the last
    /// with the bytes of a `save` output. `now` is from the clock that every later
    /// call uses, such as `performance.now()`.
    #[wasm_bindgen(constructor)]
    pub fn new(
        identity: &[u8],
        name: &str,
        app: &str,
        target: &JsValue,
        now: f64,
    ) -> Result<Link, JsError> {
        let identity = Identity::from_bytes(identity).map_err(fail)?;
        let text = |key: &str| convert::get(target, key).as_string();
        let target = if let Some(link) = text("link") {
            Target::Link(PairingLink::parse(&link).map_err(fail)?)
        } else if let Some(code) = text("code") {
            Target::Code {
                receiver: DeviceId::parse(&text("receiver").unwrap_or_default()).map_err(fail)?,
                code: TypedCode::parse(&code).map_err(fail)?,
                relay: Some(RelayAddress::parse(&text("relay").unwrap_or_default()).map_err(fail)?),
                direct: Vec::new(),
            }
        } else {
            let bytes = Uint8Array::new(&convert::get(target, "pairing")).to_vec();
            Target::Paired {
                pairing: Pairing::from_bytes(&bytes).map_err(fail)?,
                direct: Vec::new(),
            }
        };
        let mut link = SenderLink::new(identity, profile(name, app), target, millis(now));
        link.hold();
        Ok(Self(link))
    }

    /// A socket is open.
    pub fn opened(&mut self, now: f64, socket: u32) {
        self.0.opened(millis(now), SocketId(socket));
    }

    /// A socket has delivered a binary frame.
    pub fn binary(&mut self, now: f64, socket: u32, bytes: Vec<u8>) {
        self.0
            .frame(millis(now), SocketId(socket), Frame::Binary(bytes));
    }

    /// A socket has delivered a text frame.
    pub fn text(&mut self, now: f64, socket: u32, text: String) {
        self.0
            .frame(millis(now), SocketId(socket), Frame::Text(text));
    }

    /// A socket has closed, or could not be opened.
    pub fn closed(&mut self, now: f64, socket: u32, code: Option<u16>) {
        self.0.closed(millis(now), SocketId(socket), code);
    }

    /// An HTTP request has its answer. `status` is absent when it failed without one.
    #[wasm_bindgen(js_name = httpDone)]
    pub fn http_done(
        &mut self,
        now: f64,
        id: f64,
        status: Option<u16>,
        retry_after: Option<u32>,
        body: Option<Vec<u8>>,
    ) {
        let response = status.map(|status| HttpResponse {
            status,
            retry_after: retry_after.map(u64::from),
            body: body.unwrap_or_default(),
        });
        self.0.http_done(millis(now), id as u64, response);
    }

    /// Sends a request to the display. The outcome comes as an `answer` event with
    /// the number this returns.
    pub fn send(&mut self, now: f64, kind: &str, body: &JsValue) -> Result<f64, JsError> {
        let map = from_js(body).map_err(fail)?;
        let body = Body::from_parts(kind, &map).map_err(fail)?;
        Ok(self.0.send(millis(now), body) as f64)
    }

    /// Asks for ICE servers. An `ice-servers` event comes within two seconds.
    #[wasm_bindgen(js_name = fetchIceServers)]
    pub fn fetch_ice_servers(&mut self, now: f64) {
        self.0.fetch_ice_servers(millis(now));
    }

    /// The name of this sender, from now on. Until `proceed` it is the one that the display
    /// asks about, and a display that knows this sender already hears of it at once.
    pub fn rename(&mut self, now: f64, name: &str) {
        self.0.rename(millis(now), name);
    }

    /// Lets the display ask whether this sender may cast. Until then a link that was
    /// made with a scanned link or a code connects and goes no further.
    pub fn proceed(&mut self, now: f64) {
        self.0.proceed(millis(now));
    }

    /// The network is back or the page is visible again: try now.
    pub fn hurry(&mut self, now: f64) {
        self.0.hurry(millis(now));
    }

    /// Deletes the pairing on both sides, and ends the link.
    pub fn forget(&mut self, now: f64) {
        self.0.forget(millis(now));
    }

    /// Ends the link.
    pub fn close(&mut self, now: f64) {
        self.0.close(millis(now));
    }

    /// Does what is due. Call it when the deadline has come.
    pub fn tick(&mut self, now: f64) {
        self.0.tick(millis(now));
    }

    /// When `tick` is due, on the clock of `now`.
    pub fn deadline(&self) -> Option<f64> {
        self.0.deadline().map(|at| at as f64)
    }

    /// The next thing to do, or `undefined`. Drain it after every call.
    pub fn poll(&mut self) -> JsValue {
        self.0.poll().map_or(JsValue::UNDEFINED, output)
    }
}

fn millis(now: f64) -> Millis {
    now.max(0.0) as Millis
}

fn profile(name: &str, app: &str) -> Profile {
    let video = |codec: &str| VideoCap {
        codec: codec.to_owned(),
        width: 3840,
        height: 2160,
        fps: 60,
    };
    Profile {
        name: name.to_owned(),
        kind: DeviceKind::Browser,
        app: app.to_owned(),
        caps: Caps {
            modes: vec![Mode::Url, Mode::Mirror, Mode::File],
            video: ["h264", "vp8", "vp9", "av1"].map(video).to_vec(),
            audio: vec!["opus".to_owned()],
            mime: Vec::new(),
            screen: None,
            volume: false,
            features: Vec::new(),
        },
    }
}

fn output(output: SenderOutput) -> JsValue {
    let object = |kind: &str| Object::new().set("do", kind);
    match output {
        SenderOutput::Open { socket, url } => {
            object("open").set("socket", socket.0).set("url", url)
        }
        SenderOutput::Send { socket, frame } => {
            let data = match frame {
                Frame::Binary(bytes) => Uint8Array::from(&bytes[..]).into(),
                Frame::Text(text) => JsValue::from(text),
            };
            object("send").set("socket", socket.0).set("data", data)
        }
        SenderOutput::Close { socket, code } => {
            object("close").set("socket", socket.0).set("code", code)
        }
        SenderOutput::Http(request) => object("http")
            .set("id", request.id as f64)
            .set("method", request.method)
            .set("url", request.url)
            .set_some("bearer", request.bearer)
            .set_some("body", request.body),
        SenderOutput::Save(pairing) => object("save")
            .set("pairing", Uint8Array::from(&pairing.to_bytes()[..]))
            .set("receiver", pairing.receiver.as_str())
            .set("name", &pairing.name)
            .set("guest", pairing.guest),
        SenderOutput::Forget(receiver) => object("forget").set("receiver", receiver.as_str()),
        SenderOutput::Event(event) => self::event(event),
    }
    .into()
}

fn event(event: SenderEvent) -> Object {
    let object = |kind: &str| Object::new().set("do", "event").set("event", kind);
    let message = |kind: &str, body: Body| object(kind).set("body", to_js(&body.to_map()));
    match event {
        SenderEvent::Phase(phase) => object("phase").set(
            "phase",
            match phase {
                Phase::Connecting => "connecting",
                Phase::Reached => "reached",
                Phase::WaitingForApproval => "waiting",
                Phase::Ready => "ready",
                Phase::Reconnecting => "reconnecting",
                Phase::Ended => "ended",
            },
        ),
        SenderEvent::Presence { online } => object("presence").set("online", online),
        SenderEvent::Path(path) => object("path").set(
            "path",
            if path == Path::Direct {
                "direct"
            } else {
                "relay"
            },
        ),
        SenderEvent::Hello(hello) => message("hello", Body::Hello(hello)),
        SenderEvent::Approval(state) => message("approval", Body::PairState(state)),
        SenderEvent::Caps(caps) => message("caps", Body::Caps(caps)),
        SenderEvent::Status(status) => message("status", Body::Status(status)),
        SenderEvent::SessionClosed { sid, reason } => {
            message("session-closed", Body::SessionClose { sid, reason })
        }
        SenderEvent::SwitchedOff => object("switched-off"),
        SenderEvent::RtcIce(candidate) => message("rtc-ice", Body::RtcIce(candidate)),
        SenderEvent::Answer { id, result } => {
            let answer = object("answer").set("id", id as f64);
            match result {
                Ok(body) => answer
                    .set("type", body.kind())
                    .set("body", to_js(&body.to_map())),
                Err(CommandError::Refused(refusal)) => answer
                    .set("error", "refused")
                    .set("body", to_js(&Body::Error(refusal).to_map())),
                Err(CommandError::NoAnswer) => answer.set("error", "no-answer"),
                Err(CommandError::TooLong) => answer.set("error", "too-long"),
                Err(CommandError::Ended) => answer.set("error", "ended"),
            }
        }
        SenderEvent::Token(token) => object("token")
            .set("token", token.value)
            .set("expiresAt", token.expires_at as f64),
        SenderEvent::IceServers(servers) => ice_servers(object("ice-servers"), &servers),
        SenderEvent::Ended(failure) => ended(object("ended"), &failure),
    }
}

fn ice_servers(object: Object, servers: &IceServers) -> Object {
    let list: Array = servers
        .servers
        .iter()
        .map(|server| {
            let urls: Array = server.urls.iter().map(JsValue::from).collect();
            Object::new()
                .set("urls", urls)
                .set_some("username", server.username.clone())
                .set_some("credential", server.credential.clone())
                .into()
        })
        .collect::<Vec<JsValue>>()
        .into_iter()
        .collect();
    object.set("servers", list).set("ttl", servers.ttl as f64)
}

fn ended(object: Object, failure: &Failure) -> Object {
    let reason = match failure {
        Failure::BadCode => "bad-code",
        Failure::RateLimited { .. } => "rate-limited",
        Failure::Unpaired => "unpaired",
        Failure::Denied(_) => "denied",
        Failure::Offline => "offline",
        Failure::Relay => "relay",
        Failure::Timeout => "timeout",
        Failure::Busy => "busy",
        Failure::Unsupported => "unsupported",
        Failure::Identity => "identity",
        Failure::Closed(_) => "closed",
    };
    let object = object.set("reason", reason);
    match failure {
        Failure::RateLimited { retry_after } => {
            object.set_some("retryAfter", retry_after.map(|s| s as f64))
        }
        Failure::Denied(why) => object.set("why", why.as_str()),
        Failure::Closed(why) => object.set("why", why.as_str()),
        _ => object,
    }
}

/// Reads one CBOR map, such as a request on the file channel.
#[wasm_bindgen]
pub fn decode(bytes: &[u8]) -> Result<JsValue, JsError> {
    Ok(to_js(
        &contrail_core::cbor::Map::decode(bytes).map_err(fail)?,
    ))
}
