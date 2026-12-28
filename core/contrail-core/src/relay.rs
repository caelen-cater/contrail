//! The relay client: one device's place in one room (PROTOCOL.md section 5).
//!
//! It signs in, stays signed in, and keeps a fresh token for the HTTP API. Both
//! engines have one inside.

use core::fmt;
use std::collections::VecDeque;

use crate::{
    Millis,
    address::RelayAddress,
    api::{self, CodeGrant, HttpRequest, HttpResponse, IceServers},
    cbor::Map,
    envelope::{Envelope, MAX_ENVELOPE, RELAY, VERSION},
    identity::Identity,
    ids::{ChannelId, DeviceId},
    rng::Rng,
};

const OPEN_TIMEOUT: Millis = 15_000;
const SIGN_IN_TIMEOUT: Millis = 10_000;
const PONG_TIMEOUT: Millis = 10_000;
const FIRST_BACKOFF: Millis = 500;
const LAST_BACKOFF: Millis = 30_000;
/// How long a socket has to stay signed in before the back-off starts again.
const SETTLED: Millis = 30_000;
/// How long to stay away after 4001 and 4008.
const SENT_AWAY: Millis = 30_000;
const TOKEN_TIMEOUT: Millis = 10_000;
const CODE_TIMEOUT: Millis = 15_000;
const ICE_TIMEOUT: Millis = 2_000;
/// An attempt that has heard nothing for this long was made before the network came back.
const STALE: Millis = 2_000;

/// Names one socket. An engine never uses a number twice.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct SocketId(pub u32);

/// One WebSocket frame.
#[derive(Clone, PartialEq, Eq)]
pub enum Frame {
    /// `ping` or `pong`.
    Text(String),
    /// An envelope.
    Binary(Vec<u8>),
}

impl Frame {
    pub(crate) fn ping() -> Self {
        Self::Text("ping".to_owned())
    }

    pub(crate) fn pong() -> Self {
        Self::Text("pong".to_owned())
    }
}

impl fmt::Debug for Frame {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Text(text) => write!(f, "Text({text:?})"),
            Self::Binary(bytes) => write!(f, "Binary({} bytes)", bytes.len()),
        }
    }
}

/// Close codes of section 5.2.
pub mod close {
    #![allow(missing_docs)]
    pub const NORMAL: u16 = 1000;
    pub const BAD_REQUEST: u16 = 4000;
    pub const REPLACED: u16 = 4001;
    pub const TIMED_OUT: u16 = 4002;
    pub const SIGN_IN_FAILED: u16 = 4003;
    pub const TOO_MANY: u16 = 4008;
    pub const TOO_LARGE: u16 = 4009;
}

/// Which side of the room a device is on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    /// The room is this device's own.
    Receiver,
    /// The room is the receiver's it wants to talk to.
    Sender,
}

impl Role {
    /// The text on the wire.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Receiver => "receiver",
            Self::Sender => "sender",
        }
    }
}

/// A bearer token for the relay's HTTP API.
#[derive(Clone, PartialEq, Eq)]
pub struct Token {
    /// What goes into the header.
    pub value: String,
    /// When it stops working, on the engine's own clock.
    pub expires_at: Millis,
}

impl fmt::Debug for Token {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Token(until {})", self.expires_at)
    }
}

/// What the client wants from its caller.
#[derive(Debug)]
pub enum RelayOutput {
    /// Open a WebSocket.
    Open {
        /// The name to call it by from now on.
        socket: SocketId,
        /// Where to.
        url: String,
    },
    /// Write a frame.
    Send {
        /// Which socket.
        socket: SocketId,
        /// What.
        frame: Frame,
    },
    /// Close a socket, and say no more about it.
    Close {
        /// Which socket.
        socket: SocketId,
        /// The close code.
        code: u16,
    },
    /// Make an HTTP request, and call [`RelayClient::http_done`].
    Http(HttpRequest),
    /// Something happened.
    Event(RelayEvent),
}

/// What happened at the relay.
#[derive(Debug)]
pub enum RelayEvent {
    /// The device has signed in.
    Online {
        /// For a sender, whether the receiver is there.
        receiver: bool,
        /// For a receiver, the senders that are there.
        peers: Vec<DeviceId>,
    },
    /// The socket is gone, or could not be opened. The client tries again by itself.
    Offline {
        /// The close code, if there was one.
        code: Option<u16>,
    },
    /// The relay refuses this device. Trying again would change nothing.
    Stopped(StopReason),
    /// Someone entered or left the room.
    Peer {
        /// Who.
        id: DeviceId,
        /// Whether they are there now.
        online: bool,
    },
    /// An envelope from another device.
    Envelope(Envelope),
    /// The relay did not deliver an envelope.
    Refused(Refused),
    /// A new token.
    Token(Token),
    /// The answer to [`RelayClient::register_code`].
    Code(Result<CodeGrant, CodeRefused>),
    /// The answer to [`RelayClient::fetch_ice_servers`].
    IceServers(IceServers),
}

/// Why the client gave up.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StopReason {
    /// 4000: one side has a bug.
    BadRequest,
    /// 4003: wrong relay host or wrong key.
    SignInFailed,
    /// The relay speaks no version that this crate does.
    Unsupported,
}

/// A `relay.error`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Refused {
    /// Such as `peer_offline`.
    pub code: String,
    /// For logs.
    pub message: String,
    /// The channel of the envelope it is about.
    pub ch: Option<ChannelId>,
}

/// The relay gave no public half.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CodeRefused {
    /// The HTTP status, or nothing when there was no answer.
    pub status: Option<u16>,
    /// Seconds.
    pub retry_after: Option<u64>,
}

#[derive(Debug)]
enum State {
    Idle,
    /// Not connected, and trying at this time.
    Waiting(Millis),
    Opening {
        socket: SocketId,
        until: Millis,
    },
    /// Open, and waiting for `relay.challenge`.
    Unknown {
        socket: SocketId,
        until: Millis,
    },
    /// `relay.auth` is sent.
    SigningIn {
        socket: SocketId,
        until: Millis,
    },
    Online(Online),
    Stopped,
}

#[derive(Debug)]
struct Online {
    socket: SocketId,
    since: Millis,
    interval: Millis,
    ping_at: Millis,
    /// Set while a `ping` has no `pong`.
    pong_by: Option<Millis>,
}

enum CallKind {
    Code { renew: Option<String> },
    Ice,
}

struct Call {
    id: u64,
    kind: CallKind,
    until: Millis,
    /// Whether it is on its way, or waits for a token.
    sent: bool,
    /// Whether a 401 has been met with a fresh token already.
    repeated: bool,
}

/// The client. See the [module](self).
pub struct RelayClient {
    identity: Identity,
    role: Role,
    room: DeviceId,
    address: RelayAddress,
    app: String,
    rng: Rng,
    state: State,
    next_socket: u32,
    seq: u64,
    backoff: Millis,
    /// The relay's clock (`time` in the challenge) and this one at the same moment.
    clock: (u64, Millis),
    token: Option<Token>,
    /// When to ask for a new token.
    refresh_at: Option<Millis>,
    /// Set while a `relay.token` has no answer.
    token_by: Option<Millis>,
    calls: Vec<Call>,
    next_call: u64,
    out: VecDeque<RelayOutput>,
}

impl RelayClient {
    /// A client that does nothing until [`RelayClient::connect`]. The sockets it
    /// opens have even numbers.
    pub fn new(
        identity: Identity,
        role: Role,
        room: DeviceId,
        address: RelayAddress,
        app: String,
        rng: Rng,
    ) -> Self {
        Self {
            identity,
            role,
            room,
            address,
            app,
            rng,
            state: State::Idle,
            next_socket: 2,
            seq: 0,
            backoff: FIRST_BACKOFF,
            clock: (0, 0),
            token: None,
            refresh_at: None,
            token_by: None,
            calls: Vec::new(),
            next_call: 1,
            out: VecDeque::new(),
        }
    }

    /// Continues the socket numbers of a client that this one replaces.
    pub(crate) fn after(mut self, other: Option<&Self>) -> Self {
        if let Some(other) = other {
            self.next_socket = other.next_socket;
            self.next_call = other.next_call;
        }
        self
    }

    /// The relay.
    pub fn address(&self) -> &RelayAddress {
        &self.address
    }

    /// The socket, once the device has signed in on it.
    pub fn online(&self) -> Option<SocketId> {
        if let State::Online(online) = &self.state {
            Some(online.socket)
        } else {
            None
        }
    }

    /// The socket in use, signed in or not.
    pub fn socket(&self) -> Option<SocketId> {
        match &self.state {
            State::Opening { socket, .. }
            | State::Unknown { socket, .. }
            | State::SigningIn { socket, .. }
            | State::Online(Online { socket, .. }) => Some(*socket),
            State::Idle | State::Waiting(_) | State::Stopped => None,
        }
    }

    /// Whether nobody has asked the client to connect.
    pub fn is_idle(&self) -> bool {
        matches!(self.state, State::Idle)
    }

    /// Whether the client has given up, because the relay refuses this device.
    pub fn is_stopped(&self) -> bool {
        matches!(self.state, State::Stopped)
    }

    /// Connects at a time, or now if the client was waiting for a later one.
    pub fn connect(&mut self, now: Millis, at: Millis) {
        match self.state {
            State::Idle | State::Stopped => self.state = State::Waiting(at),
            State::Waiting(planned) => self.state = State::Waiting(at.min(planned)),
            _ => {}
        }
        self.tick(now);
    }

    /// The network is back, or the device has woken up. Connects now, whatever the
    /// back-off says, and in place of an attempt that leads nowhere. A client that is
    /// connected wants a sign of life within `patience`.
    pub fn hurry(&mut self, now: Millis, patience: Millis) {
        let heard_at = match self.state {
            State::Online(_) => return self.check(now, patience),
            State::Stopped => return,
            State::Idle | State::Waiting(_) => 0,
            State::Opening { until, .. } => until.saturating_sub(OPEN_TIMEOUT),
            State::Unknown { until, .. } | State::SigningIn { until, .. } => {
                until.saturating_sub(SIGN_IN_TIMEOUT)
            }
        };
        if now >= heard_at + STALE {
            self.abandon(now);
        }
        self.backoff = FIRST_BACKOFF;
        self.connect(now, now);
    }

    /// Wants a sign of life now, and gives the socket up if there is none in time.
    /// For a device that has just woken up, whose socket may have died in its sleep.
    pub fn check(&mut self, now: Millis, patience: Millis) {
        if let State::Online(online) = &mut self.state {
            let by = now + patience;
            online.pong_by = Some(online.pong_by.map_or(by, |planned| planned.min(by)));
            online.ping_at = now;
        }
        self.tick(now);
    }

    /// Closes the socket and stays away until [`RelayClient::connect`].
    pub fn disconnect(&mut self) {
        if let Some(socket) = self.socket() {
            self.out.push_back(RelayOutput::Close {
                socket,
                code: close::NORMAL,
            });
        }
        self.state = State::Idle;
        self.token_by = None;
    }

    /// The socket is open.
    pub fn opened(&mut self, now: Millis, socket: SocketId) {
        if let State::Opening { socket: ours, .. } = self.state
            && ours == socket
        {
            self.state = State::Unknown {
                socket,
                until: now + SIGN_IN_TIMEOUT,
            };
        }
    }

    /// The socket has closed, or did not open. `code` is the close code, if there was
    /// one.
    pub fn closed(&mut self, now: Millis, socket: SocketId, code: Option<u16>) {
        if self.socket() == Some(socket) {
            self.lost(now, code);
        }
    }

    fn lost(&mut self, now: Millis, code: Option<u16>) {
        if matches!(&self.state, State::Online(online) if now >= online.since + SETTLED) {
            self.backoff = FIRST_BACKOFF;
        }
        self.token_by = None;
        match code {
            Some(close::BAD_REQUEST) => return self.stop(StopReason::BadRequest),
            Some(close::SIGN_IN_FAILED) => return self.stop(StopReason::SignInFailed),
            _ => {}
        }
        let base = match code {
            Some(close::REPLACED | close::TOO_MANY) => 2 * SENT_AWAY.max(self.backoff),
            _ => self.backoff,
        };
        let jitter = Millis::from(self.rng.below((base / 2) as u32 + 1));
        self.state = State::Waiting(now + base - jitter);
        self.backoff = (self.backoff * 2).min(LAST_BACKOFF);
        self.event(RelayEvent::Offline { code });
    }

    fn stop(&mut self, reason: StopReason) {
        self.state = State::Stopped;
        self.event(RelayEvent::Stopped(reason));
    }

    /// Gives up on the socket itself.
    fn abandon(&mut self, now: Millis) {
        if let Some(socket) = self.socket() {
            self.out.push_back(RelayOutput::Close {
                socket,
                code: close::NORMAL,
            });
            self.lost(now, None);
        }
    }

    /// The socket delivered a frame.
    pub fn frame(&mut self, now: Millis, socket: SocketId, frame: Frame) {
        if self.socket() != Some(socket) {
            return;
        }
        match frame {
            Frame::Text(text) => {
                if let State::Online(online) = &mut self.state
                    && text == "pong"
                {
                    online.pong_by = None;
                }
            }
            Frame::Binary(bytes) => {
                if let Ok(envelope) = Envelope::decode(&bytes) {
                    self.envelope(now, envelope);
                }
            }
        }
    }

    fn envelope(&mut self, now: Millis, envelope: Envelope) {
        let from_relay = envelope.from == RELAY;
        let of_relay = envelope.kind.starts_with("relay.");
        if from_relay != of_relay {
            return;
        }
        if !from_relay {
            if self.online().is_some() && envelope.to == self.identity.id().as_str() {
                self.event(RelayEvent::Envelope(envelope));
            }
            return;
        }
        if envelope.v != VERSION {
            return;
        }
        let Ok(body) = Map::decode(&envelope.body) else {
            return;
        };
        if envelope.kind == "relay.challenge" {
            self.challenge(now, &body);
        } else if envelope.to == self.identity.id().as_str() {
            self.relay_message(now, &envelope.kind, &body);
        }
    }

    fn challenge(&mut self, now: Millis, body: &Map) {
        let State::Unknown { socket, .. } = self.state else {
            return;
        };
        let (Ok(nonce), Ok(time)) = (body.array::<32>("nonce"), body.uint("time")) else {
            return;
        };
        if !body
            .uints("proto")
            .is_ok_and(|proto| proto.is_empty() || proto.contains(&VERSION))
        {
            self.out.push_back(RelayOutput::Close {
                socket,
                code: close::NORMAL,
            });
            return self.stop(StopReason::Unsupported);
        }
        self.clock = (time, now);
        // The address that was dialled, never the `host` in the challenge: a relay in
        // the middle could have copied that from another one.
        let host = self.address.host_value();
        let role = self.role.as_str();
        let auth = Map::new()
            .with("key", &self.identity.public().idk)
            .with("role", role)
            .with("host", &host)
            .with(
                "sig",
                &self
                    .identity
                    .sign_relay_auth(&host, &self.room, role, &nonce),
            )
            .with("app", &self.app);
        self.state = State::SigningIn {
            socket,
            until: now + SIGN_IN_TIMEOUT,
        };
        self.tell_relay(socket, "relay.auth", &auth);
    }

    fn relay_message(&mut self, now: Millis, kind: &str, body: &Map) {
        match (kind, &self.state) {
            ("relay.ready", State::SigningIn { socket, .. }) => {
                let socket = *socket;
                let (Ok(receiver), Ok(token), Ok(expires), Ok(ping)) = (
                    body.bool("online"),
                    body.text("token"),
                    body.uint("expires"),
                    body.uint("ping"),
                ) else {
                    return;
                };
                // A little early, so that a slow network does not make it late. Not
                // more often than every 15 seconds, unless the relay wants that.
                let interval =
                    (ping.saturating_mul(900)).max(ping.saturating_mul(1000).min(15_000));
                let interval = interval.clamp(500, 3_600_000);
                self.state = State::Online(Online {
                    socket,
                    since: now,
                    interval,
                    ping_at: now + interval,
                    pong_by: None,
                });
                let peers = body.texts("peers").unwrap_or_default();
                let peers = peers
                    .iter()
                    .filter_map(|id| DeviceId::parse(id).ok())
                    .collect();
                self.event(RelayEvent::Online { receiver, peers });
                self.new_token(now, token, expires);
            }
            ("relay.token", State::Online(_)) => {
                if let (Ok(token), Ok(expires)) = (body.text("token"), body.uint("expires")) {
                    self.new_token(now, token, expires);
                }
            }
            ("relay.peer", State::Online(_)) => {
                let id = body.text("id").ok().and_then(|id| DeviceId::parse(id).ok());
                if let (Some(id), Ok(online)) = (id, body.bool("online")) {
                    self.event(RelayEvent::Peer { id, online });
                }
            }
            ("relay.error", State::Online(_)) => {
                let Ok(code) = body.text("code") else { return };
                let about = body.opt_map("re").unwrap_or_default();
                self.event(RelayEvent::Refused(Refused {
                    code: code.to_owned(),
                    message: body.text("message").unwrap_or_default().to_owned(),
                    ch: about.and_then(|re| re.array("ch").ok()).map(ChannelId),
                }));
            }
            _ => {}
        }
    }

    fn new_token(&mut self, now: Millis, value: &str, expires: u64) {
        // Section 5.4: how long it lasts follows from the relay's clock, never from
        // this device's own date.
        let (relay_time, at) = self.clock;
        let expires_at = at.saturating_add(expires.saturating_sub(relay_time));
        let left = expires_at.saturating_sub(now);
        let token = Token {
            value: value.to_owned(),
            expires_at,
        };
        self.refresh_at = Some(now.saturating_add((left - left / 4).max(1_000)));
        self.token_by = None;
        self.token = Some(token.clone());
        self.event(RelayEvent::Token(token));
        for mut call in std::mem::take(&mut self.calls) {
            if !call.sent {
                self.send_call(&mut call);
            }
            self.calls.push(call);
        }
    }

    /// Asks for a fresh token, for example after a 401.
    pub fn refresh_token(&mut self, now: Millis) {
        if let State::Online(Online { socket, .. }) = self.state
            && self.token_by.is_none()
        {
            self.token_by = Some(now + TOKEN_TIMEOUT);
            self.tell_relay(socket, "relay.token", &Map::new());
        }
    }

    fn tell_relay(&mut self, socket: SocketId, kind: &str, body: &Map) {
        self.seq += 1;
        let envelope = Envelope {
            v: VERSION,
            from: self.identity.id().as_str().to_owned(),
            to: RELAY.to_owned(),
            kind: kind.to_owned(),
            seq: self.seq,
            ch: None,
            body: body.encode(),
        };
        if let Ok(bytes) = envelope.encode() {
            self.out.push_back(RelayOutput::Send {
                socket,
                frame: Frame::Binary(bytes),
            });
        }
    }

    /// Sends an envelope to another device. `false` when that is not possible now.
    pub fn send(&mut self, envelope: &Envelope) -> bool {
        let (Some(socket), Ok(bytes)) = (self.online(), envelope.encode()) else {
            return false;
        };
        debug_assert!(bytes.len() <= MAX_ENVELOPE);
        self.out.push_back(RelayOutput::Send {
            socket,
            frame: Frame::Binary(bytes),
        });
        true
    }

    // ------------------------------------------------------------ the HTTP API

    /// Asks for a public half: a new one, or with `renew` the one this device has.
    pub fn register_code(&mut self, now: Millis, renew: Option<String>) {
        self.call(now, CallKind::Code { renew }, CODE_TIMEOUT);
    }

    /// Asks for ICE servers. The answer comes within two seconds, and is empty when
    /// the relay gave none.
    pub fn fetch_ice_servers(&mut self, now: Millis) {
        self.call(now, CallKind::Ice, ICE_TIMEOUT);
    }

    fn call(&mut self, now: Millis, kind: CallKind, timeout: Millis) {
        let mut call = Call {
            id: self.next_call,
            kind,
            until: now + timeout,
            sent: false,
            repeated: false,
        };
        self.next_call += 1;
        if self
            .token
            .as_ref()
            .is_some_and(|token| token.expires_at > now)
        {
            self.send_call(&mut call);
        } else if self.online().is_some() {
            self.refresh_token(now);
        } else {
            return self.finish_call(call.kind, None);
        }
        self.calls.push(call);
    }

    fn send_call(&mut self, call: &mut Call) {
        let (path, body) = match &call.kind {
            CallKind::Code { renew } => ("/v1/pair/code", api::code_body(renew.as_deref())),
            CallKind::Ice => ("/v1/turn", "{}".to_owned()),
        };
        call.sent = true;
        self.out.push_back(RelayOutput::Http(HttpRequest {
            id: call.id,
            method: "POST".to_owned(),
            url: format!("{}{path}", self.address.origin()),
            bearer: self.token.as_ref().map(|token| token.value.clone()),
            body: Some(body),
        }));
    }

    /// An HTTP request has its answer, or failed without one.
    pub fn http_done(&mut self, now: Millis, id: u64, response: Option<HttpResponse>) {
        let Some(at) = self
            .calls
            .iter()
            .position(|call| call.id == id && call.sent)
        else {
            return;
        };
        let mut call = self.calls.remove(at);
        let unauthorised = response
            .as_ref()
            .is_some_and(|response| response.status == 401);
        if unauthorised && !call.repeated && self.online().is_some() {
            call.repeated = true;
            call.sent = false;
            self.token = None;
            self.calls.push(call);
            self.refresh_token(now);
        } else {
            self.finish_call(call.kind, response);
        }
    }

    fn finish_call(&mut self, kind: CallKind, response: Option<HttpResponse>) {
        let good = response.as_ref().filter(|response| response.status == 200);
        let event = match kind {
            CallKind::Code { .. } => {
                RelayEvent::Code(good.and_then(api::read_code_grant).ok_or(CodeRefused {
                    status: response.as_ref().map(|response| response.status),
                    retry_after: response.as_ref().and_then(|response| response.retry_after),
                }))
            }
            CallKind::Ice => {
                RelayEvent::IceServers(good.and_then(api::read_ice_servers).unwrap_or_default())
            }
        };
        self.event(event);
    }

    // ------------------------------------------------------------ time

    /// Does what is due.
    pub fn tick(&mut self, now: Millis) {
        match &mut self.state {
            State::Waiting(at) if *at <= now => {
                let socket = SocketId(self.next_socket);
                self.next_socket += 2;
                self.state = State::Opening {
                    socket,
                    until: now + OPEN_TIMEOUT,
                };
                let url = self.address.socket_url(&self.room);
                self.out.push_back(RelayOutput::Open { socket, url });
            }
            State::Opening { until, .. }
            | State::Unknown { until, .. }
            | State::SigningIn { until, .. }
                if *until <= now =>
            {
                self.abandon(now);
            }
            State::Online(online) => {
                if online.pong_by.is_some_and(|by| by <= now) {
                    self.abandon(now);
                } else if online.ping_at <= now {
                    online.ping_at = now + online.interval;
                    online.pong_by.get_or_insert(now + PONG_TIMEOUT);
                    let socket = online.socket;
                    self.out.push_back(RelayOutput::Send {
                        socket,
                        frame: Frame::ping(),
                    });
                }
            }
            _ => {}
        }
        if self.online().is_some() {
            if self.token_by.is_some_and(|by| by <= now) {
                self.token_by = None;
                self.refresh_at = Some(now + TOKEN_TIMEOUT);
            } else if self.refresh_at.is_some_and(|at| at <= now) && self.token_by.is_none() {
                self.refresh_token(now);
            }
        }
        while let Some(at) = self.calls.iter().position(|call| call.until <= now) {
            let call = self.calls.remove(at);
            self.finish_call(call.kind, None);
        }
    }

    /// When [`RelayClient::tick`] is due.
    pub fn deadline(&self) -> Option<Millis> {
        let state = match &self.state {
            State::Waiting(at) => Some(*at),
            State::Opening { until, .. }
            | State::Unknown { until, .. }
            | State::SigningIn { until, .. } => Some(*until),
            State::Online(online) => [
                Some(online.ping_at),
                online.pong_by,
                self.token_by.or(self.refresh_at),
            ]
            .into_iter()
            .flatten()
            .min(),
            State::Idle | State::Stopped => None,
        };
        state
            .into_iter()
            .chain(self.calls.iter().map(|call| call.until))
            .min()
    }

    fn event(&mut self, event: RelayEvent) {
        self.out.push_back(RelayOutput::Event(event));
    }

    /// The next thing to do. Drain it after every call.
    pub fn poll(&mut self) -> Option<RelayOutput> {
        self.out.pop_front()
    }

    /// [`RelayClient::poll`] that stops before an event.
    pub(crate) fn poll_io(&mut self) -> Option<RelayOutput> {
        if matches!(self.out.front(), Some(RelayOutput::Event(_))) {
            return None;
        }
        self.out.pop_front()
    }
}

impl fmt::Debug for RelayClient {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "RelayClient({}, {:?})", self.address, self.state)
    }
}
