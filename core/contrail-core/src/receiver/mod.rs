//! [`Receiver`]: one receiver and all its senders.
//!
//! It shows a code, lets senders in or not, and decides who may cast. The app shows
//! what the engine tells it to and reports what the media player does. PROTOCOL.md
//! sections 5, 6 and 8 to 11, from the receiver's side.

use core::fmt;
use std::collections::{BTreeMap, VecDeque};

use crate::{
    Millis,
    address::RelayAddress,
    api::{HttpResponse, IceServers},
    channel::{SecureChannel, envelope},
    cpace,
    discovery::Advertisement,
    envelope::{Envelope, EnvelopeError, HandshakeBody, Hint, HintReason, PakeBody, VERSION, kind},
    identity::{Identity, PeerKeys, check_payload},
    ids::{ChannelId, DeviceId, SessionId},
    message::{
        ApprovalMethod, Body, ByeReason, Caps, CloseReason, DenyReason, DeviceKind, ErrorCode,
        Hello, PairState, PlaybackState, Profile, RawMessage, Refusal, RtcDescription, RtcIce,
        Status, Volume,
    },
    noise::{Handshake, Local, Pattern, prologue},
    pairing::{PairingLink, Psk},
    relay::{RelayClient, RelayEvent, RelayOutput, Role, close},
    rng::Rng,
    text::{MAX_NAME, clean},
};

mod approval;
mod channels;
mod contact;
mod offers;
mod stage;
mod store;
mod types;

use offers::Offers;
use stage::{Over, Stage};
use store::{Paired, Stored};

pub use crate::relay::{Frame, SocketId, StopReason, Token};
pub use stage::{LoadOrder, PlayerOrder, PlayerState, PlayerUpdate};
pub use store::BadState;
pub use types::{
    Approval, AskBy, Offer, OfferProblem, PairedDevice, Policy, Prompt, ReceiverEvent,
    ReceiverOutput, RelayState, Settings,
};

const HANDSHAKE_TIMEOUT: Millis = 10_000;
const MAX_EXCHANGES: usize = 4;
const MAX_HANDSHAKES: usize = 8;
const MAX_HALF_OPEN: usize = 8;
const HALF_OPEN_KEPT: Millis = 10_000;
const CHANNEL_KEPT: Millis = 60_000;
/// How long someone who has not asked for anything yet may still do so after the code
/// they came in with has changed.
const SILENCE_KEPT: Millis = 10 * 60 * 1000;
/// Offers whose wrong numbers are remembered.
const COUNTED_OFFERS: usize = 1024;
const CHANNELS_PER_SENDER: usize = 4;
/// The fewest channels a receiver may be limited to.
const LEAST_CHANNELS: usize = 16;
const MAX_DIRECT: usize = 64;
const DIRECT_SILENCE: Millis = 90_000;
const PROBE_TIMEOUT: Millis = 5_000;
const PROMPT_TIMEOUT: Millis = 60_000;
/// How long input is ignored between two prompts.
const BETWEEN_PROMPTS: Millis = 1_000;
const NUMBER_TRIES: u8 = 3;
const OFFER_AGE: Millis = 60 * 60 * 1000;
const GUEST_IDLE: Millis = 10 * 60 * 1000;
const MAX_GUESTS: usize = 256;
/// A little under the 10 seconds that senders may count on.
const STATUS_EVERY: Millis = 9_000;
/// The shortest time between two changes that senders hear of.
const STATUS_PAUSE: Millis = 250;
/// How far the position may be from where senders think it is.
const POSITION_SLACK: Millis = 1_500;
const HINT_EVERY: Millis = 1_000;
/// How long the relay's socket has to show that it is alive after the device woke up.
const WAKING_PATIENCE: Millis = 3_000;

struct DirectSocket {
    socket: SocketId,
    heard_at: Millis,
}

/// A PAKE that waits for its `hs.1`.
struct Exchange {
    from: DeviceId,
    ch: ChannelId,
    psk: Psk,
    serial: u64,
    code_serial: u64,
    until: Millis,
}

/// A first handshake that waits for its `hs.3`.
struct PendingHandshake {
    from: DeviceId,
    ch: ChannelId,
    handshake: Handshake,
    serial: u64,
    until: Millis,
}

type ChannelKey = (DeviceId, ChannelId);

struct Channel {
    secure: SecureChannel,
    socket: SocketId,
    /// Set while the sender's socket is gone.
    lost_at: Option<Millis>,
    heard_at: Millis,
    /// Whether nothing has been decrypted on it yet.
    fresh: bool,
    /// Set while the channel is half open: its `hs.1` could have been a replay, and a
    /// first message has to come before this time.
    half_open_until: Option<Millis>,
    /// The offer that a first contact came in on.
    serial: Option<u64>,
    /// When it is too late to say `hello`. Set once that offer has been replaced.
    silent_until: Option<Millis>,
    standing: Standing,
    /// Whether it has said `hello`.
    greeted: bool,
    name: String,
    kind: DeviceKind,
    /// When an answer to a `ping` is overdue.
    probe_by: Option<Millis>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Standing {
    /// Nothing is decided, because there was no `hello` yet.
    Silent,
    Waiting,
    Accepted,
}

struct Guest {
    keys: PeerKeys,
    name: String,
    kind: DeviceKind,
    /// Since when it has had no session.
    idle_since: Option<Millis>,
}

struct Waiting {
    device: DeviceId,
    id: u64,
    serial: u64,
}

struct ActivePrompt {
    waiting: Waiting,
    method: ApprovalMethod,
    number: String,
    until: Millis,
}

/// An `rtc.offer` that the player has not answered.
struct PendingOffer {
    channel: ChannelKey,
    re: Option<u64>,
    description: (crate::ids::SessionId, u64),
}

/// What the relay client wants from the caller, unchanged. Events are not for the caller.
fn plain_output(output: RelayOutput) -> Option<ReceiverOutput> {
    Some(match output {
        RelayOutput::Open { socket, url } => ReceiverOutput::Open { socket, url },
        RelayOutput::Send { socket, frame } => ReceiverOutput::Send { socket, frame },
        RelayOutput::Close { socket, code } => ReceiverOutput::Close { socket, code },
        RelayOutput::Http(request) => ReceiverOutput::Http(request),
        RelayOutput::Event(_) => return None,
    })
}

/// The engine. See the [module](self).
pub struct Receiver {
    identity: Identity,
    profile: Profile,
    settings: Settings,
    rng: Rng,
    /// The engine's clock and Unix time at the same moment.
    clock: (Millis, u64),

    relay: Option<RelayClient>,
    relay_state: RelayState,
    direct: Vec<DirectSocket>,
    next_direct: u32,

    offers: Offers,
    stored: Stored,
    dirty: bool,
    guests: Vec<Guest>,

    exchanges: Vec<Exchange>,
    handshakes: Vec<PendingHandshake>,
    channels: Vec<Channel>,
    hinted: BTreeMap<DeviceId, Millis>,

    queue: VecDeque<Waiting>,
    prompt: Option<ActivePrompt>,
    quiet_until: Millis,
    next_prompt: u64,
    input_seen: bool,
    /// Wrong approval numbers, by the offer the sender came in on.
    wrong_numbers: BTreeMap<u64, u8>,
    /// Senders that came in on an offer before this one were turned down with it.
    valid_from: u64,

    stage: Stage,
    /// The channel that brought the latest `rtc.offer`.
    rtc_channel: Option<ChannelKey>,
    pending_offer: Option<PendingOffer>,

    rev: u64,
    /// The last `status`, and when it was sent.
    published: (Status, Millis),
    /// When to send a change that came too soon after the last one.
    status_due: Option<Millis>,
    shown: Option<Offer>,
    out: VecDeque<ReceiverOutput>,
}

impl Receiver {
    /// Starts a receiver. `state` is what the last [`ReceiverOutput::Store`] gave.
    /// `now` is from the clock that every later call uses, and `wall_clock` is Unix
    /// time in milliseconds.
    pub fn new(
        identity: Identity,
        profile: Profile,
        settings: Settings,
        state: Option<&[u8]>,
        now: Millis,
        wall_clock: u64,
    ) -> Result<Self, BadState> {
        Self::with_rng(
            identity,
            profile,
            settings,
            state,
            now,
            wall_clock,
            Rng::system(),
        )
    }

    /// [`Receiver::new`] with a chosen source of randomness.
    pub fn with_rng(
        identity: Identity,
        profile: Profile,
        settings: Settings,
        state: Option<&[u8]>,
        now: Millis,
        wall_clock: u64,
        mut rng: Rng,
    ) -> Result<Self, BadState> {
        let stored = match state {
            Some(bytes) => Stored::decode(bytes, now, wall_clock)?,
            None => Stored::empty(),
        };
        let relay = settings.relay.as_ref().map(ToString::to_string);
        let registered = stored
            .code
            .clone()
            .filter(|(from, _)| Some(from) == relay.as_ref());
        let offers = Offers::new(
            now,
            settings.typed_codes,
            registered.map(|(_, half)| half),
            rng.fork(),
        );
        let stage = Stage::new(settings.volume);
        let mut receiver = Self {
            published: (stage.status(now), now),
            identity,
            profile,
            rng,
            clock: (now, wall_clock),
            relay: None,
            relay_state: RelayState::None,
            direct: Vec::new(),
            next_direct: 1,
            offers,
            stored,
            dirty: false,
            guests: Vec::new(),
            exchanges: Vec::new(),
            handshakes: Vec::new(),
            channels: Vec::new(),
            hinted: BTreeMap::new(),
            queue: VecDeque::new(),
            prompt: None,
            quiet_until: 0,
            next_prompt: 1,
            input_seen: false,
            wrong_numbers: BTreeMap::new(),
            valid_from: 0,
            stage,
            rtc_channel: None,
            pending_offer: None,
            rev: 1,
            status_due: None,
            shown: None,
            out: VecDeque::new(),
            settings,
        };
        receiver.settings.max_channels = receiver.settings.max_channels.max(LEAST_CHANNELS);
        receiver.start_relay(now);
        receiver.after(now);
        Ok(receiver)
    }

    fn start_relay(&mut self, now: Millis) {
        let old = self.relay.take();
        self.relay = self.settings.relay.clone().map(|address| {
            RelayClient::new(
                self.identity.clone(),
                Role::Receiver,
                self.identity.id().clone(),
                address,
                self.profile.app.clone(),
                self.rng.fork(),
            )
            .after(old.as_ref())
        });
        if let Some(relay) = &mut self.relay {
            relay.connect(now, now);
            self.relay_is(RelayState::Connecting);
        } else {
            self.relay_is(RelayState::None);
            self.offers.make_local_code();
        }
    }

    // ------------------------------------------------------------ what the app asks

    /// The device ID.
    pub fn id(&self) -> &DeviceId {
        self.identity.id()
    }

    /// What is being cast, as in `status`.
    pub fn status(&self, now: Millis) -> Status {
        Status {
            rev: self.rev,
            ..self.stage.status(now)
        }
    }

    /// What to show to people who want to cast.
    pub fn offer(&self) -> Offer {
        let locked = self.stored.budget.is_empty() && self.settings.typed_codes;
        let link = PairingLink {
            receiver: self.identity.id().clone(),
            relay: self.settings.relay.clone(),
            direct: self.settings.addresses.clone(),
            secret: self.offers.secret.clone(),
        };
        let reachable = link.relay.is_some() || !link.direct.is_empty();
        Offer {
            code: self.offers.code().filter(|_| !locked).cloned(),
            site: self.settings.relay.as_ref().map(RelayAddress::site),
            url: reachable.then(|| link.to_url()),
            problem: match self.relay_state {
                _ if locked => Some(OfferProblem::Locked),
                RelayState::Connecting => Some(OfferProblem::Connecting),
                RelayState::None | RelayState::Online => None,
                _ => Some(OfferProblem::Offline),
            },
        }
    }

    /// The question on the screen.
    pub fn prompt(&self) -> Option<Prompt> {
        let prompt = self.prompt.as_ref()?;
        let (name, kind) = self.introduction(&prompt.waiting.device);
        Some(Prompt {
            id: prompt.waiting.id,
            device: prompt.waiting.device.clone(),
            name,
            kind,
            method: prompt.method,
            number: (prompt.method == ApprovalMethod::Number).then(|| prompt.number.clone()),
            expires_at: prompt.until,
            waiting: self.queue.len(),
        })
    }

    /// How the connection to the relay stands.
    pub fn relay_state(&self) -> RelayState {
        self.relay_state
    }

    /// The rules in force.
    pub fn policy(&self) -> Policy {
        self.settings.policy
    }

    /// What to advertise on the local network. It changes with each
    /// [`ReceiverEvent::Offer`].
    pub fn advertisement(&self) -> Advertisement {
        Advertisement {
            id: self.identity.id().clone(),
            name: self.profile.hello().name,
            fingerprint: self.identity.public().fingerprint(),
            modes: self.profile.caps.modes.clone(),
            relay: self.settings.relay.clone(),
            public_half: self.offer().code.map(|code| code.public_half().to_owned()),
        }
    }

    /// The paired devices.
    pub fn devices(&self) -> Vec<PairedDevice> {
        let connected = |id: &DeviceId| {
            self.channels
                .iter()
                .any(|c| c.secure.peer == *id && !c.fresh && c.lost_at.is_none())
        };
        let paired = self.stored.paired.iter().map(|device| {
            let id = device.keys.id();
            PairedDevice {
                connected: connected(&id),
                id,
                name: device.name.clone(),
                kind: device.kind.clone(),
                paired_at: device.paired_at,
                last_seen_at: device.last_seen_at,
            }
        });
        paired.collect()
    }

    /// Deletes a pairing, disconnects the device and ends its cast. `false` when there
    /// is no such device.
    pub fn forget_device(&mut self, now: Millis, id: &DeviceId) -> bool {
        let known = self
            .stored
            .paired
            .iter()
            .any(|device| device.keys.id() == *id);
        if known {
            if self.stage.owner() == Some(id) {
                let over = self.stage.end(CloseReason::Receiver);
                self.session_over(now, over, false);
            }
            self.forget(id);
            self.after(now);
        }
        known
    }

    /// Answers a prompt. Without `remember`, the policy decides. `false` when that
    /// prompt is not on the screen.
    pub fn answer(&mut self, now: Millis, id: u64, allow: bool, remember: Option<bool>) -> bool {
        let Some(prompt) = self
            .prompt
            .as_ref()
            .filter(|prompt| prompt.waiting.id == id)
        else {
            return false;
        };
        if allow {
            let device = prompt.waiting.device.clone();
            self.accept(
                now,
                &device,
                remember.unwrap_or(self.settings.policy.remember),
            );
        } else {
            self.turn_down(now, DenyReason::Declined);
        }
        self.after(now);
        true
    }

    /// Changes the rules. Senders that wait are let in or refused if the new rules
    /// say so.
    pub fn set_policy(&mut self, now: Millis, policy: Policy) {
        let rotates = policy.rotate_code && !self.settings.policy.rotate_code;
        self.settings.policy = policy;
        if rotates && now >= self.offers.made_at + OFFER_AGE {
            self.replace_offer(now);
        }
        if policy.approval != Approval::Onscreen {
            for device in self.waiting_devices() {
                match policy.approval {
                    Approval::Open => self.accept(now, &device, false),
                    _ => self.deny(now, &device, DenyReason::Policy),
                }
            }
        }
        self.after(now);
    }

    /// Changes the relay.
    pub fn set_relay(&mut self, now: Millis, relay: Option<RelayAddress>) {
        if relay != self.settings.relay || self.relay.as_ref().is_some_and(RelayClient::is_stopped)
        {
            if let Some(old) = &mut self.relay {
                old.disconnect();
            }
            self.drain_relay(now);
            self.relay_lost(now);
            self.settings.relay = relay;
            self.offers.forget_relay();
            self.stored.code = None;
            self.dirty = true;
            self.start_relay(now);
            self.replace_offer(now);
            self.after(now);
        }
    }

    /// Changes the display name, and tells everybody who has been told the old one.
    pub fn set_name(&mut self, now: Millis, name: &str) {
        let before = self.profile.hello();
        self.profile.name = name.to_owned();
        let hello = self.profile.hello();
        if hello != before {
            for at in 0..self.channels.len() {
                if self.channels[at].greeted {
                    self.say(at, None, None, &Body::Hello(hello.clone()));
                }
            }
        }
        self.after(now);
    }

    /// Changes what the receiver can do, and tells its senders.
    pub fn set_caps(&mut self, now: Millis, caps: Caps) {
        if self.profile.caps != caps {
            self.profile.caps = caps;
            for at in self.accepted_channels() {
                self.say(at, None, None, &Body::Caps(self.profile.caps.clone()));
            }
            self.after(now);
        }
    }

    /// Changes the direct addresses in the link.
    pub fn set_addresses(&mut self, now: Millis, addresses: Vec<String>) {
        self.settings.addresses = addresses;
        self.after(now);
    }

    /// Switches typed codes on or off.
    pub fn set_typed_codes(&mut self, now: Millis, enabled: bool) {
        self.settings.typed_codes = enabled;
        self.offers.set_enabled(now, enabled, self.is_online());
        self.after(now);
    }

    /// A key press or touch has reached the receiver. From now on it may ask with
    /// buttons.
    pub fn input(&mut self) {
        self.input_seen = true;
    }

    /// Replaces the code and the link now. Whoever has used the old ones and has not
    /// asked for anything yet needs the new ones too.
    pub fn rotate(&mut self, now: Millis) {
        self.replace_offer(now);
        self.valid_from = self.offers.serial;
        for channel in &mut self.channels {
            if channel.silent_until.is_some() {
                channel.silent_until = Some(now);
            }
        }
        self.expire_silent(now);
        self.after(now);
    }

    /// Allows typed codes again after too many wrong ones.
    pub fn reset_guesses(&mut self, now: Millis) {
        self.stored.budget = crate::pairing::Budget::full();
        self.dirty = true;
        self.after(now);
    }

    /// The wall clock was set, for example by NTP after the start.
    pub fn set_wall_clock(&mut self, now: Millis, wall_clock: u64) {
        self.clock = (now, wall_clock);
    }

    /// The network is back, or the device has woken up: connect now instead of when the
    /// back-off says, and find out whether what looks connected still is.
    pub fn hurry(&mut self, now: Millis) {
        // Two devices with the same keys would throw each other out all the faster.
        if self.relay_state != RelayState::Replaced
            && let Some(relay) = &mut self.relay
        {
            relay.hurry(now, WAKING_PATIENCE);
        }
        self.after(now);
    }

    /// Ends the cast, because someone on the receiver or its local API wants that.
    pub fn end_session(&mut self, now: Millis) {
        let owner = self.stage.owner().cloned();
        let over = self.stage.end(CloseReason::Receiver);
        self.session_over(now, over, false);
        if let Some(owner) = owner {
            self.end_grant(&owner);
        }
        self.after(now);
    }

    /// Someone casts in another way than this protocol, such as AirPlay, and there is
    /// something to see already. From here on it is like any other cast: senders see it in
    /// `status`, can end it, and have to ask before they replace it. The player gets
    /// [`PlayerOrder::Open`] with this receiver as the owner, and later a
    /// [`PlayerOrder::Close`]. `name` is what people see in place of a sender's name.
    ///
    /// Gives `false` when somebody else is casting, whom nobody has asked.
    pub fn other_cast(&mut self, now: Millis, name: &str) -> bool {
        let sid = SessionId::random(&mut self.rng);
        let id = self.identity.id().clone();
        let opened = self.stage.open_other(&id, sid, &clean(name, MAX_NAME));
        let has_opened = opened.is_ok();
        self.session_over(now, opened.ok().flatten(), false);
        self.after(now);
        has_opened
    }

    /// That cast is over, by itself. Nothing happens when there is none.
    pub fn other_cast_over(&mut self, now: Millis) {
        if self.stage.owner() == Some(self.identity.id()) {
            let over = self.stage.end(CloseReason::Ended);
            self.session_over(now, over, false);
            self.after(now);
        }
    }

    /// A page from the local API covers the display, or is gone (section 11).
    pub fn cover(&mut self, now: Millis, covered: bool) {
        self.stage.cover(now, covered);
        self.after(now);
    }

    /// The display was found to be on or off.
    pub fn display(&mut self, now: Millis, on: bool) {
        self.stage.display(on);
        self.after(now);
    }

    /// Asks the relay for ICE servers. [`ReceiverEvent::IceServers`] comes within two
    /// seconds, and is empty when there are none.
    pub fn fetch_ice_servers(&mut self, now: Millis) {
        match &mut self.relay {
            Some(relay) => relay.fetch_ice_servers(now),
            None => self.event(ReceiverEvent::IceServers(IceServers::default())),
        }
        self.after(now);
    }

    /// Says goodbye to every sender and closes every socket.
    pub fn shut_down(&mut self, now: Millis) {
        for at in 0..self.channels.len() {
            self.say(
                at,
                None,
                None,
                &Body::Bye {
                    reason: ByeReason::Shutdown,
                },
            );
        }
        self.channels.clear();
        self.exchanges.clear();
        self.handshakes.clear();
        self.queue.clear();
        self.prompt = None;
        for direct in std::mem::take(&mut self.direct) {
            self.out.push_back(ReceiverOutput::Close {
                socket: direct.socket,
                code: 1001,
            });
        }
        if let Some(relay) = &mut self.relay {
            relay.disconnect();
        }
        self.drain_relay(now);
        self.store(now);
    }

    // ------------------------------------------------------------ what the player says

    /// The media player reports what it is doing.
    pub fn player(&mut self, now: Millis, update: PlayerUpdate) {
        self.stage.report(now, update);
        self.after(now);
    }

    /// Media data is coming in. Say so about once a second while loading or
    /// buffering, or the cast fails after 30 seconds.
    pub fn player_data(&mut self, now: Millis) {
        self.stage.data(now);
    }

    /// The volume was changed on the receiver itself.
    pub fn volume_changed(&mut self, now: Millis, volume: Volume) {
        self.stage.volume_is(volume);
        self.after(now);
    }

    /// The answer to the [`PlayerOrder::RtcOffer`] with this `generation`.
    pub fn rtc_answer(&mut self, now: Millis, generation: u64, sdp: String) {
        if let Some(offer) = self
            .pending_offer
            .take_if(|offer| offer.description.1 == generation)
        {
            self.stage.answered(&sdp);
            let sid = offer.description.0;
            let answer = Body::RtcAnswer(RtcDescription {
                sid,
                generation,
                sdp,
            });
            if let Some(at) = self.find(&offer.channel) {
                self.say(at, None, offer.re, &answer);
            }
        }
        self.after(now);
    }

    /// The player cannot answer an offer.
    pub fn rtc_refuse(&mut self, now: Millis, generation: u64, message: &str) {
        if let Some(offer) = self
            .pending_offer
            .take_if(|offer| offer.description.1 == generation)
        {
            self.refuse_offer(offer, Refusal::new(ErrorCode::RtcFailed, message));
        }
        self.after(now);
    }

    /// A candidate of the receiver, for the offer with this `generation`. Empty when
    /// there are no more.
    pub fn rtc_ice(
        &mut self,
        now: Millis,
        generation: u64,
        candidate: String,
        mid: Option<String>,
        mline: Option<u64>,
    ) {
        let sid = self
            .stage
            .generation()
            .filter(|(_, current)| *current == generation);
        if let Some((sid, _)) = sid {
            let ice = Body::RtcIce(RtcIce {
                sid: sid.clone(),
                generation,
                candidate,
                mid,
                mline,
            });
            if let Some(at) = self
                .rtc_channel
                .as_ref()
                .and_then(|channel| self.find(channel))
            {
                self.say(at, None, None, &ice);
            }
        }
        self.after(now);
    }

    /// The media connection of a mirror or a file cast has come up or gone down.
    pub fn rtc_connected(&mut self, now: Millis, up: bool) {
        self.stage.rtc_connected(now, up);
        self.after(now);
    }

    // ------------------------------------------------------------ what happened

    /// A sender has connected to the receiver's own port. Gives the name to use for
    /// its socket.
    pub fn accept_direct(&mut self, now: Millis) -> SocketId {
        let socket = SocketId(self.next_direct);
        self.next_direct += 2;
        if self.direct.len() >= MAX_DIRECT {
            let used =
                |socket: SocketId| self.channels.iter().any(|channel| channel.socket == socket);
            let idle = self.direct.iter().filter(|direct| !used(direct.socket));
            let oldest = idle
                .min_by_key(|direct| direct.heard_at)
                .map(|direct| direct.socket);
            self.close_direct(now, oldest.unwrap_or(socket), close::TOO_MANY);
            if oldest.is_none() {
                return socket;
            }
        }
        self.direct.push(DirectSocket {
            socket,
            heard_at: now,
        });
        socket
    }

    /// The socket to the relay is open.
    pub fn opened(&mut self, now: Millis, socket: SocketId) {
        if let Some(relay) = &mut self.relay {
            relay.opened(now, socket);
        }
        self.after(now);
    }

    /// A socket has delivered a frame.
    pub fn frame(&mut self, now: Millis, socket: SocketId, frame: Frame) {
        if let Some(direct) = self
            .direct
            .iter_mut()
            .find(|direct| direct.socket == socket)
        {
            direct.heard_at = now;
            match frame {
                Frame::Text(text) if text == "ping" => {
                    self.out.push_back(ReceiverOutput::Send {
                        socket,
                        frame: Frame::pong(),
                    });
                }
                Frame::Text(_) => self.close_direct(now, socket, close::BAD_REQUEST),
                Frame::Binary(bytes) => match Envelope::decode(&bytes) {
                    Ok(envelope) => self.envelope(now, socket, &envelope),
                    Err(EnvelopeError::TooLarge) => {
                        self.close_direct(now, socket, close::TOO_LARGE)
                    }
                    Err(_) => self.close_direct(now, socket, close::BAD_REQUEST),
                },
            }
        } else if let Some(relay) = &mut self.relay {
            relay.frame(now, socket, frame);
        }
        self.after(now);
    }

    /// A socket has closed, or could not be opened. `code` is the close code, if
    /// there was one.
    pub fn closed(&mut self, now: Millis, socket: SocketId, code: Option<u16>) {
        if self.is_direct(socket) {
            self.direct.retain(|direct| direct.socket != socket);
            self.socket_lost(now, socket);
        } else if let Some(relay) = &mut self.relay {
            relay.closed(now, socket, code);
        }
        self.after(now);
    }

    /// An HTTP request has its answer, or failed without one.
    pub fn http_done(&mut self, now: Millis, id: u64, response: Option<HttpResponse>) {
        if let Some(relay) = &mut self.relay {
            relay.http_done(now, id, response);
        }
        self.after(now);
    }

    /// The next thing to do. Drain it after every call.
    pub fn poll(&mut self) -> Option<ReceiverOutput> {
        self.out.pop_front()
    }

    // ------------------------------------------------------------ time

    /// Does what is due. Call it when [`Receiver::deadline`] has come.
    pub fn tick(&mut self, now: Millis) {
        if let Some(relay) = &mut self.relay {
            relay.tick(now);
        }
        self.drain_relay(now);

        let over = self.stage.tick(now);
        self.session_over(now, over, false);
        if self.settings.policy.rotate_code && now >= self.offers.made_at + OFFER_AGE {
            self.replace_offer(now);
        }
        if self.stored.budget.next_refill().is_some_and(|at| at <= now) {
            self.stored.budget.refill(now);
            self.dirty = true;
        }
        self.exchanges.retain(|exchange| exchange.until > now);
        self.handshakes.retain(|pending| pending.until > now);
        self.hinted.retain(|_, at| *at + HINT_EVERY > now);

        let silent = self
            .direct
            .iter()
            .filter(|direct| direct.heard_at + DIRECT_SILENCE <= now);
        for socket in silent.map(|direct| direct.socket).collect::<Vec<_>>() {
            self.close_direct(now, socket, close::TIMED_OUT);
        }
        self.expire_silent(now);
        while let Some(at) = self
            .channels
            .iter()
            .position(|channel| channel.is_dead(now))
        {
            self.drop_channel(now, at);
        }
        if self
            .prompt
            .as_ref()
            .is_some_and(|prompt| prompt.until <= now)
        {
            self.turn_down(now, DenyReason::Timeout);
        }
        let idle = self
            .guests
            .iter()
            .filter(|guest| guest.idle_since.is_some_and(|at| at + GUEST_IDLE <= now));
        for device in idle.map(|guest| guest.keys.id()).collect::<Vec<_>>() {
            self.end_grant(&device);
        }
        self.after(now);
    }

    /// When [`Receiver::tick`] is due.
    pub fn deadline(&self) -> Option<Millis> {
        let rotate = self
            .settings
            .policy
            .rotate_code
            .then_some(self.offers.made_at + OFFER_AGE);
        let next_prompt =
            (self.prompt.is_none() && !self.queue.is_empty()).then_some(self.quiet_until);
        let playing = self.published.0.state == PlaybackState::Playing;
        let once = [
            self.relay.as_ref().and_then(RelayClient::deadline),
            self.stage.deadline(),
            rotate,
            self.offers.deadline(self.is_online()),
            // Past that, nothing is waited for, and it would be due for ever.
            self.offers
                .settles_at()
                .filter(|_| self.shown.as_ref() != Some(&self.offer())),
            self.stored.budget.next_refill(),
            self.prompt.as_ref().map(|prompt| prompt.until),
            next_prompt,
            playing.then_some(self.published.1 + STATUS_EVERY),
            self.status_due,
        ];
        let channels = self.channels.iter().flat_map(|channel| {
            [
                channel.half_open_until,
                channel.silent_until,
                channel.probe_by,
                channel.lost_at.map(|at| at + CHANNEL_KEPT),
            ]
        });
        let guests = self
            .guests
            .iter()
            .filter_map(|guest| guest.idle_since)
            .map(|at| at + GUEST_IDLE);
        once.into_iter()
            .chain(channels)
            .flatten()
            .chain(guests)
            .chain(self.exchanges.iter().map(|exchange| exchange.until))
            .chain(self.handshakes.iter().map(|pending| pending.until))
            .chain(
                self.direct
                    .iter()
                    .map(|direct| direct.heard_at + DIRECT_SILENCE),
            )
            .min()
    }

    fn wall_clock(&self, now: Millis) -> u64 {
        self.clock.1 + now.saturating_sub(self.clock.0)
    }

    /// The end of every call: what follows from what has changed.
    fn after(&mut self, now: Millis) {
        self.drain_relay(now);
        self.ask_next(now);
        for guest in &mut self.guests {
            let casts = self
                .stage
                .owner()
                .is_some_and(|owner| *owner == guest.keys.id());
            guest.idle_since = if casts {
                None
            } else {
                guest.idle_since.or(Some(now))
            };
        }
        if let Some(relay) = &mut self.relay {
            self.offers.register(now, relay);
        }
        self.give_orders();
        self.publish(now);
        let offer = self.offer();
        let settling =
            offer.problem.is_none() && self.offers.settles_at().is_some_and(|at| now < at);
        if self.shown.as_ref() != Some(&offer) && !settling {
            self.shown = Some(offer.clone());
            self.event(ReceiverEvent::Offer(offer));
        }
        if self.dirty {
            self.store(now);
        }
        self.drain_relay(now);
    }

    fn give_orders(&mut self) {
        while let Some(order) = self.stage.orders.pop_front() {
            self.event(ReceiverEvent::Player(order));
        }
    }

    fn event(&mut self, event: ReceiverEvent) {
        self.out.push_back(ReceiverOutput::Event(event));
    }

    fn store(&mut self, now: Millis) {
        self.dirty = false;
        let relay = self.settings.relay.as_ref().map(ToString::to_string);
        self.stored.code = relay.zip(self.offers.registered.clone());
        self.out.push_back(ReceiverOutput::Store(
            self.stored.encode(now, self.wall_clock(now)),
        ));
    }

    /// Sends `status` to every accepted sender when something in it has changed, and
    /// now and then while something plays.
    fn publish(&mut self, now: Millis) {
        let status = self.stage.status(now);
        let (last, at) = &self.published;
        let elapsed = now.saturating_sub(*at);
        let position = |status: &Status| status.media.as_ref().map_or(0, |media| media.position);
        let moves = last.state == PlaybackState::Playing && self.stage.is_moving();
        let end = status
            .media
            .as_ref()
            .and_then(|media| media.duration)
            .unwrap_or(Millis::MAX);
        let expected = if moves {
            position(last).saturating_add(elapsed).min(end)
        } else {
            position(last)
        };
        let jumped = position(&status).abs_diff(expected) > if moves { POSITION_SLACK } else { 0 };
        let same = {
            let mut last = last.clone();
            if let (Some(last), Some(new)) = (&mut last.media, &status.media) {
                last.position = new.position;
            }
            last == Status {
                rev: last.rev,
                ..status.clone()
            }
        };
        let overdue = status.state == PlaybackState::Playing && elapsed >= STATUS_EVERY;
        let changed = !same || jumped;
        // Section 10.5: four a second at most, and never without the last one.
        self.status_due = (changed && elapsed < STATUS_PAUSE).then_some(*at + STATUS_PAUSE);
        if !overdue && (!changed || self.status_due.is_some()) {
            return;
        }
        self.rev += 1;
        let status = Status {
            rev: self.rev,
            ..status
        };
        self.published = (status.clone(), now);
        for at in self.accepted_channels() {
            self.say_status(at, None, &status);
        }
        self.event(ReceiverEvent::Status(status));
    }

    // ------------------------------------------------------------ sockets

    fn is_direct(&self, socket: SocketId) -> bool {
        self.direct.iter().any(|direct| direct.socket == socket)
    }

    fn close_direct(&mut self, now: Millis, socket: SocketId, code: u16) {
        self.direct.retain(|direct| direct.socket != socket);
        self.out.push_back(ReceiverOutput::Close { socket, code });
        self.socket_lost(now, socket);
    }

    fn socket_lost(&mut self, now: Millis, socket: SocketId) {
        for channel in self
            .channels
            .iter_mut()
            .filter(|channel| channel.socket == socket)
        {
            channel.lost_at.get_or_insert(now);
        }
    }

    fn is_online(&self) -> bool {
        self.relay
            .as_ref()
            .is_some_and(|relay| relay.online().is_some())
    }

    fn relay_is(&mut self, state: RelayState) {
        if self.relay_state != state {
            self.relay_state = state;
            self.event(ReceiverEvent::Relay(state));
        }
    }

    fn drain_relay(&mut self, now: Millis) {
        while let Some(output) = self.relay.as_mut().and_then(RelayClient::poll) {
            match output {
                RelayOutput::Event(event) => self.relay_event(now, event),
                output => self.out.extend(plain_output(output)),
            }
        }
    }

    fn relay_event(&mut self, now: Millis, event: RelayEvent) {
        match event {
            RelayEvent::Online { peers, .. } => {
                self.relay_is(RelayState::Online);
                self.offers.signed_in(now);
                self.relay_back(now, &peers);
            }
            RelayEvent::Offline { code } => {
                self.relay_lost(now);
                self.offers.make_local_code();
                self.relay_is(match code {
                    Some(close::REPLACED) => RelayState::Replaced,
                    _ => RelayState::Offline,
                });
            }
            RelayEvent::Stopped(reason) => {
                self.relay_lost(now);
                self.offers.make_local_code();
                self.relay_is(RelayState::Refused(reason));
            }
            RelayEvent::Peer { id, online } => {
                let socket = self.relay.as_ref().and_then(RelayClient::online);
                for channel in self
                    .channels
                    .iter_mut()
                    .filter(|c| c.secure.peer == id && c.is_relayed())
                {
                    match socket {
                        Some(socket) if online => {
                            channel.socket = socket;
                            channel.lost_at = None;
                        }
                        _ => {
                            channel.lost_at.get_or_insert(now);
                        }
                    }
                }
            }
            RelayEvent::Envelope(envelope) => {
                if let Some(socket) = self.relay.as_ref().and_then(RelayClient::online) {
                    self.envelope(now, socket, &envelope);
                }
            }
            RelayEvent::Refused(_) => {}
            RelayEvent::Token(token) => self.event(ReceiverEvent::Token(token)),
            RelayEvent::Code(answer) => self.dirty |= self.offers.answered(now, answer),
            RelayEvent::IceServers(servers) => self.event(ReceiverEvent::IceServers(servers)),
        }
    }

    fn relayed_channels(&self) -> Vec<usize> {
        (0..self.channels.len())
            .filter(|at| self.channels[*at].is_relayed())
            .collect()
    }

    fn relay_lost(&mut self, now: Millis) {
        for at in self.relayed_channels() {
            self.channels[at].lost_at.get_or_insert(now);
        }
    }

    /// The receiver has signed in again (section 9.5).
    fn relay_back(&mut self, now: Millis, peers: &[DeviceId]) {
        let Some(socket) = self.relay.as_ref().and_then(RelayClient::online) else {
            return;
        };
        for at in self.relayed_channels() {
            if peers.contains(&self.channels[at].secure.peer) {
                self.channels[at].socket = socket;
                self.channels[at].lost_at = None;
                self.say_standing(now, at);
                if self.channels[at].standing == Standing::Accepted {
                    let status = self.status(now);
                    self.say_status(at, None, &status);
                }
            }
        }
    }

    fn dispatch(&mut self, socket: SocketId, envelope: &Envelope) {
        if self.is_direct(socket) {
            if let Ok(bytes) = envelope.encode() {
                self.out.push_back(ReceiverOutput::Send {
                    socket,
                    frame: Frame::Binary(bytes),
                });
            }
        } else if let Some(relay) = &mut self.relay
            && relay.online() == Some(socket)
        {
            relay.send(envelope);
            // Whatever else is waiting goes out as well, and in its turn.
            while let Some(output) = relay.poll_io() {
                self.out.extend(plain_output(output));
            }
        }
    }

    fn send_to(
        &mut self,
        socket: SocketId,
        to: &DeviceId,
        kind: &str,
        ch: ChannelId,
        body: Vec<u8>,
    ) {
        self.dispatch(socket, &envelope(self.identity.id(), to, kind, 0, ch, body));
    }

    fn hint(&mut self, socket: SocketId, to: &DeviceId, ch: ChannelId, hint: Hint) {
        self.send_to(socket, to, kind::BYE, ch, hint.encode());
    }

    /// A hint that a stranger can provoke, and so gets once a second at most.
    fn hint_seldom(
        &mut self,
        now: Millis,
        socket: SocketId,
        to: &DeviceId,
        ch: ChannelId,
        reason: HintReason,
    ) {
        self.hinted.retain(|_, at| *at + HINT_EVERY > now);
        if self.hinted.len() < 1024 && !self.hinted.contains_key(to) {
            self.hinted.insert(to.clone(), now);
            self.hint(socket, to, ch, Hint::new(reason));
        }
    }

    fn envelope(&mut self, now: Millis, socket: SocketId, envelope: &Envelope) {
        let me = self.identity.id();
        let (Ok(from), Some(ch)) = (DeviceId::parse(&envelope.from), envelope.ch) else {
            return;
        };
        if envelope.to != me.as_str() || from == *me {
            return;
        }
        if envelope.v != VERSION && envelope.kind != kind::BYE {
            return self.hint_seldom(now, socket, &from, ch, HintReason::Unsupported);
        }
        match envelope.kind.as_str() {
            kind::PAKE_A => self.pake_a(now, socket, from, ch, &envelope.body),
            kind::HS_1 => self.hs_1(now, socket, from, ch, &envelope.body),
            kind::HS_3 => self.hs_3(now, socket, from, ch, &envelope.body),
            kind::MSG => self.msg(now, socket, from, ch, envelope),
            kind::BYE => self.channel_hint(now, &(from, ch)),
            _ => {}
        }
    }

    // ------------------------------------------------------------ messages

    /// Answers a request. Nothing for a message that wants no answer.
    fn reply(&mut self, key: &ChannelKey, to: &RawMessage, body: Body) {
        if to.id.is_some()
            && let Some(at) = self.find(key)
        {
            self.say(at, None, to.id, &body);
        }
    }

    fn read(&mut self, now: Millis, key: &ChannelKey, message: &RawMessage, body: Body) {
        let Some(at) = self.find(key) else { return };
        let accepted = self.channels[at].standing == Standing::Accepted;
        match body {
            Body::Hello(hello) => return self.hello(now, key, message, hello),
            Body::Ping => return self.reply(key, message, Body::Ok),
            Body::Bye { .. } => return self.drop_channel(now, at),
            Body::PairAnswer { number } => return self.number(now, key, message, &number),
            // Answers to a `ping`, which have done their work by arriving.
            Body::Ok | Body::Error(_) => return,
            Body::Caps(_) => return self.reply(key, message, Body::Ok),
            _ if !accepted => {
                let refusal =
                    Refusal::new(ErrorCode::NotApproved, "this device has not been accepted");
                return self.reply(key, message, Body::Error(refusal));
            }
            Body::StatusGet => {
                let status = self.status(now);
                return self.say_status(at, message.id, &status);
            }
            Body::PairForget => {
                self.reply(key, message, Body::Ok);
                if self.stage.owner() == Some(&key.0) {
                    let over = self.stage.end(CloseReason::Done);
                    self.session_over(now, over, true);
                }
                return self.forget(&key.0);
            }
            Body::RtcOffer(offer) => return self.rtc_offer(now, key, message, offer),
            _ => {}
        }

        let owner = self.stage.owner().cloned();
        let mut over = None;
        let caps = &self.profile.caps;
        let name = &self.channels[at].name;
        let result = match body {
            Body::SessionOpen(open) => self
                .stage
                .open(now, &key.0, name, open, caps)
                .map(|replaced| over = replaced),
            Body::SessionClose { sid, .. } => {
                self.stage.close(&key.0, &sid).map(|ended| over = ended)
            }
            Body::Stop { sid } => self.stage.stop(sid.as_ref()).map(|ended| over = ended),
            Body::MediaLoad(load) => self.stage.load(now, &key.0, load, caps),
            Body::Play { sid } => self.stage.play(sid.as_ref(), true),
            Body::Pause { sid } => self.stage.play(sid.as_ref(), false),
            Body::Seek { position, sid } => self.stage.seek(sid.as_ref(), position),
            Body::Volume { level, muted } => self.stage.set_volume(level, muted, caps),
            Body::RtcIce(ice) => self.stage.ice(&key.0, ice),
            _ => Err(Refusal::new(
                ErrorCode::Unsupported,
                "this receiver does not know that request",
            )),
        };
        self.reply(
            key,
            message,
            match result {
                Ok(()) => Body::Ok,
                Err(refusal) => Body::Error(refusal),
            },
        );
        // Its owner needs no news of what it asked for itself.
        self.session_over(now, over, owner.as_ref() == Some(&key.0));
    }

    fn rtc_offer(
        &mut self,
        now: Millis,
        key: &ChannelKey,
        message: &RawMessage,
        offer: RtcDescription,
    ) {
        let description = (offer.sid.clone(), offer.generation);
        if let Err(refusal) = self.stage.offer(now, &key.0, offer) {
            return self.reply(key, message, Body::Error(refusal));
        }
        if let Some(old) = self.pending_offer.take() {
            self.refuse_offer(
                old,
                Refusal::new(ErrorCode::RtcFailed, "a newer offer has come"),
            );
        }
        self.rtc_channel = Some(key.clone());
        self.pending_offer = Some(PendingOffer {
            channel: key.clone(),
            re: message.id,
            description,
        });
    }

    fn refuse_offer(&mut self, offer: PendingOffer, refusal: Refusal) {
        if let (Some(at), Some(_)) = (self.find(&offer.channel), offer.re) {
            self.say(at, None, offer.re, &Body::Error(refusal));
        }
    }

    /// What follows from the end of a session. `asked` is whether its owner ended it.
    fn session_over(&mut self, now: Millis, over: Option<Over>, asked: bool) {
        let Some(over) = over else { return };
        if let Some(offer) = self.pending_offer.take() {
            self.refuse_offer(
                offer,
                Refusal::new(ErrorCode::NoSession, "the session has ended"),
            );
        }
        self.rtc_channel = None;
        if !asked {
            let news = Body::SessionClose {
                sid: over.sid,
                reason: over.reason,
            };
            for at in self.accepted_channels() {
                if self.channels[at].secure.peer == over.owner {
                    self.say(at, None, None, &news);
                }
            }
        }
        if self.settings.policy.rotate_code && self.stage.owner() != Some(&over.owner) {
            self.replace_offer(now);
        }
    }
}

impl Channel {
    /// The relay client names its sockets with even numbers.
    fn is_relayed(&self) -> bool {
        self.socket.0.is_multiple_of(2)
    }

    fn is_dead(&self, now: Millis) -> bool {
        let due = |at: Option<Millis>| at.is_some_and(|at| at <= now);
        due(self.half_open_until)
            || due(self.silent_until)
            || due(self.probe_by)
            || due(self.lost_at.map(|at| at + CHANNEL_KEPT))
    }
}

impl fmt::Debug for Receiver {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "Receiver({}, {} channels)",
            self.identity.id(),
            self.channels.len()
        )
    }
}
