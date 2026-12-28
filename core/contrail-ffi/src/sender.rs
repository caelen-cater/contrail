//! One sender talking to one receiver.

use std::sync::Arc;

use contrail_core::{
    address,
    identity::Identity,
    ids::{DeviceId, SessionId},
    message::{self as core, Body},
    pairing::{Pairing, PairingLink, TypedCode},
    sender::{
        self, Frame, SenderEvent as CoreEvent, SenderLink as Link, SenderOutput as CoreOutput,
        SocketId,
    },
};

use crate::{
    engine::Shared,
    error::ContrailError,
    message::{
        ApprovalState, ByeReason, Capabilities, CastMode, CastStatus, CloseReason, DenyReason,
        DeviceInfo, DeviceProfile, ErrorCode, MediaSource, RtcCandidate, RtcDescription, percent,
    },
    number::{code, signed, unsigned},
    pairing::StoredPairing,
    wire::{HttpRequest, HttpResponse, IceServer, ice_servers},
};

/// Which receiver to connect to.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum LinkTarget {
    /// One whose QR code was scanned, for the first time.
    Link {
        /// What the QR code holds.
        link: String,
    },
    /// One whose code was typed, after `code_lookup` or the local network has said
    /// which one it is. A code is good for one try: when it fails, ask the person to
    /// type it again.
    Code {
        /// What the person typed.
        code: String,
        /// The device ID of the receiver.
        receiver: String,
        /// The relay that was asked, or the one that the receiver advertises.
        relay: Option<String>,
        /// Where it listens on the local network, as `<address>:<port>`.
        #[uniffi(default)]
        addresses: Vec<String>,
    },
    /// One that this device is paired with, or a guest of.
    Paired {
        /// The `data` of the stored pairing.
        pairing: Vec<u8>,
        /// Where it listens on the local network, as `<address>:<port>`.
        #[uniffi(default)]
        addresses: Vec<String>,
    },
}

impl TryFrom<LinkTarget> for sender::Target {
    type Error = ContrailError;

    fn try_from(target: LinkTarget) -> Result<Self, ContrailError> {
        Ok(match target {
            LinkTarget::Link { link } => Self::Link(PairingLink::parse(&link)?),
            LinkTarget::Code {
                code,
                receiver,
                relay,
                addresses,
            } => Self::Code {
                receiver: DeviceId::parse(&receiver)?,
                code: TypedCode::parse(&code)?,
                relay: relay
                    .map(|relay| address::RelayAddress::parse(&relay))
                    .transpose()?,
                direct: addresses,
            },
            LinkTarget::Paired { pairing, addresses } => Self::Paired {
                pairing: Pairing::from_bytes(&pairing)?,
                direct: addresses,
            },
        })
    }
}

/// What the app has to do for a `SenderLink`.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum SenderOutput {
    /// Open a WebSocket. Then call `opened`, or `closed` when it fails.
    Open {
        /// The name of the socket in every later call.
        socket: i64,
        /// Where to: a `ws` or `wss` URL.
        url: String,
    },
    /// Write a binary message.
    SendBinary {
        /// Which socket.
        socket: i64,
        /// The message.
        data: Vec<u8>,
    },
    /// Write a text message.
    SendText {
        /// Which socket.
        socket: i64,
        /// The message.
        text: String,
    },
    /// Close a socket, after what was sent on it before. There is no need to call
    /// `closed` for it.
    Close {
        /// Which socket.
        socket: i64,
        /// The close code.
        code: i32,
    },
    /// Make an HTTP request. Then call `http_done`.
    Http {
        /// The request.
        request: HttpRequest,
    },
    /// Store this pairing in place of an older one with the same receiver. When
    /// `guest` is set, keep it in memory only.
    Save {
        /// The pairing.
        pairing: StoredPairing,
    },
    /// Delete the stored pairing with this receiver.
    Forget {
        /// Its device ID.
        receiver: String,
    },
    /// Update what the person sees.
    Event {
        /// What happened.
        event: SenderEvent,
    },
}

/// What an app may want to show or act on.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum SenderEvent {
    /// The link has come to another stage.
    PhaseChanged {
        /// The stage.
        phase: LinkPhase,
    },
    /// The relay says whether the receiver is there.
    PresenceChanged {
        /// Whether it is.
        online: bool,
    },
    /// Messages go another way now.
    RouteChanged {
        /// The way.
        route: LinkRoute,
    },
    /// The receiver has said who it is.
    ReceiverInfo {
        /// Name and kind.
        info: DeviceInfo,
    },
    /// The receiver lets this device in, or not, or is still asking. The latest one
    /// counts.
    ApprovalChanged {
        /// How things stand.
        state: ApprovalState,
    },
    /// What the receiver can do. It replaces the last one.
    CapabilitiesChanged {
        /// All of it.
        capabilities: Capabilities,
    },
    /// What the receiver is doing. It replaces the last one.
    StatusChanged {
        /// All of it.
        status: CastStatus,
    },
    /// The receiver has ended a session of this device.
    SessionClosed {
        /// Which one.
        sid: String,
        /// Why.
        reason: CloseReason,
    },
    /// A command has worked.
    CommandDone {
        /// What `send` returned.
        id: i64,
        /// What the receiver answered.
        answer: Answer,
    },
    /// A command has not worked.
    CommandFailed {
        /// What `send` returned.
        id: i64,
        /// Why.
        failure: CommandFailure,
    },
    /// A candidate of the receiver for the current offer. It never comes before the
    /// answer.
    RemoteCandidate {
        /// The candidate.
        candidate: RtcCandidate,
    },
    /// A token for the relay's HTTP API. It replaces the last one.
    RelayToken {
        /// For `Authorization: Bearer <token>`.
        token: String,
        /// When it stops working, on the clock of `now`.
        expires_at: i64,
    },
    /// The answer to `fetch_ice_servers`.
    IceServersReady {
        /// Empty when there are none.
        servers: Vec<IceServer>,
        /// How long the credentials last, in seconds.
        ttl: i64,
    },
    /// The link is finished and does nothing more.
    Ended {
        /// Why.
        failure: LinkFailure,
    },
}

/// The stages of a link.
#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum LinkPhase {
    /// Looking for the receiver, or shaking hands.
    Connecting,
    /// The receiver is there and has proved who it is. It asks nobody anything until
    /// `proceed`. Only after `hold`.
    Reached,
    /// The receiver has to let this device in first.
    WaitingForApproval,
    /// Ready for commands.
    Ready,
    /// The connection was lost and is being made again. Commands wait.
    Reconnecting,
    /// Finished.
    Ended,
}

impl From<sender::Phase> for LinkPhase {
    fn from(phase: sender::Phase) -> Self {
        match phase {
            sender::Phase::Connecting => Self::Connecting,
            sender::Phase::Reached => Self::Reached,
            sender::Phase::WaitingForApproval => Self::WaitingForApproval,
            sender::Phase::Ready => Self::Ready,
            sender::Phase::Reconnecting => Self::Reconnecting,
            sender::Phase::Ended => Self::Ended,
        }
    }
}

/// How messages travel.
#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum LinkRoute {
    /// Straight to the receiver, on the local network.
    Direct,
    /// Through the relay.
    Relay,
}

impl From<sender::Path> for LinkRoute {
    fn from(path: sender::Path) -> Self {
        match path {
            sender::Path::Direct => Self::Direct,
            sender::Path::Relay => Self::Relay,
        }
    }
}

/// Why a link ended.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum LinkFailure {
    /// The code or link was wrong, or has changed.
    BadCode,
    /// Too many wrong codes, from anyone. The QR code still works.
    RateLimited {
        /// How long to wait, in seconds.
        retry_after: Option<i64>,
    },
    /// The receiver does not know this device any more. Pair again. Nobody has proved
    /// this, so let the person delete the stored pairing, and do not do it for them.
    Unpaired,
    /// The receiver turned this device down.
    Denied {
        /// Why.
        reason: DenyReason,
    },
    /// The receiver is not there.
    Offline,
    /// The relay cannot be reached, or refuses this device.
    Relay,
    /// The receiver stopped answering. A typed code has to be typed again.
    Timeout,
    /// The receiver has too many connections.
    Busy,
    /// The two devices have no version of the protocol in common.
    Unsupported,
    /// Someone else answered in the receiver's place, or its keys have changed.
    Identity,
    /// The receiver closed the connection.
    Closed {
        /// Why.
        reason: ByeReason,
    },
}

impl From<sender::Failure> for LinkFailure {
    fn from(failure: sender::Failure) -> Self {
        use sender::Failure;
        match failure {
            Failure::BadCode => Self::BadCode,
            Failure::RateLimited { retry_after } => Self::RateLimited {
                retry_after: retry_after.map(signed),
            },
            Failure::Unpaired => Self::Unpaired,
            Failure::Denied(reason) => Self::Denied {
                reason: reason.into(),
            },
            Failure::Offline => Self::Offline,
            Failure::Relay => Self::Relay,
            Failure::Timeout => Self::Timeout,
            Failure::Busy => Self::Busy,
            Failure::Unsupported => Self::Unsupported,
            Failure::Identity => Self::Identity,
            Failure::Closed(reason) => Self::Closed {
                reason: reason.into(),
            },
        }
    }
}

/// Something for the receiver to do.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum Command {
    /// Begin a cast. When someone else is casting, this fails with `Busy` and their
    /// name. Ask the person, and send it again with `takeover`.
    OpenSession {
        /// A new ID, from `new_session_id`.
        sid: String,
        /// The kind of cast.
        mode: CastMode,
        /// The session that it may replace, from the status.
        #[uniffi(default = None)]
        takeover: Option<String>,
        /// What to show while there is nothing else.
        #[uniffi(default = None)]
        title: Option<String>,
    },
    /// End a cast of this device.
    CloseSession {
        /// Which one.
        sid: String,
    },
    /// Load something, in place of what there was. `Done` says only that the receiver
    /// has accepted it. The status tells the rest.
    Load {
        /// What to load.
        media: MediaRequest,
    },
    /// Go on playing.
    Play {
        /// Only if this is the session.
        #[uniffi(default = None)]
        sid: Option<String>,
    },
    /// Pause.
    Pause {
        /// Only if this is the session.
        #[uniffi(default = None)]
        sid: Option<String>,
    },
    /// End the cast, whoever has it.
    Stop {
        /// Only if this is the session.
        #[uniffi(default = None)]
        sid: Option<String>,
    },
    /// Go to a position.
    Seek {
        /// Milliseconds.
        position: i64,
        /// Only if this is the session.
        #[uniffi(default = None)]
        sid: Option<String>,
    },
    /// Set the volume, or mute, or both.
    SetVolume {
        /// 0 to 100.
        #[uniffi(default = None)]
        level: Option<i32>,
        /// Whether it is muted.
        #[uniffi(default = None)]
        muted: Option<bool>,
    },
    /// Offer a WebRTC connection. The answer comes as `Answer.Rtc`.
    OfferRtc {
        /// The offer.
        offer: RtcDescription,
    },
    /// Pass on a candidate of this device. It is answered only when it cannot be sent.
    AddCandidate {
        /// The candidate.
        candidate: RtcCandidate,
    },
    /// Send the number that the receiver shows, while it asks for one.
    SendNumber {
        /// Two digits.
        number: String,
    },
    /// Ask for the status now. It comes as `Answer.Status`.
    GetStatus,
    /// Ask for a sign of life.
    Ping,
}

/// What to play.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct MediaRequest {
    /// The session.
    pub sid: String,
    /// Where it comes from.
    pub source: MediaSource,
    /// Its MIME type.
    #[uniffi(default = None)]
    pub mime: Option<String>,
    /// What to show.
    #[uniffi(default = None)]
    pub title: Option<String>,
    /// The `http` or `https` URL of a picture.
    #[uniffi(default = None)]
    pub poster: Option<String>,
    /// Where to start, in milliseconds.
    #[uniffi(default = None)]
    pub start_at: Option<i64>,
    /// Load without playing.
    #[uniffi(default = false)]
    pub paused: bool,
}

fn session(sid: Option<String>) -> Result<Option<SessionId>, ContrailError> {
    Ok(sid.map(|sid| SessionId::parse(&sid)).transpose()?)
}

impl TryFrom<Command> for Body {
    type Error = ContrailError;

    fn try_from(command: Command) -> Result<Self, ContrailError> {
        Ok(match command {
            Command::OpenSession {
                sid,
                mode,
                takeover,
                title,
            } => Self::SessionOpen(core::SessionOpen {
                sid: SessionId::parse(&sid)?,
                mode: mode.into(),
                takeover: session(takeover)?,
                title,
            }),
            Command::CloseSession { sid } => Self::SessionClose {
                sid: SessionId::parse(&sid)?,
                reason: core::CloseReason::Done,
            },
            Command::Load { media } => Self::MediaLoad(core::MediaLoad {
                sid: SessionId::parse(&media.sid)?,
                source: media.source.into(),
                mime: media.mime,
                title: media.title,
                poster: media.poster,
                start_at: media.start_at.map(unsigned),
                paused: media.paused,
            }),
            Command::Play { sid } => Self::Play { sid: session(sid)? },
            Command::Pause { sid } => Self::Pause { sid: session(sid)? },
            Command::Stop { sid } => Self::Stop { sid: session(sid)? },
            Command::Seek { position, sid } => Self::Seek {
                position: unsigned(position),
                sid: session(sid)?,
            },
            Command::SetVolume { level, muted } => Self::Volume {
                level: level.map(percent),
                muted,
            },
            Command::OfferRtc { offer } => Self::RtcOffer(offer.try_into()?),
            Command::AddCandidate { candidate } => Self::RtcIce(candidate.try_into()?),
            Command::SendNumber { number } => Self::PairAnswer { number },
            Command::GetStatus => Self::StatusGet,
            Command::Ping => Self::Ping,
        })
    }
}

/// What a receiver answers to a command that has worked.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Enum)]
#[allow(clippy::large_enum_variant)]
pub enum Answer {
    /// Yes.
    Done,
    /// The answer to `Command.OfferRtc`.
    Rtc {
        /// The answer.
        description: RtcDescription,
    },
    /// The answer to `Command.GetStatus`.
    Status {
        /// All of it.
        status: CastStatus,
    },
    /// Something from a later version of the protocol.
    Other {
        /// The word for it in the protocol.
        name: String,
    },
}

impl From<Body> for Answer {
    fn from(body: Body) -> Self {
        match body {
            Body::Ok => Self::Done,
            Body::RtcAnswer(description) => Self::Rtc {
                description: description.into(),
            },
            Body::Status(status) => Self::Status {
                status: status.into(),
            },
            other => Self::Other {
                name: other.kind().to_owned(),
            },
        }
    }
}

/// Why a command has not worked.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum CommandFailure {
    /// The receiver said no.
    Refused {
        /// Why.
        code: ErrorCode,
        /// Plain English, for logs and as a last resort.
        detail: String,
        /// When to try again, in seconds.
        retry_after: Option<i64>,
        /// The name of the sender that is casting, when `code` is `Busy`.
        owner: Option<String>,
    },
    /// No answer came in 10 seconds. It may still have worked, and the status tells.
    NoAnswer,
    /// The command is too long to be sent.
    TooLong,
    /// The link has ended.
    LinkEnded,
}

impl From<sender::CommandError> for CommandFailure {
    fn from(error: sender::CommandError) -> Self {
        use sender::CommandError;
        match error {
            CommandError::Refused(refusal) => Self::Refused {
                code: refusal.code.into(),
                detail: refusal.message,
                retry_after: refusal.retry_after.map(signed),
                owner: refusal.owner,
            },
            CommandError::NoAnswer => Self::NoAnswer,
            CommandError::TooLong => Self::TooLong,
            CommandError::Ended => Self::LinkEnded,
        }
    }
}

impl SenderEvent {
    /// Nothing for what `SenderLink::is_switched_off` says: another kind of event would be
    /// one more case in every app that lists them all.
    fn of(event: CoreEvent) -> Option<Self> {
        Some(match event {
            CoreEvent::Phase(phase) => Self::PhaseChanged {
                phase: phase.into(),
            },
            CoreEvent::Presence { online } => Self::PresenceChanged { online },
            CoreEvent::Path(path) => Self::RouteChanged { route: path.into() },
            CoreEvent::Hello(hello) => Self::ReceiverInfo { info: hello.into() },
            CoreEvent::Approval(state) => Self::ApprovalChanged {
                state: state.into(),
            },
            CoreEvent::Caps(caps) => Self::CapabilitiesChanged {
                capabilities: caps.into(),
            },
            CoreEvent::Status(status) => Self::StatusChanged {
                status: status.into(),
            },
            CoreEvent::SessionClosed { sid, reason } => Self::SessionClosed {
                sid: sid.to_string(),
                reason: reason.into(),
            },
            CoreEvent::Answer { id, result } => match result {
                Ok(body) => Self::CommandDone {
                    id: signed(id),
                    answer: body.into(),
                },
                Err(error) => Self::CommandFailed {
                    id: signed(id),
                    failure: error.into(),
                },
            },
            CoreEvent::RtcIce(candidate) => Self::RemoteCandidate {
                candidate: candidate.into(),
            },
            CoreEvent::Token(token) => Self::RelayToken {
                token: token.value,
                expires_at: signed(token.expires_at),
            },
            CoreEvent::IceServers(servers) => {
                let (servers, ttl) = ice_servers(servers);
                Self::IceServersReady { servers, ttl }
            }
            CoreEvent::Ended(failure) => Self::Ended {
                failure: failure.into(),
            },
            CoreEvent::SwitchedOff => return None,
        })
    }
}

impl SenderOutput {
    fn of(output: CoreOutput) -> Option<Self> {
        Some(match output {
            CoreOutput::Open { socket, url } => Self::Open {
                socket: socket.0.into(),
                url,
            },
            CoreOutput::Send { socket, frame } => match frame {
                Frame::Binary(data) => Self::SendBinary {
                    socket: socket.0.into(),
                    data,
                },
                Frame::Text(text) => Self::SendText {
                    socket: socket.0.into(),
                    text,
                },
            },
            CoreOutput::Close { socket, code } => Self::Close {
                socket: socket.0.into(),
                code: code.into(),
            },
            CoreOutput::Http(request) => Self::Http {
                request: request.into(),
            },
            CoreOutput::Save(pairing) => Self::Save {
                pairing: (&pairing).into(),
            },
            CoreOutput::Forget(receiver) => Self::Forget {
                receiver: receiver.to_string(),
            },
            CoreOutput::Event(event) => Self::Event {
                event: SenderEvent::of(event)?,
            },
        })
    }
}

/// One sender talking to one receiver.
///
/// It opens no sockets, reads no clock and starts no threads. After every call, take
/// what there is to do from `poll` until it gives nothing, in order. Then wait for the
/// next thing to happen, or until `deadline`, and call `tick`.
///
/// `now` is always milliseconds from a clock that never goes back and that goes on
/// while the device sleeps: `SystemClock.elapsedRealtime()` on Android, and
/// `ContinuousClock` on Apple platforms.
///
/// Any thread may call it. Take the outputs on one thread or queue only, or they may be
/// carried out in the wrong order.
#[derive(uniffi::Object)]
pub struct SenderLink(Shared<Link>);

#[uniffi::export]
impl SenderLink {
    /// Starts to connect. `identity` is what `new_identity` gave.
    #[uniffi::constructor]
    pub fn new(
        identity: Vec<u8>,
        profile: DeviceProfile,
        target: LinkTarget,
        now: i64,
    ) -> Result<Arc<Self>, ContrailError> {
        let identity = Identity::from_bytes(&identity)?;
        let link = Link::new(identity, profile.into(), target.try_into()?, unsigned(now));
        Ok(Arc::new(Self(Shared::new(link, now))))
    }

    /// The device ID of the receiver.
    pub fn receiver(&self) -> String {
        self.0.read(|link| link.receiver().to_string())
    }

    /// The stage the link is at.
    pub fn phase(&self) -> LinkPhase {
        self.0.read(|link| link.phase().into())
    }

    /// How messages travel, while they do.
    pub fn route(&self) -> Option<LinkRoute> {
        self.0.read(|link| link.path().map(Into::into))
    }

    /// What is stored about the receiver, or would be.
    pub fn pairing(&self) -> Option<StoredPairing> {
        self.0.read(|link| link.pairing().map(Into::into))
    }

    /// Makes a first contact stop once the receiver is reached, before it asks anyone
    /// whether to let this device in. Call it right after the constructor to connect
    /// while the person still picks what to cast. It does not hold up a paired device.
    pub fn hold(&self) {
        self.0.call(0, (), |link, _| link.hold());
    }

    /// The name of this device, from now on. Until `proceed` it is the one that the
    /// receiver asks about, and a receiver that knows this device already hears of it at
    /// once.
    pub fn rename(&self, now: i64, name: String) {
        self.0.call(now, (), |link, now| link.rename(now, &name));
    }

    /// Whether the receiver has said that it is being switched off, and has not come back.
    /// Look at it when the phase becomes `Reconnecting`. The link goes on looking for the
    /// receiver, which may only be restarting.
    pub fn is_switched_off(&self) -> bool {
        self.0.read(Link::is_switched_off)
    }

    /// Goes on after `hold`.
    pub fn proceed(&self, now: i64) {
        self.0.call(now, (), Link::proceed);
    }

    /// Asks the receiver for something. The outcome comes as `CommandDone` or
    /// `CommandFailed` with the number that this returns. While the link is connecting
    /// the command waits, for up to 10 seconds. Fails when a session ID is malformed.
    pub fn send(&self, now: i64, command: Command) -> Result<i64, ContrailError> {
        let body = Body::try_from(command)?;
        Ok(self
            .0
            .call(now, 0, |link, now| signed(link.send(now, body))))
    }

    /// Deletes the pairing on both sides and ends the link.
    pub fn forget(&self, now: i64) {
        self.0.call(now, (), |link, now| {
            link.forget(now);
        });
    }

    /// Asks the relay for ICE servers, before an offer. `IceServersReady` comes within
    /// two seconds.
    pub fn fetch_ice_servers(&self, now: i64) {
        self.0.call(now, (), Link::fetch_ice_servers);
    }

    /// Where the receiver listens on the local network, as `<address>:<port>`, when
    /// discovery has found out. It replaces what was known.
    pub fn set_addresses(&self, now: i64, addresses: Vec<String>) {
        self.0
            .call(now, (), |link, now| link.set_addresses(now, &addresses));
    }

    /// The network is back, or the app has come to the front: try now, and do not wait
    /// for the next attempt.
    pub fn hurry(&self, now: i64) {
        self.0.call(now, (), Link::hurry);
    }

    /// Says goodbye and ends the link. A URL cast goes on without it.
    pub fn disconnect(&self, now: i64) {
        self.0.call(now, (), Link::close);
    }

    /// A socket is open.
    pub fn opened(&self, now: i64, socket: i64) {
        self.with(now, socket, |link, now, socket| link.opened(now, socket));
    }

    /// A binary message has come in.
    pub fn binary(&self, now: i64, socket: i64, data: Vec<u8>) {
        self.with(now, socket, |link, now, socket| {
            link.frame(now, socket, Frame::Binary(data));
        });
    }

    /// A text message has come in.
    pub fn text(&self, now: i64, socket: i64, text: String) {
        self.with(now, socket, |link, now, socket| {
            link.frame(now, socket, Frame::Text(text));
        });
    }

    /// A socket has closed, or could not be opened. `code` is the close code, when
    /// there was one.
    pub fn closed(&self, now: i64, socket: i64, code: Option<i32>) {
        self.with(now, socket, |link, now, socket| {
            link.closed(now, socket, self::code(code));
        });
    }

    /// An HTTP request has its answer, or nothing when it failed without one.
    pub fn http_done(&self, now: i64, id: i64, response: Option<HttpResponse>) {
        self.0.call(now, (), |link, now| {
            link.http_done(now, unsigned(id), response.map(Into::into));
        });
    }

    /// Does what is due. Call it when `deadline` has come. Too early does no harm.
    pub fn tick(&self, now: i64) {
        self.0.call(now, (), Link::tick);
    }

    /// When `tick` is due, on the clock of `now`.
    pub fn deadline(&self) -> Option<i64> {
        self.0.deadline(Link::deadline)
    }

    /// The next thing to do. Take everything after every call.
    pub fn poll(&self) -> Option<SenderOutput> {
        self.0.take(|link| {
            loop {
                if let Some(output) = SenderOutput::of(link.poll()?) {
                    return Some(output);
                }
            }
        })
    }
}

impl SenderLink {
    /// Calls the engine about a socket. No engine has one with a number out of range.
    fn with(&self, now: i64, socket: i64, call: impl FnOnce(&mut Link, u64, SocketId)) {
        if let Ok(socket) = u32::try_from(socket) {
            self.0
                .call(now, (), |link, now| call(link, now, SocketId(socket)));
        }
    }
}
