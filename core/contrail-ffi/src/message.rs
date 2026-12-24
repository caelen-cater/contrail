//! What senders and receivers tell each other.

use contrail_core::{ids::SessionId, message as core, rng::Rng};

use crate::{
    error::ContrailError,
    number::{large, signed, small, unsigned},
};

/// An enum that gains values in later versions of the protocol. An app has to do
/// something sensible with `Other`, and must not fail on it.
macro_rules! open_enum {
    ($(#[$doc:meta])* $name:ident for $core:ident { $($(#[$vdoc:meta])* $variant:ident,)* }) => {
        $(#[$doc])*
        #[derive(Clone, Debug, PartialEq, Eq, uniffi::Enum)]
        pub enum $name {
            $($(#[$vdoc])* $variant,)*
            /// One from a later version of the protocol.
            Other {
                /// The word for it in the protocol.
                name: String,
            },
        }

        impl From<core::$core> for $name {
            fn from(value: core::$core) -> Self {
                match value {
                    $(core::$core::$variant => Self::$variant,)*
                    core::$core::Other(name) => Self::Other { name },
                }
            }
        }

        impl From<$name> for core::$core {
            fn from(value: $name) -> Self {
                match value {
                    $($name::$variant => Self::$variant,)*
                    $name::Other { name } => Self::parse(&name),
                }
            }
        }
    };
}

open_enum! {
    /// What a device is. It only picks an icon.
    DeviceKind for DeviceKind {
        /// A television.
        Tv,
        /// A display that is not a television.
        Display,
        /// A phone.
        Phone,
        /// A tablet.
        Tablet,
        /// A laptop.
        Laptop,
        /// A desktop computer.
        Desktop,
        /// A web browser.
        Browser,
    }
}

open_enum! {
    /// What a session casts.
    CastMode for Mode {
        /// The receiver fetches a URL.
        Url,
        /// A live screen, tab or camera.
        Mirror,
        /// A file over a WebRTC data channel.
        File,
    }
}

open_enum! {
    /// Why something was refused or went wrong.
    ErrorCode for ErrorCode {
        /// The message is malformed.
        BadRequest,
        /// The other side does not know this kind of request.
        Unsupported,
        /// Known, but not possible here.
        NotSupported,
        /// The sender has not been let in yet.
        NotApproved,
        /// Someone else is casting.
        Busy,
        /// The session is not the current one, or nothing is playing.
        NoSession,
        /// The approval number was wrong.
        WrongNumber,
        /// The media could not be fetched.
        LoadFailed,
        /// The media could not be decoded.
        Format,
        /// The media is protected and cannot be cast.
        Drm,
        /// The media connection could not be made or was lost.
        RtcFailed,
        /// Something else went wrong.
        Internal,
    }
}

open_enum! {
    /// Why a session ended.
    CloseReason for CloseReason {
        /// Its owner ended it.
        Done,
        /// The media reached its end.
        Ended,
        /// Another session took its place.
        Replaced,
        /// Another sender stopped it.
        Stopped,
        /// Nothing happened for too long.
        Timeout,
        /// It failed.
        Error,
        /// Someone ended it on the receiver.
        Receiver,
    }
}

open_enum! {
    /// Why the other side closed the connection.
    ByeReason for ByeReason {
        /// Nothing more to say.
        Done,
        /// The guest's time is over.
        Expired,
        /// The app is closing.
        Shutdown,
        /// The pairing was deleted.
        Forgotten,
    }
}

open_enum! {
    /// Why a sender was not let in.
    DenyReason for DenyReason {
        /// Someone said no.
        Declined,
        /// Nobody answered.
        Timeout,
        /// The receiver takes no new senders.
        Policy,
        /// The approval number was wrong three times.
        WrongNumber,
        /// The code changed while the sender waited.
        Expired,
    }
}

open_enum! {
    /// Why a cast cannot be seen.
    HiddenReason for Hidden {
        /// A page from the receiver's local API covers it.
        Page,
        /// The display is off.
        DisplayOff,
    }
}

/// What a receiver is doing. A state from a later version arrives as `Loading`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum PlaybackState {
    /// Nobody is casting.
    Idle,
    /// A cast has begun and has no media yet, or its media connection is being made.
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

impl From<core::PlaybackState> for PlaybackState {
    fn from(state: core::PlaybackState) -> Self {
        match state {
            core::PlaybackState::Idle => Self::Idle,
            core::PlaybackState::Connecting => Self::Connecting,
            core::PlaybackState::Loading => Self::Loading,
            core::PlaybackState::Playing => Self::Playing,
            core::PlaybackState::Paused => Self::Paused,
            core::PlaybackState::Buffering => Self::Buffering,
            core::PlaybackState::Ended => Self::Ended,
            core::PlaybackState::Error => Self::Error,
        }
    }
}

/// How a receiver asks whether a new sender may cast.
#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum ApprovalMethod {
    /// Someone presses a button on the receiver.
    Screen,
    /// The person types the number on the receiver into the sender.
    Number,
}

impl From<core::ApprovalMethod> for ApprovalMethod {
    fn from(method: core::ApprovalMethod) -> Self {
        match method {
            core::ApprovalMethod::Screen => Self::Screen,
            core::ApprovalMethod::Number => Self::Number,
        }
    }
}

/// Whether this sender may cast.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum ApprovalState {
    /// The receiver is asking.
    Pending {
        /// How. Absent while it asks about others first.
        method: Option<ApprovalMethod>,
        /// How long the question stays up from now, in seconds.
        timeout: Option<i64>,
    },
    /// The sender may cast.
    Accepted {
        /// Whether the two devices are paired now. If not, the sender is a guest.
        remember: bool,
    },
    /// The sender may not cast.
    Denied {
        /// Why.
        reason: DenyReason,
    },
}

impl From<core::PairState> for ApprovalState {
    fn from(state: core::PairState) -> Self {
        match state {
            core::PairState::Pending { method, timeout } => Self::Pending {
                method: method.map(Into::into),
                timeout: timeout.map(signed),
            },
            core::PairState::Accepted { remember } => Self::Accepted { remember },
            core::PairState::Denied { reason } => Self::Denied {
                reason: reason.into(),
            },
        }
    }
}

/// Who the device at the other end is.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct DeviceInfo {
    /// Its name, fit to show.
    pub name: String,
    /// What it is.
    pub kind: DeviceKind,
    /// Name and version of its app, for logs.
    pub app: String,
    /// The protocol versions it speaks.
    pub protocols: Vec<i64>,
}

impl From<core::Hello> for DeviceInfo {
    fn from(hello: core::Hello) -> Self {
        Self {
            name: hello.name,
            kind: hello.kind.into(),
            app: hello.app,
            protocols: hello.proto.into_iter().map(signed).collect(),
        }
    }
}

/// The most that a device can do with a video codec.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct VideoCapability {
    /// `h264`, `h265`, `vp8`, `vp9`, `av1`, or one from a later version.
    pub codec: String,
    /// Pixels.
    pub width: i32,
    /// Pixels.
    pub height: i32,
    /// Frames a second.
    pub fps: i32,
}

/// The size of a screen in pixels.
#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Record)]
pub struct ScreenSize {
    /// Pixels.
    pub width: i32,
    /// Pixels.
    pub height: i32,
}

/// What a device can do. A sender leaves out `mime`, `screen` and `volume`. A
/// receiver lists only what it can play smoothly.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct Capabilities {
    /// The kinds of cast.
    pub modes: Vec<CastMode>,
    /// Video for mirroring, best first. It has to include `h264`.
    #[uniffi(default)]
    pub video: Vec<VideoCapability>,
    /// Audio for mirroring: `opus`.
    #[uniffi(default)]
    pub audio: Vec<String>,
    /// MIME types for URL and file casts.
    #[uniffi(default)]
    pub mime: Vec<String>,
    /// The size of the screen.
    #[uniffi(default = None)]
    pub screen: Option<ScreenSize>,
    /// Whether the volume can be set.
    #[uniffi(default = false)]
    pub volume: bool,
    /// Optional extras. Version 1 has none.
    #[uniffi(default)]
    pub features: Vec<String>,
}

impl From<core::Caps> for Capabilities {
    fn from(caps: core::Caps) -> Self {
        let video = caps.video.into_iter().map(|cap| VideoCapability {
            codec: cap.codec,
            width: small(cap.width),
            height: small(cap.height),
            fps: small(cap.fps),
        });
        Self {
            modes: caps.modes.into_iter().map(Into::into).collect(),
            video: video.collect(),
            audio: caps.audio,
            mime: caps.mime,
            screen: caps.screen.map(|(width, height)| ScreenSize {
                width: small(width),
                height: small(height),
            }),
            volume: caps.volume,
            features: caps.features,
        }
    }
}

impl From<Capabilities> for core::Caps {
    fn from(caps: Capabilities) -> Self {
        let video = caps.video.into_iter().map(|cap| core::VideoCap {
            codec: cap.codec,
            width: large(cap.width),
            height: large(cap.height),
            fps: large(cap.fps),
        });
        Self {
            modes: caps.modes.into_iter().map(Into::into).collect(),
            video: video.collect(),
            audio: caps.audio,
            mime: caps.mime,
            screen: caps
                .screen
                .map(|size| (large(size.width), large(size.height))),
            volume: caps.volume,
            features: caps.features,
        }
    }
}

/// What this device says about itself.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct DeviceProfile {
    /// The name that people see. Anything over 64 bytes is cut off.
    pub name: String,
    /// What it is.
    pub kind: DeviceKind,
    /// Name and version of the app, such as `contrail-ios/1.0`.
    pub app: String,
    /// What it can do.
    pub capabilities: Capabilities,
}

impl From<DeviceProfile> for core::Profile {
    fn from(profile: DeviceProfile) -> Self {
        Self {
            name: profile.name,
            kind: profile.kind.into(),
            app: profile.app,
            caps: profile.capabilities.into(),
        }
    }
}

/// Volume and mute.
#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Record)]
pub struct VolumeLevel {
    /// 0 to 100.
    pub level: i32,
    /// Whether it is muted.
    pub muted: bool,
}

pub(crate) fn percent(level: i32) -> u8 {
    u8::try_from(level.clamp(0, 100)).unwrap_or(100)
}

impl From<core::Volume> for VolumeLevel {
    fn from(volume: core::Volume) -> Self {
        Self {
            level: volume.level.into(),
            muted: volume.muted,
        }
    }
}

impl From<VolumeLevel> for core::Volume {
    fn from(volume: VolumeLevel) -> Self {
        Self {
            level: percent(volume.level),
            muted: volume.muted,
        }
    }
}

/// Everything about what a receiver is doing. Show this, and not what was last
/// asked for: any sender may have changed it.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct CastStatus {
    /// Goes up with every change.
    pub revision: i64,
    /// What is happening.
    pub state: PlaybackState,
    /// The cast. Absent when idle.
    pub session: Option<SessionInfo>,
    /// The media. Absent when there is none.
    pub media: Option<MediaInfo>,
    /// The receiver's volume.
    pub volume: VolumeLevel,
    /// Present while the cast cannot be seen.
    pub hidden: Option<HiddenReason>,
    /// What went wrong, when `state` is `Error`.
    pub problem: Option<PlaybackProblem>,
}

/// The cast in a status.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct SessionInfo {
    /// Its session ID.
    pub sid: String,
    /// What it casts.
    pub mode: CastMode,
    /// The device ID of the sender that opened it.
    pub owner: String,
    /// The name of that sender.
    pub owner_name: String,
}

/// The media in a status.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct MediaInfo {
    /// What to show.
    pub title: Option<String>,
    /// The URL of a picture. Only the sender that opened the session gets it.
    pub poster: Option<String>,
    /// MIME type.
    pub mime: Option<String>,
    /// Length in milliseconds.
    pub duration: Option<i64>,
    /// Position in milliseconds when the status was sent. While `state` is
    /// `Playing`, add the time since then.
    pub position: i64,
    /// Whether it is a live stream.
    pub live: bool,
    /// Whether it can seek.
    pub seekable: bool,
}

/// Why playback failed.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct PlaybackProblem {
    /// What happened.
    pub code: ErrorCode,
    /// Plain English, for logs.
    pub detail: String,
}

impl From<core::Status> for CastStatus {
    fn from(status: core::Status) -> Self {
        Self {
            revision: signed(status.rev),
            state: status.state.into(),
            session: status.session.map(|session| SessionInfo {
                sid: session.sid.to_string(),
                mode: session.mode.into(),
                owner: session.owner.to_string(),
                owner_name: session.owner_name,
            }),
            media: status.media.map(|media| MediaInfo {
                title: media.title,
                poster: media.poster,
                mime: media.mime,
                duration: media.duration.map(signed),
                position: signed(media.position),
                live: media.live,
                seekable: media.seekable,
            }),
            volume: status.volume.into(),
            hidden: status.hidden.map(Into::into),
            problem: status.error.map(|(code, detail)| PlaybackProblem {
                code: code.into(),
                detail,
            }),
        }
    }
}

/// Where media comes from.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum MediaSource {
    /// The receiver fetches it. For a session with the mode `Url`.
    Url {
        /// An `http` or `https` URL.
        url: String,
    },
    /// The sender sends it over a WebRTC data channel. For a session with the mode
    /// `File`.
    File {
        /// A number that is new for each file in the session.
        id: i64,
        /// File name, to show.
        name: String,
        /// Size in bytes.
        size: i64,
    },
}

impl From<core::MediaSource> for MediaSource {
    fn from(source: core::MediaSource) -> Self {
        match source {
            core::MediaSource::Url(url) => Self::Url { url },
            core::MediaSource::File { id, name, size } => Self::File {
                id: signed(id),
                name,
                size: signed(size),
            },
        }
    }
}

impl From<MediaSource> for core::MediaSource {
    fn from(source: MediaSource) -> Self {
        match source {
            MediaSource::Url { url } => Self::Url(url),
            MediaSource::File { id, name, size } => Self::File {
                id: unsigned(id),
                name,
                size: unsigned(size),
            },
        }
    }
}

/// A WebRTC session description.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct RtcDescription {
    /// The session.
    pub sid: String,
    /// The number of the offer. The first in a session has 1, and each later one is
    /// higher.
    pub generation: i64,
    /// The description.
    pub sdp: String,
}

impl From<core::RtcDescription> for RtcDescription {
    fn from(description: core::RtcDescription) -> Self {
        Self {
            sid: description.sid.to_string(),
            generation: signed(description.generation),
            sdp: description.sdp,
        }
    }
}

impl TryFrom<RtcDescription> for core::RtcDescription {
    type Error = ContrailError;

    fn try_from(description: RtcDescription) -> Result<Self, ContrailError> {
        Ok(Self {
            sid: SessionId::parse(&description.sid)?,
            generation: unsigned(description.generation),
            sdp: description.sdp,
        })
    }
}

/// A WebRTC ICE candidate.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct RtcCandidate {
    /// The session.
    pub sid: String,
    /// The number of the offer that it belongs to.
    pub generation: i64,
    /// The candidate, without `a=`. Empty when there are no more.
    pub candidate: String,
    /// The media section, by name.
    #[uniffi(default = None)]
    pub sdp_mid: Option<String>,
    /// The media section, by number.
    #[uniffi(default = None)]
    pub sdp_mline_index: Option<i32>,
}

impl From<core::RtcIce> for RtcCandidate {
    fn from(ice: core::RtcIce) -> Self {
        Self {
            sid: ice.sid.to_string(),
            generation: signed(ice.generation),
            candidate: ice.candidate,
            sdp_mid: ice.mid,
            sdp_mline_index: ice.mline.map(small),
        }
    }
}

impl TryFrom<RtcCandidate> for core::RtcIce {
    type Error = ContrailError;

    fn try_from(candidate: RtcCandidate) -> Result<Self, ContrailError> {
        Ok(Self {
            sid: SessionId::parse(&candidate.sid)?,
            generation: unsigned(candidate.generation),
            candidate: candidate.candidate,
            mid: candidate.sdp_mid,
            mline: candidate.sdp_mline_index.map(large),
        })
    }
}

/// Makes the ID of a new session.
#[uniffi::export]
pub fn new_session_id() -> String {
    SessionId::random(&mut Rng::system()).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_word_from_a_later_version_comes_through_unchanged() {
        let mode = CastMode::from(core::Mode::parse("hologram"));
        assert_eq!(
            mode,
            CastMode::Other {
                name: "hologram".to_owned()
            }
        );
        assert_eq!(core::Mode::from(mode).as_str(), "hologram");
        // An app that spells out a word this version knows means that word.
        let spelt = CastMode::Other {
            name: "url".to_owned(),
        };
        assert_eq!(core::Mode::from(spelt), core::Mode::Url);
    }

    #[test]
    fn numbers_from_outside_stay_in_range() {
        let volume = core::Volume::from(VolumeLevel {
            level: 300,
            muted: false,
        });
        assert_eq!(volume.level, 100);
        assert_eq!(percent(-1), 0);
        let source = MediaSource::from(core::MediaSource::File {
            id: u64::MAX,
            name: String::new(),
            size: u64::MAX,
        });
        assert!(matches!(
            source,
            MediaSource::File {
                id: i64::MAX,
                size: i64::MAX,
                ..
            }
        ));
    }
}
