//! One receiver and all its senders.

use std::sync::Arc;

use contrail_core::{
    address,
    identity::Identity,
    ids::DeviceId,
    message as core,
    receiver::{
        self, Frame, PlayerOrder as CoreOrder, Receiver as Engine, ReceiverEvent as CoreEvent,
        ReceiverOutput as CoreOutput, SocketId,
    },
};

use crate::{
    discovery::Advertisement,
    engine::Shared,
    error::ContrailError,
    message::{
        ApprovalMethod, Capabilities, CastMode, CastStatus, CloseReason, DeviceKind, DeviceProfile,
        ErrorCode, MediaSource, RtcCandidate, RtcDescription, VolumeLevel,
    },
    number::{code, large, signed, unsigned},
    wire::{HttpRequest, HttpResponse, IceServer, ice_servers},
};

/// Who may cast.
#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum ApprovalRule {
    /// Anyone with the code, as a guest.
    Open,
    /// The receiver asks about each new sender.
    Onscreen,
    /// Paired senders only.
    Allowlist,
}

/// How the receiver asks about a new sender.
#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum AskBy {
    /// With buttons once `input` was called, and with a number until then.
    Auto,
    /// Always with buttons.
    Screen,
    /// Always with a number.
    Number,
}

/// The rules of a receiver, as its owner has set them.
#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Record)]
pub struct Policy {
    /// Who may cast.
    pub approval: ApprovalRule,
    /// Whether the code changes after each session and every hour.
    #[uniffi(default = true)]
    pub rotate_code: bool,
    /// Whether a sender that was let in is paired, when the answer does not say.
    #[uniffi(default = true)]
    pub remember: bool,
    /// How to ask.
    pub ask_by: AskBy,
}

impl From<receiver::Policy> for Policy {
    fn from(policy: receiver::Policy) -> Self {
        Self {
            approval: match policy.approval {
                receiver::Approval::Open => ApprovalRule::Open,
                receiver::Approval::Onscreen => ApprovalRule::Onscreen,
                receiver::Approval::Allowlist => ApprovalRule::Allowlist,
            },
            rotate_code: policy.rotate_code,
            remember: policy.remember,
            ask_by: match policy.ask_by {
                receiver::AskBy::Auto => AskBy::Auto,
                receiver::AskBy::Screen => AskBy::Screen,
                receiver::AskBy::Number => AskBy::Number,
            },
        }
    }
}

impl From<Policy> for receiver::Policy {
    fn from(policy: Policy) -> Self {
        Self {
            approval: match policy.approval {
                ApprovalRule::Open => receiver::Approval::Open,
                ApprovalRule::Onscreen => receiver::Approval::Onscreen,
                ApprovalRule::Allowlist => receiver::Approval::Allowlist,
            },
            rotate_code: policy.rotate_code,
            remember: policy.remember,
            ask_by: match policy.ask_by {
                AskBy::Auto => receiver::AskBy::Auto,
                AskBy::Screen => receiver::AskBy::Screen,
                AskBy::Number => receiver::AskBy::Number,
            },
        }
    }
}

/// How a receiver is set up. `default_settings` has sensible values.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct ReceiverSettings {
    /// Its relay, or nothing for one on the local network only.
    pub relay: Option<String>,
    /// Who may cast.
    pub policy: Policy,
    /// Whether there are typed codes at all.
    #[uniffi(default = true)]
    pub typed_codes: bool,
    /// Where it takes direct connections, as `<address>:<port>`, to put in the link. A
    /// receiver without a relay needs at least one.
    #[uniffi(default)]
    pub addresses: Vec<String>,
    /// The most senders and tabs at once, 16 or more.
    #[uniffi(default = 32)]
    pub max_channels: i32,
    /// The volume at the start.
    pub volume: VolumeLevel,
}

/// The settings of a receiver whose owner has changed nothing: it asks on the screen,
/// changes its code, remembers who was let in, and has no relay yet.
#[uniffi::export]
pub fn default_settings() -> ReceiverSettings {
    let settings = receiver::Settings::default();
    ReceiverSettings {
        relay: None,
        policy: settings.policy.into(),
        typed_codes: settings.typed_codes,
        addresses: settings.addresses,
        max_channels: i32::try_from(settings.max_channels).unwrap_or(i32::MAX),
        volume: settings.volume.into(),
    }
}

fn relay(relay: Option<String>) -> Result<Option<address::RelayAddress>, ContrailError> {
    Ok(relay
        .map(|relay| address::RelayAddress::parse(&relay))
        .transpose()?)
}

impl TryFrom<ReceiverSettings> for receiver::Settings {
    type Error = ContrailError;

    fn try_from(settings: ReceiverSettings) -> Result<Self, ContrailError> {
        Ok(Self {
            relay: relay(settings.relay)?,
            policy: settings.policy.into(),
            typed_codes: settings.typed_codes,
            addresses: settings.addresses,
            max_channels: usize::try_from(large(settings.max_channels)).unwrap_or(usize::MAX),
            volume: settings.volume.into(),
        })
    }
}

/// What the app has to do for a `Receiver`.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum ReceiverOutput {
    /// Open a WebSocket to the relay. Then call `opened`, or `closed` when it fails.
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
    /// Store this in place of the last one, before going on to the next output. Give
    /// it to the constructor next time. It holds the paired devices and no secrets.
    Store {
        /// The state.
        state: Vec<u8>,
    },
    /// Update the screen or the player.
    Event {
        /// What happened.
        event: ReceiverEvent,
    },
}

/// What a receiver app has to know.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum ReceiverEvent {
    /// The connection to the relay has changed.
    RelayChanged {
        /// How it stands.
        state: RelayState,
    },
    /// Show this to people who want to cast, and advertise `advertisement` on the local
    /// network. It replaces the last one.
    OfferChanged {
        /// Code and link.
        offer: Offer,
    },
    /// Ask about this sender. It replaces an earlier prompt with the same `id`.
    PromptChanged {
        /// The question.
        prompt: Prompt,
    },
    /// The prompt was answered, ran out or is of no more use. Take it away.
    PromptClosed {
        /// Which one.
        id: i64,
    },
    /// Tell the media player.
    Player {
        /// What to do.
        order: PlayerOrder,
    },
    /// What the receiver is doing, as its senders see it.
    StatusChanged {
        /// All of it.
        status: CastStatus,
    },
    /// The list of paired devices has changed. Read `devices`.
    DevicesChanged,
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
}

/// How the connection to the relay stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum RelayState {
    /// This receiver has no relay.
    NotUsed,
    /// Connecting for the first time.
    Connecting,
    /// Signed in.
    Online,
    /// Not signed in, and trying again.
    Offline,
    /// Another device uses the keys of this one.
    Replaced,
    /// The relay refuses this device. It is not tried again until `set_relay`.
    Refused {
        /// Why.
        reason: RelayRefusal,
    },
}

/// Why a relay refuses a device.
#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum RelayRefusal {
    /// One side has a bug.
    BadRequest,
    /// The relay goes by another name than the one in the settings.
    SignInFailed,
    /// The relay speaks no version of the protocol that this library does.
    Unsupported,
}

impl From<receiver::RelayState> for RelayState {
    fn from(state: receiver::RelayState) -> Self {
        use receiver::StopReason;
        match state {
            receiver::RelayState::None => Self::NotUsed,
            receiver::RelayState::Connecting => Self::Connecting,
            receiver::RelayState::Online => Self::Online,
            receiver::RelayState::Offline => Self::Offline,
            receiver::RelayState::Replaced => Self::Replaced,
            receiver::RelayState::Refused(reason) => Self::Refused {
                reason: match reason {
                    StopReason::BadRequest => RelayRefusal::BadRequest,
                    StopReason::SignInFailed => RelayRefusal::SignInFailed,
                    StopReason::Unsupported => RelayRefusal::Unsupported,
                },
            },
        }
    }
}

/// What to show to people who want to cast. Code and link are secrets for as long as
/// they are on the screen, so do not log them.
#[derive(Clone, PartialEq, Eq, uniffi::Record)]
pub struct Offer {
    /// The code to type, as it is shown: `K7 4M9X`. Nothing while there is none.
    pub code: Option<String>,
    /// Where to type it: the host of the relay.
    pub site: Option<String>,
    /// What the QR code holds. Nothing when nobody could reach the receiver with it.
    pub url: Option<String>,
    /// What is wrong.
    pub problem: Option<OfferProblem>,
}

impl std::fmt::Debug for Offer {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Offer({:?}, {:?})", self.site, self.problem)
    }
}

/// What is wrong with an offer.
#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum OfferProblem {
    /// The relay has not answered yet.
    Connecting,
    /// The relay cannot be reached. Only senders nearby can connect.
    Offline,
    /// There were too many wrong codes, so there is no code for now.
    Locked,
}

impl From<receiver::Offer> for Offer {
    fn from(offer: receiver::Offer) -> Self {
        Self {
            code: offer.code.map(|code| code.grouped()),
            site: offer.site,
            url: offer.url,
            problem: offer.problem.map(|problem| match problem {
                receiver::OfferProblem::Connecting => OfferProblem::Connecting,
                receiver::OfferProblem::Offline => OfferProblem::Offline,
                receiver::OfferProblem::Locked => OfferProblem::Locked,
            }),
        }
    }
}

/// A question about a new sender.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct Prompt {
    /// For `answer`.
    pub id: i64,
    /// The device ID of the sender.
    pub device: String,
    /// Its name, fit to show. It chose the name itself.
    pub name: String,
    /// What it is.
    pub kind: DeviceKind,
    /// How to ask.
    pub method: ApprovalMethod,
    /// The number to show, when `method` is `Number`.
    pub number: Option<String>,
    /// When the prompt runs out, on the clock of `now`.
    pub expires_at: i64,
    /// How many more senders wait.
    pub waiting: i32,
}

impl From<receiver::Prompt> for Prompt {
    fn from(prompt: receiver::Prompt) -> Self {
        Self {
            id: signed(prompt.id),
            device: prompt.device.to_string(),
            name: prompt.name,
            kind: prompt.kind.into(),
            method: prompt.method.into(),
            number: prompt.number,
            expires_at: signed(prompt.expires_at),
            waiting: i32::try_from(prompt.waiting).unwrap_or(i32::MAX),
        }
    }
}

/// A device that may cast without asking.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct PairedDevice {
    /// Its device ID.
    pub device: String,
    /// Its name, fit to show.
    pub name: String,
    /// What it is.
    pub kind: DeviceKind,
    /// Unix milliseconds.
    pub paired_at: i64,
    /// Unix milliseconds.
    pub last_seen_at: i64,
    /// Whether it is connected now.
    pub connected: bool,
}

impl From<receiver::PairedDevice> for PairedDevice {
    fn from(device: receiver::PairedDevice) -> Self {
        Self {
            device: device.id.to_string(),
            name: device.name,
            kind: device.kind.into(),
            paired_at: signed(device.paired_at),
            last_seen_at: signed(device.last_seen_at),
            connected: device.connected,
        }
    }
}

/// An order for the media player.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum PlayerOrder {
    /// A cast begins. Turn the display on and hide the home screen.
    Open {
        /// The session.
        sid: String,
        /// What kind of cast.
        mode: CastMode,
        /// The device ID of its owner.
        owner: String,
        /// The name of its owner, fit to show.
        owner_name: String,
        /// What to show.
        title: Option<String>,
    },
    /// Load something, in place of what there was.
    Load {
        /// What to load.
        media: LoadOrder,
    },
    /// Play.
    Play,
    /// Pause.
    Pause,
    /// Go to a position.
    Seek {
        /// Milliseconds.
        position: i64,
    },
    /// Set the volume.
    SetVolume {
        /// The volume.
        volume: VolumeLevel,
    },
    /// Answer this offer with `rtc_answer`, or with `rtc_refuse`. Get ICE servers with
    /// `fetch_ice_servers` first. An offer with a higher `generation` in the same
    /// session renews the connection.
    AnswerRtc {
        /// The offer.
        offer: RtcDescription,
    },
    /// Add a candidate of the sender. It belongs to the current offer.
    AddCandidate {
        /// The candidate.
        candidate: RtcCandidate,
    },
    /// The engine has given up on the media. Stop it. The session stays for a few
    /// seconds, so that people can read what went wrong.
    Halt {
        /// What went wrong.
        code: ErrorCode,
    },
    /// The cast is over. Show the home screen.
    Close {
        /// The session.
        sid: String,
        /// Why.
        reason: CloseReason,
    },
}

/// What to load.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct LoadOrder {
    /// Counts up. Put it in the player's reports, so that a late one about something
    /// else is not taken for this.
    pub load: i64,
    /// The session.
    pub sid: String,
    /// Where it comes from. Send no cookies or credentials with a URL, and follow no
    /// redirect to anything but `http` and `https`.
    pub source: MediaSource,
    /// MIME type.
    pub mime: Option<String>,
    /// What to show.
    pub title: Option<String>,
    /// The URL of a picture.
    pub poster: Option<String>,
    /// Where to start, in milliseconds.
    pub start_at: i64,
    /// Load without playing.
    pub paused: bool,
}

impl From<CoreOrder> for PlayerOrder {
    fn from(order: CoreOrder) -> Self {
        match order {
            CoreOrder::Open {
                sid,
                mode,
                owner,
                owner_name,
                title,
            } => Self::Open {
                sid: sid.to_string(),
                mode: mode.into(),
                owner: owner.to_string(),
                owner_name,
                title,
            },
            CoreOrder::Load(media) => Self::Load {
                media: LoadOrder {
                    load: signed(media.load),
                    sid: media.sid.to_string(),
                    source: media.source.into(),
                    mime: media.mime,
                    title: media.title,
                    poster: media.poster,
                    start_at: signed(media.start_at),
                    paused: media.paused,
                },
            },
            CoreOrder::Play => Self::Play,
            CoreOrder::Pause => Self::Pause,
            CoreOrder::Seek { position } => Self::Seek {
                position: signed(position),
            },
            CoreOrder::Volume(volume) => Self::SetVolume {
                volume: volume.into(),
            },
            CoreOrder::RtcOffer(offer) => Self::AnswerRtc {
                offer: offer.into(),
            },
            CoreOrder::RtcIce(candidate) => Self::AddCandidate {
                candidate: candidate.into(),
            },
            CoreOrder::Halt { code } => Self::Halt { code: code.into() },
            CoreOrder::Close { sid, reason } => Self::Close {
                sid: sid.to_string(),
                reason: reason.into(),
            },
        }
    }
}

/// What the media player is doing.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum PlayerState {
    /// Nothing is shown yet.
    Loading,
    /// Playing.
    Playing,
    /// Paused.
    Paused,
    /// Waiting for data.
    Buffering,
    /// At the end.
    Ended,
    /// It cannot go on.
    Failed {
        /// `LoadFailed`, `Format`, `Drm`, `RtcFailed` or `Internal`.
        code: ErrorCode,
        /// Plain English, for logs.
        detail: String,
    },
}

/// A report from the media player. Make one for every change, and one with the position
/// about once a second. What is left out stays as it was.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct PlayerReport {
    /// The number in the `LoadOrder` that this is about.
    pub load: Option<i64>,
    /// What the player is doing.
    pub state: PlayerState,
    /// Milliseconds.
    #[uniffi(default = None)]
    pub position: Option<i64>,
    /// Milliseconds.
    #[uniffi(default = None)]
    pub duration: Option<i64>,
    /// Whether this is a live stream.
    #[uniffi(default = None)]
    pub live: Option<bool>,
    /// Whether it can seek. Without this, anything that has a length and is not live
    /// can.
    #[uniffi(default = None)]
    pub seekable: Option<bool>,
}

impl From<PlayerReport> for receiver::PlayerUpdate {
    fn from(report: PlayerReport) -> Self {
        Self {
            load: report.load.map(unsigned),
            state: match report.state {
                PlayerState::Loading => receiver::PlayerState::Loading,
                PlayerState::Playing => receiver::PlayerState::Playing,
                PlayerState::Paused => receiver::PlayerState::Paused,
                PlayerState::Buffering => receiver::PlayerState::Buffering,
                PlayerState::Ended => receiver::PlayerState::Ended,
                PlayerState::Failed { code, detail } => receiver::PlayerState::Error {
                    code: code.into(),
                    message: detail,
                },
            },
            position: report.position.map(unsigned),
            duration: report.duration.map(unsigned),
            live: report.live,
            seekable: report.seekable,
        }
    }
}

impl From<CoreEvent> for ReceiverEvent {
    fn from(event: CoreEvent) -> Self {
        match event {
            CoreEvent::Relay(state) => Self::RelayChanged {
                state: state.into(),
            },
            CoreEvent::Offer(offer) => Self::OfferChanged {
                offer: offer.into(),
            },
            CoreEvent::Prompt(prompt) => Self::PromptChanged {
                prompt: prompt.into(),
            },
            CoreEvent::PromptClosed { id } => Self::PromptClosed { id: signed(id) },
            CoreEvent::Player(order) => Self::Player {
                order: order.into(),
            },
            CoreEvent::Status(status) => Self::StatusChanged {
                status: status.into(),
            },
            CoreEvent::Devices => Self::DevicesChanged,
            CoreEvent::Token(token) => Self::RelayToken {
                token: token.value,
                expires_at: signed(token.expires_at),
            },
            CoreEvent::IceServers(servers) => {
                let (servers, ttl) = ice_servers(servers);
                Self::IceServersReady { servers, ttl }
            }
        }
    }
}

impl From<CoreOutput> for ReceiverOutput {
    fn from(output: CoreOutput) -> Self {
        match output {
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
            CoreOutput::Store(state) => Self::Store { state },
            CoreOutput::Event(event) => Self::Event {
                event: event.into(),
            },
        }
    }
}

/// One receiver and all its senders.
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
pub struct Receiver(Shared<Engine>);

#[uniffi::export]
impl Receiver {
    /// Starts a receiver. `identity` is what `new_identity` gave, `state` is the last
    /// one that `ReceiverOutput.Store` gave, and `wall_clock` is Unix time in
    /// milliseconds.
    #[uniffi::constructor]
    pub fn new(
        identity: Vec<u8>,
        profile: DeviceProfile,
        settings: ReceiverSettings,
        state: Option<Vec<u8>>,
        now: i64,
        wall_clock: i64,
    ) -> Result<Arc<Self>, ContrailError> {
        let engine = Engine::new(
            Identity::from_bytes(&identity)?,
            profile.into(),
            settings.try_into()?,
            state.as_deref(),
            unsigned(now),
            unsigned(wall_clock),
        )?;
        Ok(Arc::new(Self(Shared::new(engine, now))))
    }

    /// The device ID of this receiver.
    pub fn device_id(&self) -> String {
        self.0.read(|engine| engine.id().to_string())
    }

    /// What is being cast now.
    pub fn status(&self, now: i64) -> CastStatus {
        self.0.read_at(now, |engine, now| engine.status(now).into())
    }

    /// What to show to people who want to cast.
    pub fn offer(&self) -> Offer {
        self.0.read(|engine| engine.offer().into())
    }

    /// The question on the screen.
    pub fn prompt(&self) -> Option<Prompt> {
        self.0.read(|engine| engine.prompt().map(Into::into))
    }

    /// How the connection to the relay stands.
    pub fn relay_state(&self) -> RelayState {
        self.0.read(|engine| engine.relay_state().into())
    }

    /// The rules in force.
    pub fn policy(&self) -> Policy {
        self.0.read(|engine| engine.policy().into())
    }

    /// What to advertise on the local network. It changes with each `OfferChanged`.
    pub fn advertisement(&self) -> Advertisement {
        self.0.read(|engine| engine.advertisement().into())
    }

    /// The paired devices.
    pub fn devices(&self) -> Vec<PairedDevice> {
        self.0
            .read(|engine| engine.devices().into_iter().map(Into::into).collect())
    }

    /// Deletes a pairing, disconnects the device and ends its cast. `false` when there
    /// is no such device.
    pub fn forget_device(&self, now: i64, device: String) -> bool {
        DeviceId::parse(&device).is_ok_and(|device| {
            self.0
                .call(now, false, |engine, now| engine.forget_device(now, &device))
        })
    }

    /// Answers a prompt. `remember` pairs the device, or lets it in as a guest. Without
    /// it, the policy decides. `false` when that prompt is not on the screen.
    #[uniffi::method(default(remember = None))]
    pub fn answer(&self, now: i64, id: i64, allow: bool, remember: Option<bool>) -> bool {
        self.0.call(now, false, |engine, now| {
            engine.answer(now, unsigned(id), allow, remember)
        })
    }

    /// Changes the rules. Senders that wait are let in or turned down if the new rules
    /// say so.
    pub fn set_policy(&self, now: i64, policy: Policy) {
        self.0.call(now, (), |engine, now| {
            engine.set_policy(now, policy.into());
        });
    }

    /// Changes the relay, or tries one again that has refused this receiver.
    pub fn set_relay(&self, now: i64, relay: Option<String>) -> Result<(), ContrailError> {
        let relay = self::relay(relay)?;
        self.0
            .call(now, (), |engine, now| engine.set_relay(now, relay));
        Ok(())
    }

    /// Changes the name. Senders hear of it when they next connect.
    pub fn set_name(&self, now: i64, name: String) {
        self.0
            .call(now, (), |engine, now| engine.set_name(now, &name));
    }

    /// Changes what the receiver can do, and tells its senders.
    pub fn set_capabilities(&self, now: i64, capabilities: Capabilities) {
        self.0.call(now, (), |engine, now| {
            engine.set_caps(now, capabilities.into());
        });
    }

    /// Changes where it takes direct connections, as `<address>:<port>`. Call it when
    /// the network changes.
    pub fn set_addresses(&self, now: i64, addresses: Vec<String>) {
        self.0
            .call(now, (), |engine, now| engine.set_addresses(now, addresses));
    }

    /// Switches typed codes on or off.
    pub fn set_typed_codes(&self, now: i64, enabled: bool) {
        self.0
            .call(now, (), |engine, now| engine.set_typed_codes(now, enabled));
    }

    /// The date of the device was set. `wall_clock` is Unix time in milliseconds.
    pub fn set_wall_clock(&self, now: i64, wall_clock: i64) {
        self.0.call(now, (), |engine, now| {
            engine.set_wall_clock(now, unsigned(wall_clock));
        });
    }

    /// A key press or a touch has reached the app, so prompts may have buttons from now
    /// on.
    pub fn input(&self) {
        self.0.call(0, (), |engine, _| engine.input());
    }

    /// Replaces the code and the link now.
    pub fn rotate(&self, now: i64) {
        self.0.call(now, (), Engine::rotate);
    }

    /// Allows typed codes again after too many wrong ones.
    pub fn reset_guesses(&self, now: i64) {
        self.0.call(now, (), Engine::reset_guesses);
    }

    /// The network is back, or the device has woken up: connect now instead of when the
    /// back-off says, and find out whether what looks connected still is.
    pub fn hurry(&self, now: i64) {
        self.0.call(now, (), Engine::hurry);
    }

    /// Ends the cast, because someone at the receiver wants that.
    pub fn end_session(&self, now: i64) {
        self.0.call(now, (), Engine::end_session);
    }

    /// Something of the app's own covers the cast, or is gone again. Media pauses under
    /// it.
    pub fn cover(&self, now: i64, covered: bool) {
        self.0
            .call(now, (), |engine, now| engine.cover(now, covered));
    }

    /// The display was found to be on or off.
    pub fn display(&self, now: i64, on: bool) {
        self.0.call(now, (), |engine, now| engine.display(now, on));
    }

    /// Asks the relay for ICE servers, before an answer. `IceServersReady` comes within
    /// two seconds.
    pub fn fetch_ice_servers(&self, now: i64) {
        self.0.call(now, (), Engine::fetch_ice_servers);
    }

    /// Says goodbye to every sender and closes every socket. Take the last outputs, and
    /// then let go of the object.
    pub fn shut_down(&self, now: i64) {
        self.0.call(now, (), Engine::shut_down);
    }

    /// The media player reports what it is doing.
    pub fn player(&self, now: i64, report: PlayerReport) {
        self.0
            .call(now, (), |engine, now| engine.player(now, report.into()));
    }

    /// Media data is coming in. Say so about once a second while loading or buffering,
    /// or the cast fails after 30 seconds.
    pub fn player_data(&self, now: i64) {
        self.0.call(now, (), Engine::player_data);
    }

    /// The volume was changed at the receiver itself.
    pub fn volume_changed(&self, now: i64, volume: VolumeLevel) {
        self.0.call(now, (), |engine, now| {
            engine.volume_changed(now, core::Volume::from(volume));
        });
    }

    /// The answer to the offer with this `generation`.
    pub fn rtc_answer(&self, now: i64, generation: i64, sdp: String) {
        self.0.call(now, (), |engine, now| {
            engine.rtc_answer(now, unsigned(generation), sdp);
        });
    }

    /// The offer with this `generation` cannot be answered. `detail` is for logs.
    pub fn rtc_refuse(&self, now: i64, generation: i64, detail: String) {
        self.0.call(now, (), |engine, now| {
            engine.rtc_refuse(now, unsigned(generation), &detail);
        });
    }

    /// A candidate of this receiver, for the offer with this `generation`. Empty when
    /// there are no more.
    pub fn rtc_candidate(
        &self,
        now: i64,
        generation: i64,
        candidate: String,
        sdp_mid: Option<String>,
        sdp_mline_index: Option<i32>,
    ) {
        self.0.call(now, (), |engine, now| {
            let mline = sdp_mline_index.map(large);
            engine.rtc_ice(now, unsigned(generation), candidate, sdp_mid, mline);
        });
    }

    /// The WebRTC connection of the cast has come up or gone down.
    pub fn rtc_connected(&self, now: i64, up: bool) {
        self.0
            .call(now, (), |engine, now| engine.rtc_connected(now, up));
    }

    /// A sender has connected to this device's own port. Gives the name of its socket,
    /// which is open already.
    pub fn accept_direct(&self, now: i64) -> i64 {
        self.0
            .call(now, 0, |engine, now| engine.accept_direct(now).0.into())
    }

    /// The socket to the relay is open.
    pub fn opened(&self, now: i64, socket: i64) {
        self.with(now, socket, |engine, now, socket| {
            engine.opened(now, socket);
        });
    }

    /// A binary message has come in.
    pub fn binary(&self, now: i64, socket: i64, data: Vec<u8>) {
        self.with(now, socket, |engine, now, socket| {
            engine.frame(now, socket, Frame::Binary(data));
        });
    }

    /// A text message has come in.
    pub fn text(&self, now: i64, socket: i64, text: String) {
        self.with(now, socket, |engine, now, socket| {
            engine.frame(now, socket, Frame::Text(text));
        });
    }

    /// A socket has closed, or could not be opened. `code` is the close code, when
    /// there was one.
    pub fn closed(&self, now: i64, socket: i64, code: Option<i32>) {
        self.with(now, socket, |engine, now, socket| {
            engine.closed(now, socket, self::code(code));
        });
    }

    /// An HTTP request has its answer, or nothing when it failed without one.
    pub fn http_done(&self, now: i64, id: i64, response: Option<HttpResponse>) {
        self.0.call(now, (), |engine, now| {
            engine.http_done(now, unsigned(id), response.map(Into::into));
        });
    }

    /// Does what is due. Call it when `deadline` has come. Too early does no harm.
    pub fn tick(&self, now: i64) {
        self.0.call(now, (), Engine::tick);
    }

    /// When `tick` is due, on the clock of `now`.
    pub fn deadline(&self) -> Option<i64> {
        self.0.deadline(Engine::deadline)
    }

    /// The next thing to do. Take everything after every call.
    pub fn poll(&self) -> Option<ReceiverOutput> {
        self.0.take(Engine::poll).map(Into::into)
    }
}

impl Receiver {
    /// Calls the engine about a socket. No engine has one with a number out of range.
    fn with(&self, now: i64, socket: i64, call: impl FnOnce(&mut Engine, u64, SocketId)) {
        if let Ok(socket) = u32::try_from(socket) {
            self.0
                .call(now, (), |engine, now| call(engine, now, SocketId(socket)));
        }
    }
}
