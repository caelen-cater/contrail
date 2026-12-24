//! Messages: what is inside a `msg` envelope (PROTOCOL.md section 10).

use thiserror::Error;

use crate::{
    Millis,
    cbor::{BadField, CborError, Map, Value},
    envelope::VERSION,
    ids::{DeviceId, SessionId},
    text::{MAX_NAME, cut},
};

/// The longest URL.
pub const MAX_URL: usize = 8192;

/// A message before anyone looks at what its type means.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RawMessage {
    /// Message type.
    pub kind: String,
    /// Set when the writer wants an answer.
    pub id: Option<u64>,
    /// The `id` this message answers.
    pub re: Option<u64>,
    /// The fields.
    pub body: Map,
}

/// Why a plaintext is not a message.
#[derive(Clone, Debug, PartialEq, Eq, Error)]
pub enum MessageError {
    /// Not CBOR.
    #[error(transparent)]
    Cbor(#[from] CborError),
    /// A field is missing or malformed.
    #[error(transparent)]
    Field(#[from] BadField),
}

impl RawMessage {
    /// The plaintext.
    pub fn encode(&self) -> Vec<u8> {
        Map::new()
            .with("type", &self.kind)
            .with_some("id", self.id)
            .with_some("re", self.re)
            .with("body", self.body.clone())
            .encode()
    }

    /// Reads a plaintext.
    pub fn decode(bytes: &[u8]) -> Result<Self, MessageError> {
        let map = Map::decode(bytes)?;
        Ok(Self {
            kind: map.text("type")?.to_owned(),
            id: map.opt_uint("id")?,
            re: map.opt_uint("re")?,
            body: map
                .opt_map("body")?
                .ok_or_else(|| BadField::new("body"))?
                .clone(),
        })
    }

    /// Reads the fields.
    pub fn typed(&self) -> Result<Body, BadField> {
        Body::from_parts(&self.kind, &self.body)
    }
}

macro_rules! open_enum {
    ($(#[$doc:meta])* $name:ident { $($(#[$vdoc:meta])* $variant:ident = $text:literal,)* }) => {
        $(#[$doc])*
        #[derive(Clone, Debug, PartialEq, Eq)]
        pub enum $name {
            $($(#[$vdoc])* $variant,)*
            /// One from a later version.
            Other(String),
        }

        impl $name {
            /// The text on the wire.
            pub fn as_str(&self) -> &str {
                match self {
                    $(Self::$variant => $text,)*
                    Self::Other(text) => text,
                }
            }

            /// Reads the text on the wire.
            pub fn parse(text: &str) -> Self {
                match text {
                    $($text => Self::$variant,)*
                    other => Self::Other(other.to_owned()),
                }
            }
        }
    };
}

open_enum! {
    /// What a device is. It only picks an icon.
    DeviceKind {
        /// A television.
        Tv = "tv",
        /// A display that is not a television.
        Display = "display",
        /// A phone.
        Phone = "phone",
        /// A tablet.
        Tablet = "tablet",
        /// A laptop.
        Laptop = "laptop",
        /// A desktop computer.
        Desktop = "desktop",
        /// A web browser.
        Browser = "browser",
    }
}

open_enum! {
    /// What a session casts.
    Mode {
        /// The receiver fetches a URL.
        Url = "url",
        /// A live screen, tab or camera.
        Mirror = "mirror",
        /// A file over the data channel of section 13.
        File = "file",
    }
}

open_enum! {
    /// Error codes, for programs (section 15).
    ErrorCode {
        /// The message is malformed.
        BadRequest = "bad_request",
        /// Unknown request type.
        Unsupported = "unsupported",
        /// Known, but not possible here.
        NotSupported = "not_supported",
        /// The sender has not been accepted yet.
        NotApproved = "not_approved",
        /// Someone else is casting.
        Busy = "busy",
        /// The session is not the current one, or nothing is playing.
        NoSession = "no_session",
        /// Wrong approval number.
        WrongNumber = "wrong_number",
        /// The media could not be fetched.
        LoadFailed = "load_failed",
        /// The media could not be decoded.
        Format = "format",
        /// The media is protected and cannot be cast.
        Drm = "drm",
        /// The media connection could not be made or was lost.
        RtcFailed = "rtc_failed",
        /// Something else went wrong.
        Internal = "internal",
    }
}

open_enum! {
    /// Why a session ended.
    CloseReason {
        /// Its owner ended it.
        Done = "done",
        /// The media reached its end.
        Ended = "ended",
        /// Another session took its place.
        Replaced = "replaced",
        /// Another sender stopped it.
        Stopped = "stopped",
        /// Nothing happened for too long.
        Timeout = "timeout",
        /// It failed.
        Error = "error",
        /// Someone ended it on the receiver.
        Receiver = "receiver",
    }
}

open_enum! {
    /// Why a device closes a channel.
    ByeReason {
        /// Nothing more to say.
        Done = "done",
        /// The guest's time is over.
        Expired = "expired",
        /// The app is closing.
        Shutdown = "shutdown",
        /// The pairing was deleted.
        Forgotten = "forgotten",
    }
}

open_enum! {
    /// Why a sender was not accepted.
    DenyReason {
        /// Someone said no.
        Declined = "declined",
        /// Nobody answered.
        Timeout = "timeout",
        /// The receiver takes no new senders.
        Policy = "policy",
        /// Three wrong numbers.
        WrongNumber = "wrong_number",
        /// The code changed while the sender waited.
        Expired = "expired",
    }
}

open_enum! {
    /// Why a cast cannot be seen.
    Hidden {
        /// A page from the receiver's local API covers it.
        Page = "page",
        /// The display is off.
        DisplayOff = "display_off",
    }
}

/// What a receiver is doing (section 11).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PlaybackState {
    /// No session.
    Idle,
    /// The session has no media yet, or its media connection is being made.
    Connecting,
    /// The media was accepted and nothing is shown yet.
    Loading,
    /// Playing, or a running mirror.
    Playing,
    /// Paused.
    Paused,
    /// Playback stopped for lack of data and goes on by itself.
    Buffering,
    /// The media reached its end.
    Ended,
    /// It failed.
    Error,
}

impl PlaybackState {
    const ALL: [(Self, &'static str); 8] = [
        (Self::Idle, "idle"),
        (Self::Connecting, "connecting"),
        (Self::Loading, "loading"),
        (Self::Playing, "playing"),
        (Self::Paused, "paused"),
        (Self::Buffering, "buffering"),
        (Self::Ended, "ended"),
        (Self::Error, "error"),
    ];

    /// The text on the wire.
    pub fn as_str(self) -> &'static str {
        Self::ALL
            .iter()
            .find(|(state, _)| *state == self)
            .map_or("loading", |(_, text)| text)
    }

    /// Reads the text on the wire. One from a later version is shown as `loading`.
    pub fn parse(text: &str) -> Self {
        Self::ALL
            .iter()
            .find(|(_, t)| *t == text)
            .map_or(Self::Loading, |(state, _)| *state)
    }
}

/// How a receiver asks for approval (section 8.4).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ApprovalMethod {
    /// Someone answers on the receiver.
    Screen,
    /// The person types the number on the receiver into the sender.
    Number,
}

impl ApprovalMethod {
    /// The text on the wire.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Screen => "screen",
            Self::Number => "number",
        }
    }
}

/// `hello`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Hello {
    /// Display name. A peer's has been made fit to show.
    pub name: String,
    /// What the device is.
    pub kind: DeviceKind,
    /// Name and version of the app.
    pub app: String,
    /// The protocol versions it speaks.
    pub proto: Vec<u64>,
}

/// What a device says about itself in `hello` and `caps`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Profile {
    /// Display name.
    pub name: String,
    /// What the device is.
    pub kind: DeviceKind,
    /// Name and version of the app, such as `contrail-web/0.1.0`.
    pub app: String,
    /// What the device can do.
    pub caps: Caps,
}

impl Profile {
    pub(crate) fn hello(&self) -> Hello {
        Hello {
            name: cut(&self.name, MAX_NAME).to_owned(),
            kind: self.kind.clone(),
            app: self.app.clone(),
            proto: vec![VERSION],
        }
    }
}

/// `pair.state`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PairState {
    /// Waiting for approval.
    Pending {
        /// How the receiver is asking. Absent while others are asked first.
        method: Option<ApprovalMethod>,
        /// How long the prompt stays up, in seconds.
        timeout: Option<u64>,
    },
    /// The sender may cast.
    Accepted {
        /// Whether to store the pairing. If not, the sender is a guest.
        remember: bool,
    },
    /// The sender may not cast.
    Denied {
        /// Why.
        reason: DenyReason,
    },
}

/// The most that a device can do with a codec.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VideoCap {
    /// `h264`, `h265`, `vp8`, `vp9`, `av1`, or one from a later version.
    pub codec: String,
    /// Pixels.
    pub width: u64,
    /// Pixels.
    pub height: u64,
    /// Frames a second.
    pub fps: u64,
}

/// `caps`: what a device can do (section 10.4).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Caps {
    /// The modes it has.
    pub modes: Vec<Mode>,
    /// Video for mirroring, best first.
    pub video: Vec<VideoCap>,
    /// Audio for mirroring.
    pub audio: Vec<String>,
    /// MIME types for URL and file casts.
    pub mime: Vec<String>,
    /// The size of the screen in pixels.
    pub screen: Option<(u64, u64)>,
    /// Whether `volume` works.
    pub volume: bool,
    /// Optional extras.
    pub features: Vec<String>,
}

/// `session.open`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SessionOpen {
    /// The new session.
    pub sid: SessionId,
    /// What it casts.
    pub mode: Mode,
    /// Another sender's session that it may replace.
    pub takeover: Option<SessionId>,
    /// What to show.
    pub title: Option<String>,
}

/// What `media.load` loads.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MediaSource {
    /// Something the receiver fetches.
    Url(String),
    /// A file over the data channel.
    File {
        /// A number, new for each `media.load` in the session.
        id: u64,
        /// File name, to show.
        name: String,
        /// Size in bytes.
        size: u64,
    },
}

/// `media.load`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MediaLoad {
    /// The session.
    pub sid: SessionId,
    /// What to play.
    pub source: MediaSource,
    /// Its MIME type.
    pub mime: Option<String>,
    /// What to show.
    pub title: Option<String>,
    /// The URL of a picture.
    pub poster: Option<String>,
    /// Where to start, in milliseconds.
    pub start_at: Option<Millis>,
    /// Load without playing.
    pub paused: bool,
}

/// `rtc.offer` and `rtc.answer`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RtcDescription {
    /// The session.
    pub sid: SessionId,
    /// The number of the offer (`gen`).
    pub generation: u64,
    /// The session description.
    pub sdp: String,
}

/// `rtc.ice`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RtcIce {
    /// The session.
    pub sid: SessionId,
    /// The number of the offer it belongs to (`gen`).
    pub generation: u64,
    /// The candidate, without `a=`. Empty when there are no more.
    pub candidate: String,
    /// The media section, by name.
    pub mid: Option<String>,
    /// The media section, by number.
    pub mline: Option<u64>,
}

/// Volume and mute.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Volume {
    /// 0 to 100.
    pub level: u8,
    /// Whether it is muted.
    pub muted: bool,
}

/// The session in a `status`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StatusSession {
    /// Its ID.
    pub sid: SessionId,
    /// What it casts.
    pub mode: Mode,
    /// The sender that opened it.
    pub owner: DeviceId,
    /// That sender's name.
    pub owner_name: String,
}

/// The media in a `status`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StatusMedia {
    /// What to show.
    pub title: Option<String>,
    /// The URL of a picture. Only the session's owner gets it.
    pub poster: Option<String>,
    /// MIME type.
    pub mime: Option<String>,
    /// Length in milliseconds.
    pub duration: Option<Millis>,
    /// Position in milliseconds, when the message was sent.
    pub position: Millis,
    /// Whether it is a live stream.
    pub live: bool,
    /// Whether `seek` works.
    pub seekable: bool,
}

/// `status`: everything about what a receiver is doing (section 10.5).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Status {
    /// Goes up with every change.
    pub rev: u64,
    /// What is happening.
    pub state: PlaybackState,
    /// Absent when idle.
    pub session: Option<StatusSession>,
    /// Absent when there is no media.
    pub media: Option<StatusMedia>,
    /// The receiver's volume.
    pub volume: Volume,
    /// Present while the cast cannot be seen.
    pub hidden: Option<Hidden>,
    /// What went wrong.
    pub error: Option<(ErrorCode, String)>,
}

/// `error`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Refusal {
    /// For programs.
    pub code: ErrorCode,
    /// Plain English, for logs and as a last resort.
    pub message: String,
    /// Seconds.
    pub retry_after: Option<u64>,
    /// The name of the sender that is casting, with [`ErrorCode::Busy`].
    pub owner: Option<String>,
}

impl Refusal {
    /// A refusal with nothing but a code and a message.
    pub fn new(code: ErrorCode, message: &str) -> Self {
        Self {
            code,
            message: message.to_owned(),
            retry_after: None,
            owner: None,
        }
    }
}

/// A message by type, with its fields.
#[derive(Clone, Debug, PartialEq, Eq)]
#[allow(clippy::large_enum_variant)]
pub enum Body {
    /// Who the writer is.
    Hello(Hello),
    /// How approval stands.
    PairState(PairState),
    /// The number on the receiver's screen.
    PairAnswer {
        /// Two digits.
        number: String,
    },
    /// Delete the pairing.
    PairForget,
    /// What the writer can do.
    Caps(Caps),
    /// Start a session.
    SessionOpen(SessionOpen),
    /// End a session, or say that it ended.
    SessionClose {
        /// The session.
        sid: SessionId,
        /// Why.
        reason: CloseReason,
    },
    /// Play something.
    MediaLoad(MediaLoad),
    /// Go on playing.
    Play {
        /// Only if this is the session.
        sid: Option<SessionId>,
    },
    /// Pause.
    Pause {
        /// Only if this is the session.
        sid: Option<SessionId>,
    },
    /// End the session, whoever has it.
    Stop {
        /// Only if this is the session.
        sid: Option<SessionId>,
    },
    /// Go to a position.
    Seek {
        /// Milliseconds.
        position: Millis,
        /// Only if this is the session.
        sid: Option<SessionId>,
    },
    /// Change the volume.
    Volume {
        /// 0 to 100.
        level: Option<u8>,
        /// Whether it is muted.
        muted: Option<bool>,
    },
    /// A WebRTC offer.
    RtcOffer(RtcDescription),
    /// The answer to it.
    RtcAnswer(RtcDescription),
    /// A candidate for either.
    RtcIce(RtcIce),
    /// What the receiver is doing.
    Status(Status),
    /// Ask for a `status`.
    StatusGet,
    /// Ask for a sign of life.
    Ping,
    /// Yes.
    Ok,
    /// No.
    Error(Refusal),
    /// The channel is closed.
    Bye {
        /// Why.
        reason: ByeReason,
    },
    /// A message of a later version.
    Unknown {
        /// Its type.
        kind: String,
        /// Its fields.
        body: Map,
    },
}

impl Body {
    /// The message type.
    pub fn kind(&self) -> &str {
        match self {
            Self::Hello(_) => "hello",
            Self::PairState(_) => "pair.state",
            Self::PairAnswer { .. } => "pair.answer",
            Self::PairForget => "pair.forget",
            Self::Caps(_) => "caps",
            Self::SessionOpen(_) => "session.open",
            Self::SessionClose { .. } => "session.close",
            Self::MediaLoad(_) => "media.load",
            Self::Play { .. } => "play",
            Self::Pause { .. } => "pause",
            Self::Stop { .. } => "stop",
            Self::Seek { .. } => "seek",
            Self::Volume { .. } => "volume",
            Self::RtcOffer(_) => "rtc.offer",
            Self::RtcAnswer(_) => "rtc.answer",
            Self::RtcIce(_) => "rtc.ice",
            Self::Status(_) => "status",
            Self::StatusGet => "status.get",
            Self::Ping => "ping",
            Self::Ok => "ok",
            Self::Error(_) => "error",
            Self::Bye { .. } => "bye",
            Self::Unknown { kind, .. } => kind,
        }
    }

    /// Whether the writer of this message waits for an answer.
    pub fn is_request(&self) -> bool {
        !matches!(
            self,
            Self::PairState(_)
                | Self::Caps(_)
                | Self::RtcAnswer(_)
                | Self::RtcIce(_)
                | Self::Status(_)
                | Self::Ok
                | Self::Error(_)
                | Self::Bye { .. }
        )
    }

    /// The fields.
    pub fn to_map(&self) -> Map {
        let map = Map::new();
        match self {
            Self::Hello(hello) => map
                .with("name", &hello.name)
                .with("kind", hello.kind.as_str())
                .with("app", &hello.app)
                .with("proto", hello.proto.as_slice()),
            Self::PairState(state) => match state {
                PairState::Pending { method, timeout } => map
                    .with("state", "pending")
                    .with_some("method", method.map(ApprovalMethod::as_str))
                    .with_some("timeout", *timeout),
                PairState::Accepted { remember } => {
                    map.with("state", "accepted").with("remember", *remember)
                }
                PairState::Denied { reason } => {
                    map.with("state", "denied").with("reason", reason.as_str())
                }
            },
            Self::PairAnswer { number } => map.with("number", number),
            Self::Caps(caps) => caps_to_map(caps),
            Self::SessionOpen(open) => map
                .with("sid", open.sid.as_str())
                .with("mode", open.mode.as_str())
                .with_some("takeover", open.takeover.as_ref().map(SessionId::as_str))
                .with_some("title", open.title.as_ref()),
            Self::SessionClose { sid, reason } => map
                .with("sid", sid.as_str())
                .with("reason", reason.as_str()),
            Self::MediaLoad(load) => load_to_map(load),
            Self::Play { sid } | Self::Pause { sid } | Self::Stop { sid } => {
                map.with_some("sid", sid.as_ref().map(SessionId::as_str))
            }
            Self::Seek { position, sid } => map
                .with("position", *position)
                .with_some("sid", sid.as_ref().map(SessionId::as_str)),
            Self::Volume { level, muted } => map
                .with_some("level", level.map(u64::from))
                .with_some("muted", *muted),
            Self::RtcOffer(description) | Self::RtcAnswer(description) => map
                .with("sid", description.sid.as_str())
                .with("gen", description.generation)
                .with("sdp", &description.sdp),
            Self::RtcIce(ice) => map
                .with("sid", ice.sid.as_str())
                .with("gen", ice.generation)
                .with("candidate", &ice.candidate)
                .with_some("mid", ice.mid.as_ref())
                .with_some("mline", ice.mline),
            Self::Status(status) => status_to_map(status),
            Self::Error(refusal) => map
                .with("code", refusal.code.as_str())
                .with("message", &refusal.message)
                .with_some("retryAfter", refusal.retry_after)
                .with_some("owner", refusal.owner.as_ref()),
            Self::Bye { reason } => map.with("reason", reason.as_str()),
            Self::PairForget | Self::StatusGet | Self::Ping | Self::Ok => map,
            Self::Unknown { body, .. } => body.clone(),
        }
    }

    /// Reads the fields of a message of type `kind`. Unknown fields are ignored.
    pub fn from_parts(kind: &str, map: &Map) -> Result<Self, BadField> {
        Ok(match kind {
            "hello" => Self::Hello(Hello {
                name: map.text("name")?.to_owned(),
                kind: DeviceKind::parse(map.text("kind")?),
                app: map.text("app")?.to_owned(),
                proto: map.uints("proto")?,
            }),
            "pair.state" => Self::PairState(match map.text("state")? {
                "accepted" => PairState::Accepted {
                    remember: map.opt_bool("remember")?.unwrap_or(false),
                },
                "denied" => PairState::Denied {
                    reason: DenyReason::parse(map.opt_text("reason")?.unwrap_or("declined")),
                },
                "pending" => PairState::Pending {
                    method: match map.opt_text("method")? {
                        Some("screen") => Some(ApprovalMethod::Screen),
                        Some("number") => Some(ApprovalMethod::Number),
                        _ => None,
                    },
                    timeout: map.opt_uint("timeout")?,
                },
                _ => PairState::Pending {
                    method: None,
                    timeout: None,
                },
            }),
            "pair.answer" => Self::PairAnswer {
                number: map.text("number")?.to_owned(),
            },
            "pair.forget" => Self::PairForget,
            "caps" => Self::Caps(caps_from_map(map)?),
            "session.open" => Self::SessionOpen(SessionOpen {
                sid: sid(map, "sid")?,
                mode: Mode::parse(map.text("mode")?),
                takeover: opt_sid(map, "takeover")?,
                title: map.opt_text("title")?.map(str::to_owned),
            }),
            "session.close" => Self::SessionClose {
                sid: sid(map, "sid")?,
                reason: CloseReason::parse(map.text("reason")?),
            },
            "media.load" => Self::MediaLoad(load_from_map(map)?),
            "play" => Self::Play {
                sid: opt_sid(map, "sid")?,
            },
            "pause" => Self::Pause {
                sid: opt_sid(map, "sid")?,
            },
            "stop" => Self::Stop {
                sid: opt_sid(map, "sid")?,
            },
            "seek" => Self::Seek {
                position: map.uint("position")?,
                sid: opt_sid(map, "sid")?,
            },
            "volume" => Self::Volume {
                level: map.opt_uint("level")?.map(level).transpose()?,
                muted: map.opt_bool("muted")?,
            },
            "rtc.offer" => Self::RtcOffer(description(map)?),
            "rtc.answer" => Self::RtcAnswer(description(map)?),
            "rtc.ice" => Self::RtcIce(RtcIce {
                sid: sid(map, "sid")?,
                generation: map.uint("gen")?,
                candidate: map.text("candidate")?.to_owned(),
                mid: map.opt_text("mid")?.map(str::to_owned),
                mline: map.opt_uint("mline")?,
            }),
            "status" => Self::Status(status_from_map(map)?),
            "status.get" => Self::StatusGet,
            "ping" => Self::Ping,
            "ok" => Self::Ok,
            "error" => Self::Error(Refusal {
                code: ErrorCode::parse(map.text("code")?),
                message: map.opt_text("message")?.unwrap_or_default().to_owned(),
                retry_after: map.opt_uint("retryAfter")?,
                owner: map.opt_text("owner")?.map(str::to_owned),
            }),
            "bye" => Self::Bye {
                reason: ByeReason::parse(map.text("reason")?),
            },
            _ => Self::Unknown {
                kind: kind.to_owned(),
                body: map.clone(),
            },
        })
    }
}

fn sid(map: &Map, key: &str) -> Result<SessionId, BadField> {
    opt_sid(map, key)?.ok_or_else(|| BadField::new(key))
}

fn opt_sid(map: &Map, key: &str) -> Result<Option<SessionId>, BadField> {
    map.opt_text(key)?
        .map(SessionId::parse)
        .transpose()
        .map_err(|_| BadField::new(key))
}

fn level(level: u64) -> Result<u8, BadField> {
    u8::try_from(level)
        .ok()
        .filter(|level| *level <= 100)
        .ok_or_else(|| BadField::new("level"))
}

fn description(map: &Map) -> Result<RtcDescription, BadField> {
    Ok(RtcDescription {
        sid: sid(map, "sid")?,
        generation: map.uint("gen")?,
        sdp: map.text("sdp")?.to_owned(),
    })
}

fn caps_to_map(caps: &Caps) -> Map {
    fn list(texts: &[String]) -> Option<&[String]> {
        (!texts.is_empty()).then_some(texts)
    }
    let modes: Vec<Value> = caps.modes.iter().map(|mode| mode.as_str().into()).collect();
    let video: Vec<Value> = caps
        .video
        .iter()
        .map(|cap| {
            Map::new()
                .with("codec", &cap.codec)
                .with("width", cap.width)
                .with("height", cap.height)
                .with("fps", cap.fps)
                .into()
        })
        .collect();
    Map::new()
        .with("modes", modes)
        .with_some("video", (!video.is_empty()).then_some(video))
        .with_some("audio", list(&caps.audio))
        .with_some("mime", list(&caps.mime))
        .with_some(
            "screen",
            caps.screen
                .map(|(width, height)| Map::new().with("width", width).with("height", height)),
        )
        .with_some("volume", caps.volume.then_some(true))
        .with_some("features", list(&caps.features))
}

fn caps_from_map(map: &Map) -> Result<Caps, BadField> {
    if map.get("modes").is_none() {
        return Err(BadField::new("modes"));
    }
    let video = map.list("video")?.iter().filter_map(|cap| {
        let Value::Map(cap) = cap else { return None };
        Some(VideoCap {
            codec: cap.text("codec").ok()?.to_owned(),
            width: cap.uint("width").ok()?,
            height: cap.uint("height").ok()?,
            fps: cap.uint("fps").ok()?,
        })
    });
    Ok(Caps {
        modes: map
            .texts("modes")?
            .iter()
            .map(|mode| Mode::parse(mode))
            .collect(),
        video: video.collect(),
        audio: map.texts("audio")?,
        mime: map.texts("mime")?,
        screen: match map.opt_map("screen")? {
            Some(screen) => Some((screen.uint("width")?, screen.uint("height")?)),
            None => None,
        },
        volume: map.opt_bool("volume")?.unwrap_or(false),
        features: map.texts("features")?,
    })
}

fn load_to_map(load: &MediaLoad) -> Map {
    let map = Map::new().with("sid", load.sid.as_str());
    let map = match &load.source {
        MediaSource::Url(url) => map.with("url", url),
        MediaSource::File { id, name, size } => map.with(
            "file",
            Map::new()
                .with("id", *id)
                .with("name", name)
                .with("size", *size),
        ),
    };
    map.with_some("mime", load.mime.as_ref())
        .with_some("title", load.title.as_ref())
        .with_some("poster", load.poster.as_ref())
        .with_some("startAt", load.start_at)
        .with_some("paused", load.paused.then_some(true))
}

fn load_from_map(map: &Map) -> Result<MediaLoad, BadField> {
    let source = match (map.opt_text("url")?, map.opt_map("file")?) {
        (Some(url), None) => MediaSource::Url(url.to_owned()),
        (None, Some(file)) => MediaSource::File {
            id: file.uint("id")?,
            name: file.text("name")?.to_owned(),
            size: file.uint("size")?,
        },
        _ => return Err(BadField::new("url")),
    };
    Ok(MediaLoad {
        sid: sid(map, "sid")?,
        source,
        mime: map.opt_text("mime")?.map(str::to_owned),
        title: map.opt_text("title")?.map(str::to_owned),
        poster: map.opt_text("poster")?.map(str::to_owned),
        start_at: map.opt_uint("startAt")?,
        paused: map.opt_bool("paused")?.unwrap_or(false),
    })
}

fn status_to_map(status: &Status) -> Map {
    let session = status.session.as_ref().map(|session| {
        let owner = Map::new()
            .with("id", session.owner.as_str())
            .with("name", &session.owner_name);
        Map::new()
            .with("sid", session.sid.as_str())
            .with("mode", session.mode.as_str())
            .with("owner", owner)
    });
    let media = status.media.as_ref().map(|media| {
        Map::new()
            .with_some("title", media.title.as_ref())
            .with_some("poster", media.poster.as_ref())
            .with_some("mime", media.mime.as_ref())
            .with_some("duration", media.duration)
            .with("position", media.position)
            .with("live", media.live)
            .with("seekable", media.seekable)
    });
    let volume = Map::new()
        .with("level", u64::from(status.volume.level))
        .with("muted", status.volume.muted);
    let error = status.error.as_ref().map(|(code, message)| {
        Map::new()
            .with("code", code.as_str())
            .with("message", message)
    });
    Map::new()
        .with("rev", status.rev)
        .with("state", status.state.as_str())
        .with_some("session", session)
        .with_some("media", media)
        .with("volume", volume)
        .with_some("hidden", status.hidden.as_ref().map(Hidden::as_str))
        .with_some("error", error)
}

fn status_from_map(map: &Map) -> Result<Status, BadField> {
    let session = match map.opt_map("session")? {
        None => None,
        Some(session) => {
            let owner = session
                .opt_map("owner")?
                .ok_or_else(|| BadField::new("owner"))?;
            Some(StatusSession {
                sid: sid(session, "sid")?,
                mode: Mode::parse(session.text("mode")?),
                owner: DeviceId::parse(owner.text("id")?).map_err(|_| BadField::new("owner"))?,
                owner_name: owner.text("name")?.to_owned(),
            })
        }
    };
    let media = match map.opt_map("media")? {
        None => None,
        Some(media) => Some(StatusMedia {
            title: media.opt_text("title")?.map(str::to_owned),
            poster: media.opt_text("poster")?.map(str::to_owned),
            mime: media.opt_text("mime")?.map(str::to_owned),
            duration: media.opt_uint("duration")?,
            position: media.uint("position")?,
            live: media.bool("live")?,
            seekable: media.bool("seekable")?,
        }),
    };
    let volume = map
        .opt_map("volume")?
        .ok_or_else(|| BadField::new("volume"))?;
    Ok(Status {
        rev: map.uint("rev")?,
        state: PlaybackState::parse(map.text("state")?),
        session,
        media,
        volume: Volume {
            level: level(volume.uint("level")?)?,
            muted: volume.bool("muted")?,
        },
        hidden: map.opt_text("hidden")?.map(Hidden::parse),
        error: match map.opt_map("error")? {
            Some(error) => Some((
                ErrorCode::parse(error.text("code")?),
                error.opt_text("message")?.unwrap_or_default().to_owned(),
            )),
            None => None,
        },
    })
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    fn session() -> SessionId {
        SessionId::parse("q7Yh2_Lk-0Zx").unwrap()
    }

    fn round_trip(body: Body) {
        let raw = RawMessage {
            kind: body.kind().to_owned(),
            id: Some(3),
            re: None,
            body: body.to_map(),
        };
        let read = RawMessage::decode(&raw.encode()).unwrap();
        assert_eq!(read, raw);
        assert_eq!(read.typed(), Ok(body));
    }

    #[test]
    fn every_type_comes_back_as_it_was() {
        let sid = session();
        round_trip(Body::Hello(Hello {
            name: "Sam's phone".into(),
            kind: DeviceKind::Phone,
            app: "contrail/1".into(),
            proto: vec![1],
        }));
        for state in [
            PairState::Pending {
                method: Some(ApprovalMethod::Number),
                timeout: Some(60),
            },
            PairState::Pending {
                method: None,
                timeout: None,
            },
            PairState::Accepted { remember: true },
            PairState::Denied {
                reason: DenyReason::WrongNumber,
            },
        ] {
            round_trip(Body::PairState(state));
        }
        round_trip(Body::PairAnswer {
            number: "07".into(),
        });
        round_trip(Body::Caps(Caps::default()));
        round_trip(Body::Caps(Caps {
            modes: vec![Mode::Url, Mode::Mirror],
            video: vec![VideoCap {
                codec: "h264".into(),
                width: 1920,
                height: 1080,
                fps: 30,
            }],
            audio: vec!["opus".into()],
            mime: vec!["video/mp4".into()],
            screen: Some((1920, 1080)),
            volume: true,
            features: vec!["later".into()],
        }));
        round_trip(Body::SessionOpen(SessionOpen {
            sid: sid.clone(),
            mode: Mode::File,
            takeover: Some(sid.clone()),
            title: Some("Holiday".into()),
        }));
        round_trip(Body::SessionClose {
            sid: sid.clone(),
            reason: CloseReason::Receiver,
        });
        for source in [
            MediaSource::Url("https://example.org/a.mp4".into()),
            MediaSource::File {
                id: 1,
                name: "a.mp4".into(),
                size: 5,
            },
        ] {
            round_trip(Body::MediaLoad(MediaLoad {
                sid: sid.clone(),
                source,
                mime: Some("video/mp4".into()),
                title: None,
                poster: Some("https://example.org/a.jpg".into()),
                start_at: Some(1500),
                paused: true,
            }));
        }
        round_trip(Body::Play { sid: None });
        round_trip(Body::Pause {
            sid: Some(sid.clone()),
        });
        round_trip(Body::Stop { sid: None });
        round_trip(Body::Seek {
            position: 9,
            sid: None,
        });
        round_trip(Body::Volume {
            level: Some(100),
            muted: None,
        });
        let description = RtcDescription {
            sid: sid.clone(),
            generation: 2,
            sdp: "v=0".into(),
        };
        round_trip(Body::RtcOffer(description.clone()));
        round_trip(Body::RtcAnswer(description));
        round_trip(Body::RtcIce(RtcIce {
            sid: sid.clone(),
            generation: 2,
            candidate: String::new(),
            mid: Some("0".into()),
            mline: Some(0),
        }));
        round_trip(Body::Status(Status {
            rev: 4,
            state: PlaybackState::Error,
            session: Some(StatusSession {
                sid,
                mode: Mode::Url,
                owner: DeviceId::parse("mfrggzdfmztwq2lknnwg").unwrap(),
                owner_name: "Sam".into(),
            }),
            media: Some(StatusMedia {
                title: None,
                poster: None,
                mime: None,
                duration: Some(10),
                position: 5,
                live: false,
                seekable: true,
            }),
            volume: Volume {
                level: 40,
                muted: true,
            },
            hidden: Some(Hidden::Page),
            error: Some((ErrorCode::Drm, "protected".into())),
        }));
        for body in [Body::PairForget, Body::StatusGet, Body::Ping, Body::Ok] {
            round_trip(body);
        }
        round_trip(Body::Error(Refusal {
            owner: Some("Sam".into()),
            retry_after: Some(3),
            ..Refusal::new(ErrorCode::Busy, "someone else is casting")
        }));
        round_trip(Body::Bye {
            reason: ByeReason::Shutdown,
        });
        round_trip(Body::Unknown {
            kind: "future".into(),
            body: Map::new().with("x", 1),
        });
    }

    #[test]
    fn values_from_later_versions_are_read_as_section_14_says() {
        let read = |kind: &str, map: Map| Body::from_parts(kind, &map).unwrap();
        assert_eq!(
            read("pair.state", Map::new().with("state", "thinking")),
            Body::PairState(PairState::Pending {
                method: None,
                timeout: None
            })
        );
        assert_eq!(
            read(
                "pair.state",
                Map::new().with("state", "pending").with("method", "voice")
            ),
            Body::PairState(PairState::Pending {
                method: None,
                timeout: None
            })
        );
        let modes = Value::Array(vec!["url".into(), "hologram".into(), Value::Uint(3)]);
        let Body::Caps(caps) = read("caps", Map::new().with("modes", modes).with("new", true))
        else {
            panic!("caps");
        };
        assert_eq!(caps.modes, [Mode::Url, Mode::Other("hologram".into())]);
        let volume = Map::new().with("level", 1).with("muted", false);
        let status = Map::new()
            .with("rev", 1)
            .with("state", "rewinding")
            .with("volume", volume);
        let Body::Status(status) = read("status", status.with("hidden", "curtain")) else {
            panic!("status");
        };
        assert_eq!(status.state, PlaybackState::Loading);
        assert_eq!(status.hidden, Some(Hidden::Other("curtain".into())));
    }

    #[test]
    fn malformed_fields_are_named() {
        let bad = |kind: &str, map: Map| Body::from_parts(kind, &map).unwrap_err().0;
        assert_eq!(bad("seek", Map::new()), "position");
        assert_eq!(bad("play", Map::new().with("sid", "short")), "sid");
        assert_eq!(bad("play", Map::new().with("sid", Value::Null)), "sid");
        assert_eq!(bad("volume", Map::new().with("level", 101)), "level");
        let load = Map::new().with("sid", "abcdefgh");
        assert_eq!(bad("media.load", load.clone()), "url");
        let file = Map::new().with("id", 1).with("name", "a").with("size", 1);
        assert_eq!(
            bad(
                "media.load",
                load.with("url", "https://a").with("file", file)
            ),
            "url"
        );
        assert_eq!(bad("caps", Map::new()), "modes");
    }
}
