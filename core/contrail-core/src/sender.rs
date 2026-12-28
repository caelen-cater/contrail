//! [`SenderLink`]: one sender talking to one receiver.
//!
//! It finds a way to the receiver (directly, through the relay, or whichever answers
//! first), pairs or recognises it, and keeps one encrypted channel going for as long
//! as the link lives. PROTOCOL.md sections 6 and 8 to 11, from the sender's side.

use core::fmt;
use std::collections::VecDeque;

use crate::{
    Millis,
    address::{direct_address, direct_url},
    api::{HttpResponse, IceServers},
    channel::{SecureChannel, envelope},
    cpace::{self, Initiator},
    envelope::{Envelope, HandshakeBody, Hint, HintReason, PakeBody, VERSION, kind},
    identity::{Identity, PeerKeys, check_payload},
    ids::{ChannelId, DeviceId, SessionId},
    message::{
        Body, ByeReason, Caps, DenyReason, ErrorCode, Hello, PairState, PlaybackState, Profile,
        RawMessage, Refusal, RtcIce, Status,
    },
    noise::{Handshake, Local, NoiseError, Pattern, Transport, prologue},
    pairing::{Pairing, Psk, TypedCode},
    relay::{RelayClient, RelayEvent, RelayOutput, Role, close},
    rng::Rng,
    text::{MAX_NAME, MAX_TITLE, clean},
};

mod types;

pub use crate::relay::{Frame, SocketId, Token};
pub use types::{CommandError, Failure, Path, Phase, SenderEvent, SenderOutput, Target};

/// How much later than the direct address the relay is tried.
const HEAD_START: Millis = 300;
const HANDSHAKE_TIMEOUT: Millis = 10_000;
const REQUEST_TIMEOUT: Millis = 10_000;
/// How long the receiver has to answer a `hello` on a channel that may be gone.
const PROBE_TIMEOUT: Millis = 5_000;
/// How long a channel outlives its socket.
const CHANNEL_KEPT: Millis = 60_000;
/// How long a first contact may take to reach the receiver at all.
const FIRST_CONTACT: Millis = 20_000;
/// The same, once the relay has said that the receiver is not there. Somebody is waiting
/// who has just typed a code, and a receiver that restarts is back by then.
const FIRST_CONTACT_OFFLINE: Millis = 5_000;
const RETRY_SOON: Millis = 1_000;
const HINT_PAUSE: Millis = 1_100;
/// How long to wait for news while something is playing. It comes every 10 seconds.
const PLAYING_SILENCE: Millis = 15_000;
/// The same while waiting for approval. A prompt is answered or over within 60 seconds.
const WAITING_SILENCE: Millis = 65_000;
/// How long the relay has to contradict a direct address that turned this device away.
const SECOND_OPINION: Millis = 10_000;
/// How long a socket has to show that it is alive after the device woke up.
const WAKING_PATIENCE: Millis = 3_000;
/// How long to leave a receiver alone that has just said that it is closing.
const SHUTDOWN_PAUSE: Millis = 3_000;
const OPEN_TIMEOUT: Millis = 15_000;
const PING_EVERY: Millis = 25_000;
const PONG_TIMEOUT: Millis = 10_000;
const FIRST_BACKOFF: Millis = 500;
const LAST_BACKOFF: Millis = 30_000;
/// How many handshakes in a row may go unanswered.
const HANDSHAKE_TRIES: u32 = 3;
const HELD_CANDIDATES: usize = 256;

enum Credential {
    Qr(Psk),
    Code(TypedCode),
    /// The receiver's keys are stored.
    Keys,
}

struct DirectSocket {
    socket: SocketId,
    address: String,
    open: bool,
    /// Until it is open: when to give up. Then: when to send the next `ping`.
    at: Millis,
    pong_by: Option<Millis>,
}

struct Attempt {
    ch: ChannelId,
    socket: SocketId,
    until: Millis,
    step: Step,
    /// Another path won. This one is only finished to be closed properly.
    lost_race: bool,
}

enum Step {
    /// `pake.a` is sent.
    Pake(Initiator),
    /// `hs.1` is sent.
    Handshake(Pattern, Handshake),
}

struct Channel {
    secure: SecureChannel,
    /// Nothing while there is no way to the receiver.
    socket: Option<SocketId>,
    lost_at: Millis,
    /// The `id` of a `hello` without an answer, and when it is overdue.
    probe: Option<(u64, Millis)>,
    /// When to send `hello` because the relay could not deliver something.
    resync_at: Option<Millis>,
    heard: bool,
    heard_at: Millis,
    /// Whether the last `status` said so.
    playing: bool,
    accepted: bool,
    caps_sent: bool,
    rev: u64,
    /// The name of this device in the last `hello`.
    introduced_as: String,
}

struct Command {
    id: u64,
    body: Body,
    until: Millis,
    /// The `id` it was sent with.
    sent: Option<u64>,
}

impl Command {
    /// Sends it again when there is a way, if doing it twice is the same as once.
    fn repeat(&mut self) {
        let is_harmless = match &self.body {
            Body::Play { .. }
            | Body::Pause { .. }
            | Body::Seek { .. }
            | Body::Volume { .. }
            | Body::SessionOpen(_)
            | Body::SessionClose { .. }
            | Body::StatusGet => true,
            // Without a name it might hit whatever came on in the meantime.
            Body::Stop { sid } => sid.is_some(),
            _ => false,
        };
        if is_harmless {
            self.sent = None;
        }
    }
}

struct Offer {
    sid: SessionId,
    generation: u64,
    answered: bool,
    held: Vec<RtcIce>,
}

/// The engine. See the [module](self).
pub struct SenderLink {
    identity: Identity,
    profile: Profile,
    rng: Rng,
    receiver: DeviceId,
    credential: Credential,
    paired: bool,
    /// The receiver's keys, stored or from this link's first handshake.
    keys: Option<PeerKeys>,
    pairing: Option<Pairing>,

    relay: Option<RelayClient>,
    receiver_online: Option<bool>,
    addresses: Vec<String>,
    direct: Vec<DirectSocket>,
    next_direct: u32,
    direct_backoff: Millis,
    direct_at: Option<Millis>,

    attempts: Vec<Attempt>,
    unanswered: u32,
    /// No new handshake before this time.
    hold_until: Millis,
    /// When to give up on a first contact.
    first_by: Option<Millis>,
    /// Set once an `hs.1` has tested a typed code. It is never tested again.
    code_spent: bool,
    /// Set once `ik` has been tried in place of an approval that was never seen.
    tried_keys: bool,
    /// What a direct address said, and until when the relay may show that it was not
    /// the receiver.
    turned_away: Option<(Hint, Millis)>,
    /// Whether `hello` waits for `proceed`.
    held: bool,

    channel: Option<Channel>,
    accepted: Option<bool>,
    approval: Option<PairState>,
    hello: Option<Hello>,
    switched_off: bool,
    path: Option<Path>,
    phase: Phase,

    commands: Vec<Command>,
    next_command: u64,
    offer: Option<Offer>,
    version_hint_at: Option<Millis>,
    out: VecDeque<SenderOutput>,
}

impl SenderLink {
    /// Starts a link. `now` is from the clock that every later call uses.
    pub fn new(identity: Identity, profile: Profile, target: Target, now: Millis) -> Self {
        Self::with_rng(identity, profile, target, now, Rng::system())
    }

    /// [`SenderLink::new`] with a chosen source of randomness.
    pub fn with_rng(
        identity: Identity,
        profile: Profile,
        target: Target,
        now: Millis,
        mut rng: Rng,
    ) -> Self {
        let (receiver, credential, pairing, relay, direct) = match target {
            Target::Link(link) => (
                link.receiver,
                Credential::Qr(Psk::from_link(&link.secret)),
                None,
                link.relay,
                link.direct,
            ),
            Target::Code {
                receiver,
                code,
                relay,
                direct,
            } => (receiver, Credential::Code(code), None, relay, direct),
            Target::Paired { pairing, direct } => {
                let relay = pairing.relay.clone();
                (
                    pairing.receiver.clone(),
                    Credential::Keys,
                    Some(pairing),
                    relay,
                    direct,
                )
            }
        };
        let relay = relay.map(|address| {
            let room = receiver.clone();
            RelayClient::new(
                identity.clone(),
                Role::Sender,
                room,
                address,
                profile.app.clone(),
                rng.fork(),
            )
        });
        let mut link = Self {
            paired: pairing.is_some(),
            keys: pairing.as_ref().map(|pairing| pairing.keys),
            first_by: pairing.is_none().then_some(now + FIRST_CONTACT),
            identity,
            profile,
            rng,
            receiver,
            credential,
            pairing,
            relay,
            receiver_online: None,
            addresses: Vec::new(),
            direct: Vec::new(),
            next_direct: 1,
            direct_backoff: FIRST_BACKOFF,
            direct_at: None,
            attempts: Vec::new(),
            unanswered: 0,
            hold_until: 0,
            code_spent: false,
            tried_keys: false,
            turned_away: None,
            held: false,
            channel: None,
            accepted: None,
            approval: None,
            hello: None,
            switched_off: false,
            path: None,
            phase: Phase::Connecting,
            commands: Vec::new(),
            next_command: 1,
            offer: None,
            version_hint_at: None,
            out: VecDeque::new(),
        };
        link.take_addresses(&direct);
        link.event(SenderEvent::Phase(Phase::Connecting));
        if link.relay.is_none() && link.addresses.is_empty() {
            link.end(Failure::Offline);
        } else {
            link.race(now);
        }
        link.after(now);
        link
    }

    // ------------------------------------------------------------ what the caller asks

    /// The receiver.
    pub fn receiver(&self) -> &DeviceId {
        &self.receiver
    }

    /// What the link is doing.
    pub fn phase(&self) -> Phase {
        self.phase
    }

    /// How messages travel, while they do.
    pub fn path(&self) -> Option<Path> {
        self.channel
            .as_ref()
            .and_then(|channel| channel.socket)
            .and(self.path)
    }

    /// What is stored, or would be, about the receiver.
    pub fn pairing(&self) -> Option<&Pairing> {
        self.pairing.as_ref()
    }

    /// Asks the receiver for something. The outcome comes as an
    /// [`Answer`](SenderEvent::Answer) with the number this returns. While the link
    /// is connecting, the message waits, and fails after 10 seconds. An `RtcIce` has
    /// no outcome unless it cannot be sent.
    ///
    /// `PairForget` deletes the pairing on both sides: [`SenderOutput::Forget`] comes
    /// at once, whatever the receiver answers, and the link ends after the answer.
    pub fn send(&mut self, now: Millis, body: Body) -> u64 {
        let id = self.next_command;
        self.next_command += 1;
        if self.phase == Phase::Ended {
            self.answer(id, Err(CommandError::Ended));
            return id;
        }
        if body == Body::PairForget {
            self.pairing = None;
            self.out
                .push_back(SenderOutput::Forget(self.receiver.clone()));
        }
        if let Body::RtcOffer(offer) = &body {
            self.offer = Some(Offer {
                sid: offer.sid.clone(),
                generation: offer.generation,
                answered: false,
                held: Vec::new(),
            });
        }
        self.commands.push(Command {
            id,
            body,
            until: now + REQUEST_TIMEOUT,
            sent: None,
        });
        self.after(now);
        id
    }

    /// Deletes the pairing on both sides, and ends the link. The same as sending
    /// `PairForget`.
    pub fn forget(&mut self, now: Millis) -> u64 {
        self.send(now, Body::PairForget)
    }

    /// Asks the relay for ICE servers. [`SenderEvent::IceServers`] comes within two
    /// seconds, and is empty when there are none.
    pub fn fetch_ice_servers(&mut self, now: Millis) {
        match &mut self.relay {
            Some(relay) => relay.fetch_ice_servers(now),
            None => self.event(SenderEvent::IceServers(IceServers::default())),
        }
        self.after(now);
    }

    /// Direct addresses of the receiver, from discovery. They replace the ones known
    /// so far, and are used when the link next needs a connection.
    pub fn set_addresses(&mut self, now: Millis, direct: &[String]) {
        self.addresses.clear();
        self.take_addresses(direct);
        self.after(now);
    }

    /// Makes a first contact stop once the receiver is [reached](Phase::Reached), and
    /// before it asks anyone whether to let this device in. An app can then connect as
    /// soon as it has a link or a code, and go on when the person has decided to cast.
    /// Call it right after [`SenderLink::new`]. A paired device is not held up.
    pub fn hold(&mut self) {
        self.held = !self.paired;
    }

    /// The name of this device, from now on. Before [`proceed`](SenderLink::proceed) it is
    /// the one that the receiver asks about. A receiver that knows this device already hears
    /// of it at once, and one that is just asking about it once it has been let in.
    pub fn rename(&mut self, now: Millis, name: &str) {
        name.clone_into(&mut self.profile.name);
        self.after(now);
    }

    /// Whether the receiver has said that it is being switched off, and has not come back.
    pub fn is_switched_off(&self) -> bool {
        self.switched_off
    }

    /// Goes on after [`SenderLink::hold`].
    pub fn proceed(&mut self, now: Millis) {
        if std::mem::take(&mut self.held) && self.channel.is_some() {
            self.probe(now);
        }
        self.after(now);
    }

    /// The network is back, or the app has come to the front: try again now instead
    /// of when the back-off says, and find out whether what looks connected still is.
    pub fn hurry(&mut self, now: Millis) {
        if self.phase != Phase::Ended {
            if self.has_way() {
                self.check_ways(now);
            } else {
                self.race(now);
                if let Some(relay) = &mut self.relay {
                    relay.hurry(now, WAKING_PATIENCE);
                }
            }
        }
        self.after(now);
    }

    /// Ends the link, politely when there is a channel.
    pub fn close(&mut self, now: Millis) {
        self.say_bye(ByeReason::Done);
        self.finish();
        self.after(now);
    }

    fn take_addresses(&mut self, direct: &[String]) {
        for address in direct.iter().filter_map(|text| direct_address(text).ok()) {
            if !self.addresses.contains(&address) {
                self.addresses.push(address);
            }
        }
    }

    // ------------------------------------------------------------ what happened

    /// A socket is open.
    pub fn opened(&mut self, now: Millis, socket: SocketId) {
        if let Some(direct) = self
            .direct
            .iter_mut()
            .find(|direct| direct.socket == socket)
        {
            direct.open = true;
            direct.at = now + PING_EVERY;
        } else if let Some(relay) = &mut self.relay {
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
            match frame {
                Frame::Text(text) if text == "pong" => direct.pong_by = None,
                Frame::Text(_) => {}
                Frame::Binary(bytes) => {
                    if let Ok(envelope) = Envelope::decode(&bytes) {
                        self.envelope(now, socket, &envelope);
                    }
                }
            }
        } else if let Some(relay) = &mut self.relay {
            relay.frame(now, socket, frame);
        }
        self.after(now);
    }

    /// A socket has closed, or could not be opened. `code` is the close code, if
    /// there was one.
    pub fn closed(&mut self, now: Millis, socket: SocketId, code: Option<u16>) {
        if self.direct.iter().any(|direct| direct.socket == socket) {
            self.drop_direct(now, socket, false);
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

    /// Does what is due. Call it when [`SenderLink::deadline`] has come.
    pub fn tick(&mut self, now: Millis) {
        if let Some(relay) = &mut self.relay {
            relay.tick(now);
        }
        self.drain_relay(now);
        self.tick_direct(now);
        self.tick_attempts(now);
        self.tick_channel(now);
        while let Some(at) = self
            .commands
            .iter()
            .position(|command| command.until <= now)
        {
            let command = self.commands.remove(at);
            if command.sent.is_none() || command.body.is_request() {
                self.answer(command.id, Err(CommandError::NoAnswer));
            }
            if command.body == Body::PairForget {
                self.close(now);
            }
        }
        if let Some((hint, _)) = self.turned_away.take_if(|(_, by)| *by <= now) {
            self.take_hint(now, &hint);
        }
        if self.first_by.is_some_and(|by| by <= now) && self.phase != Phase::Ended {
            let reached = self.receiver_online.is_some() || self.relay.is_none();
            self.end(if reached {
                Failure::Offline
            } else {
                Failure::Relay
            });
        }
        self.after(now);
    }

    /// The receiver's address, as `<address>:<port>`, while messages go straight to it.
    pub fn direct_address(&self) -> Option<&str> {
        let socket = self.channel.as_ref()?.socket?;
        let mut ways = self.direct.iter();
        ways.find(|direct| direct.socket == socket)
            .map(|direct| direct.address.as_str())
    }

    /// When [`SenderLink::tick`] is due.
    pub fn deadline(&self) -> Option<Millis> {
        if self.phase == Phase::Ended {
            return None;
        }
        let relay = self.relay.as_ref().and_then(RelayClient::deadline);
        let direct = self
            .direct
            .iter()
            .flat_map(|direct| [Some(direct.at), direct.pong_by])
            .flatten();
        let attempts = self.attempts.iter().map(|attempt| attempt.until);
        let channel = self.channel.iter().flat_map(|channel| {
            let lost = channel
                .socket
                .is_none()
                .then_some(channel.lost_at + CHANNEL_KEPT);
            [
                lost,
                channel.probe.map(|(_, by)| by),
                channel.resync_at,
                self.news_by(channel),
            ]
        });
        // Only while a handshake is really held back, or the caller would spin.
        let held = (self.hold_until > 0).then_some(self.hold_until);
        relay
            .into_iter()
            .chain(direct)
            .chain(attempts)
            .chain(channel.flatten())
            .chain(self.commands.iter().map(|command| command.until))
            .chain(self.first_by)
            .chain(self.direct_at)
            .chain(self.turned_away.as_ref().map(|(_, by)| *by))
            .chain(held)
            .min()
    }

    /// The next thing to do. Drain it after every call.
    pub fn poll(&mut self) -> Option<SenderOutput> {
        self.out.pop_front()
    }

    // ------------------------------------------------------------ ways to the receiver

    /// Starts on every way there is: direct addresses first, the relay a little later.
    fn race(&mut self, now: Millis) {
        self.direct_at = None;
        for address in self.addresses.clone() {
            if self.direct.iter().any(|direct| direct.address == address) {
                continue;
            }
            let socket = SocketId(self.next_direct);
            self.next_direct += 2;
            let url = direct_url(&address);
            self.direct.push(DirectSocket {
                socket,
                address,
                open: false,
                at: now + OPEN_TIMEOUT,
                pong_by: None,
            });
            self.out.push_back(SenderOutput::Open { socket, url });
        }
        let wait = if self.direct.is_empty() {
            0
        } else {
            HEAD_START
        };
        if let Some(relay) = &mut self.relay
            && relay.is_idle()
        {
            relay.connect(now, now + wait);
        }
    }

    /// The sockets on which a handshake can start now.
    fn ways(&self) -> Vec<SocketId> {
        let direct = self
            .direct
            .iter()
            .filter(|direct| direct.open)
            .map(|direct| direct.socket);
        direct.chain(self.relay_way()).collect()
    }

    fn relay_way(&self) -> Option<SocketId> {
        let there = self.receiver_online == Some(true);
        self.relay
            .as_ref()
            .and_then(RelayClient::online)
            .filter(|_| there)
    }

    fn has_way(&self) -> bool {
        self.channel
            .as_ref()
            .is_some_and(|channel| channel.socket.is_some())
            || !self.ways().is_empty()
    }

    fn is_direct(&self, socket: SocketId) -> bool {
        self.direct.iter().any(|direct| direct.socket == socket)
    }

    /// Closes every way but one.
    fn keep_only(&mut self, socket: SocketId) {
        let (kept, others) = std::mem::take(&mut self.direct)
            .into_iter()
            .partition(|direct| direct.socket == socket);
        self.direct = kept;
        for other in others {
            self.out.push_back(SenderOutput::Close {
                socket: other.socket,
                code: close::NORMAL,
            });
        }
        if let Some(relay) = &mut self.relay
            && relay.socket() != Some(socket)
        {
            relay.disconnect();
            self.receiver_online = None;
        }
        self.flush_relay();
    }

    /// A direct socket is of no more use. `wrong` means that whoever is there is not
    /// the receiver.
    fn drop_direct(&mut self, now: Millis, socket: SocketId, wrong: bool) {
        let Some(at) = self
            .direct
            .iter()
            .position(|direct| direct.socket == socket)
        else {
            return;
        };
        let direct = self.direct.remove(at);
        if wrong {
            self.addresses.retain(|address| *address != direct.address);
        }
        self.way_lost(now, socket);
    }

    fn way_lost(&mut self, now: Millis, socket: SocketId) {
        let spent = self.code_spent && self.attempts.iter().any(|attempt| attempt.socket == socket);
        self.attempts.retain(|attempt| attempt.socket != socket);
        if spent && self.channel.is_none() {
            return self.end(Failure::Timeout);
        }
        if let Some(channel) = &mut self.channel
            && channel.socket == Some(socket)
        {
            channel.socket = None;
            channel.lost_at = now;
            channel.probe = None;
            channel.resync_at = None;
            // Whether they arrived is anyone's guess.
            for command in &mut self.commands {
                command.repeat();
            }
        }
    }

    /// A socket can die without a word while a device sleeps.
    fn check_ways(&mut self, now: Millis) {
        if let Some(relay) = &mut self.relay {
            relay.check(now, WAKING_PATIENCE);
        }
        for direct in self.direct.iter_mut().filter(|direct| direct.open) {
            direct.at = now + PING_EVERY;
            direct.pong_by = Some(now + WAKING_PATIENCE);
            self.out.push_back(SenderOutput::Send {
                socket: direct.socket,
                frame: Frame::ping(),
            });
        }
    }

    fn tick_direct(&mut self, now: Millis) {
        let mut dead = Vec::new();
        for direct in &mut self.direct {
            if direct.pong_by.is_some_and(|by| by <= now) || (!direct.open && direct.at <= now) {
                dead.push(direct.socket);
            } else if direct.at <= now {
                direct.at = now + PING_EVERY;
                direct.pong_by = Some(now + PONG_TIMEOUT);
                self.out.push_back(SenderOutput::Send {
                    socket: direct.socket,
                    frame: Frame::ping(),
                });
            }
        }
        for socket in dead {
            self.out.push_back(SenderOutput::Close {
                socket,
                code: close::NORMAL,
            });
            self.drop_direct(now, socket, false);
        }
        if self.direct_at.is_some_and(|at| at <= now) {
            self.race(now);
        }
    }

    /// Passes on what the relay client has to do, as far as the next event.
    fn flush_relay(&mut self) {
        while let Some(output) = self.relay.as_mut().and_then(RelayClient::poll_io) {
            self.pass_on(output);
        }
    }

    fn drain_relay(&mut self, now: Millis) {
        while let Some(output) = self.relay.as_mut().and_then(RelayClient::poll) {
            match output {
                RelayOutput::Event(event) => self.relay_event(now, event),
                output => self.pass_on(output),
            }
        }
    }

    fn pass_on(&mut self, output: RelayOutput) {
        self.out.push_back(match output {
            RelayOutput::Open { socket, url } => SenderOutput::Open { socket, url },
            RelayOutput::Send { socket, frame } => SenderOutput::Send { socket, frame },
            RelayOutput::Close { socket, code } => SenderOutput::Close { socket, code },
            RelayOutput::Http(request) => SenderOutput::Http(request),
            RelayOutput::Event(_) => return,
        });
    }

    fn relay_event(&mut self, now: Millis, event: RelayEvent) {
        match event {
            RelayEvent::Online { receiver, .. } => self.presence(now, receiver),
            RelayEvent::Peer { id, online } if id == self.receiver => self.presence(now, online),
            RelayEvent::Peer { .. } | RelayEvent::Code(_) => {}
            RelayEvent::Offline { .. } => self.relay_lost(now),
            RelayEvent::Stopped(_) => self.relay_lost(now),
            RelayEvent::Envelope(envelope) => {
                if let Some(socket) = self.relay.as_ref().and_then(RelayClient::online) {
                    self.envelope(now, socket, &envelope);
                }
            }
            RelayEvent::Refused(refused) => {
                if let Some(ch) = refused.ch {
                    self.refused(now, &refused.code, ch);
                }
            }
            RelayEvent::Token(token) => self.event(SenderEvent::Token(token)),
            RelayEvent::IceServers(servers) => self.event(SenderEvent::IceServers(servers)),
        }
    }

    fn relay_lost(&mut self, now: Millis) {
        self.receiver_online = None;
        let direct: Vec<SocketId> = self.direct.iter().map(|direct| direct.socket).collect();
        let on_relay = |socket: SocketId| !direct.contains(&socket);
        let lost = self.attempts.iter().map(|attempt| attempt.socket);
        let lost: Vec<SocketId> = lost
            .chain(self.channel.as_ref().and_then(|channel| channel.socket))
            .filter(|socket| on_relay(*socket))
            .collect();
        for socket in lost {
            self.way_lost(now, socket);
        }
    }

    fn presence(&mut self, now: Millis, online: bool) {
        if self.receiver_online != Some(online) {
            self.event(SenderEvent::Presence { online });
        }
        self.receiver_online = Some(online);
        let relay = self.relay.as_ref().and_then(RelayClient::online);
        if !online {
            if let Some(by) = &mut self.first_by {
                *by = (*by).min(now + FIRST_CONTACT_OFFLINE);
            }
            if let Some(channel) = &mut self.channel
                && channel.socket.is_some()
                && channel.socket == relay
            {
                channel.socket = None;
                channel.lost_at = now;
                channel.probe = None;
            }
        } else if let Some(channel) = &mut self.channel
            && channel.socket == relay
        {
            // It was away and back before anyone said so. Messages may be lost.
            channel.resync_at = Some(now);
        }
    }

    /// The relay did not deliver an envelope on one of the link's channels.
    fn refused(&mut self, now: Millis, code: &str, ch: ChannelId) {
        let attempt = self
            .attempts
            .iter()
            .position(|attempt| attempt.ch == ch && !attempt.lost_race);
        if let Some(at) = attempt {
            match code {
                "peer_offline" if self.code_spent => self.end(Failure::Offline),
                "peer_offline" => {
                    self.attempts.remove(at);
                    self.hold_until = now + RETRY_SOON;
                }
                "rate_limited" => self.end(Failure::RateLimited { retry_after: None }),
                _ => {}
            }
        } else if let Some(channel) = &mut self.channel
            && channel.secure.ch == ch
            && code == "peer_offline"
            && channel.socket.is_some()
        {
            channel.resync_at.get_or_insert(now + RETRY_SOON);
        }
    }

    // ------------------------------------------------------------ handshakes

    /// Uses the ways there are, if something needs one.
    fn pursue(&mut self, now: Millis) {
        if self.phase == Phase::Ended || now < self.hold_until {
            return;
        }
        self.hold_until = 0;
        let ways = self.ways();
        if let Some(channel) = &mut self.channel {
            if channel.socket.is_none()
                && let Some(way) = ways.first()
            {
                channel.socket = Some(*way);
                self.probe(now);
            }
        } else if self.keys.is_some() {
            for way in ways {
                if !self.attempts.iter().any(|attempt| attempt.socket == way) {
                    self.shake_hands(now, way);
                }
            }
        } else if self.attempts.is_empty()
            && let Some(way) = ways.first()
        {
            // Section 6: the first contact goes over one path only.
            self.keep_only(*way);
            self.shake_hands(now, *way);
        }

        let waiting = self
            .channel
            .as_ref()
            .is_none_or(|channel| channel.socket.is_none());
        if waiting && self.direct.is_empty() {
            self.look_again(now);
        }
    }

    /// There is no direct socket, and the link needs one or the relay.
    fn look_again(&mut self, now: Millis) {
        if let Some(relay) = &mut self.relay
            && relay.is_idle()
        {
            relay.connect(now, now);
        }
        if self.addresses.is_empty() {
            match &self.relay {
                None => self.end(Failure::Offline),
                Some(relay) if relay.is_stopped() => self.end(Failure::Relay),
                Some(_) => {}
            }
        } else if self.relay_way().is_none() && self.direct_at.is_none() {
            let jitter = self.rng.below((self.direct_backoff / 2) as u32 + 1);
            self.direct_at = Some(now + self.direct_backoff - Millis::from(jitter));
            self.direct_backoff = (self.direct_backoff * 2).min(LAST_BACKOFF);
        }
    }

    fn shake_hands(&mut self, now: Millis, socket: SocketId) {
        let ch = ChannelId::random(&mut self.rng);
        let step = if self.keys.is_some() {
            self.start_noise(socket, ch, Pattern::Ik, None)
        } else {
            match &self.credential {
                Credential::Code(code) => {
                    let (initiator, share) = Initiator::start(
                        &cpace_inputs(&self.identity, &self.receiver, code, ch),
                        &mut self.rng,
                    );
                    let body = PakeBody {
                        share,
                        code: Some(code.public_half().to_owned()),
                    };
                    self.transmit(socket, kind::PAKE_A, ch, body.encode());
                    Some(Step::Pake(initiator))
                }
                Credential::Qr(psk) => {
                    let psk = Psk::from_bytes(*psk.as_bytes());
                    self.start_noise(socket, ch, Pattern::Qr, Some(&psk))
                }
                Credential::Keys => None,
            }
        };
        match step {
            Some(step) => self.attempts.push(Attempt {
                ch,
                socket,
                until: now + HANDSHAKE_TIMEOUT,
                step,
                lost_race: false,
            }),
            None => self.end(Failure::Identity),
        }
    }

    /// Sends `hs.1`. Fails only when the stored key of the receiver cannot be one.
    fn start_noise(
        &mut self,
        socket: SocketId,
        ch: ChannelId,
        pattern: Pattern,
        psk: Option<&Psk>,
    ) -> Option<Step> {
        let remote = self
            .keys
            .filter(|_| pattern == Pattern::Ik)
            .map(|keys| keys.xpk);
        let mut handshake = Handshake::initiator(
            pattern,
            &prologue(pattern, self.identity.id(), &self.receiver, &ch),
            &Local {
                static_key: self.identity.static_key(),
                ephemeral_for_tests: None,
            },
            remote.as_ref(),
            psk,
            &mut self.rng,
        )
        .ok()?;
        let payload = if pattern == Pattern::Ik {
            self.identity.payload()
        } else {
            Vec::new()
        };
        let body = HandshakeBody {
            noise: handshake.write(&payload).ok()?,
            pattern: Some(pattern.as_str().to_owned()),
        };
        self.transmit(socket, kind::HS_1, ch, body.encode());
        Some(Step::Handshake(pattern, handshake))
    }

    fn transmit(&mut self, socket: SocketId, kind: &str, ch: ChannelId, body: Vec<u8>) {
        let envelope = envelope(self.identity.id(), &self.receiver, kind, 0, ch, body);
        self.dispatch(socket, &envelope);
    }

    fn dispatch(&mut self, socket: SocketId, envelope: &Envelope) {
        if self.is_direct(socket) {
            if let Ok(bytes) = envelope.encode() {
                self.out.push_back(SenderOutput::Send {
                    socket,
                    frame: Frame::Binary(bytes),
                });
            }
        } else if let Some(relay) = &mut self.relay {
            relay.send(envelope);
            self.flush_relay();
        }
    }

    fn envelope(&mut self, now: Millis, socket: SocketId, envelope: &Envelope) {
        if self.phase == Phase::Ended
            || envelope.from != self.receiver.as_str()
            || envelope.to != self.identity.id().as_str()
        {
            return;
        }
        let Some(ch) = envelope.ch else { return };
        if envelope.v != VERSION && envelope.kind != kind::BYE {
            return self.answer_version(now, socket, ch);
        }
        if let Some(at) = self.attempts.iter().position(|attempt| attempt.ch == ch) {
            match envelope.kind.as_str() {
                kind::PAKE_B => self.pake_b(now, at, &envelope.body),
                kind::HS_2 => self.hs_2(now, at, &envelope.body),
                kind::BYE => self.attempt_hint(now, at, &envelope.body),
                _ => {}
            }
        } else if self
            .channel
            .as_ref()
            .is_some_and(|channel| channel.secure.ch == ch)
        {
            match envelope.kind.as_str() {
                kind::MSG => self.message(now, socket, envelope),
                kind::BYE => self.channel_hint(now, &envelope.body),
                _ => {}
            }
        }
    }

    fn answer_version(&mut self, now: Millis, socket: SocketId, ch: ChannelId) {
        if self.version_hint_at.is_none_or(|at| at + RETRY_SOON <= now) {
            self.version_hint_at = Some(now);
            self.transmit(
                socket,
                kind::BYE,
                ch,
                Hint::new(HintReason::Unsupported).encode(),
            );
        }
    }

    fn pake_b(&mut self, now: Millis, at: usize, body: &[u8]) {
        if !matches!(self.attempts[at].step, Step::Pake(_)) {
            return;
        }
        let Ok(body) = PakeBody::decode(body) else {
            return;
        };
        let Attempt {
            ch,
            socket,
            step: Step::Pake(initiator),
            ..
        } = self.attempts.remove(at)
        else {
            return;
        };
        let Ok(key) = initiator.finish(&body.share) else {
            return self.end(Failure::BadCode);
        };
        // From here on, whoever answers has had this person's one guess (section 8.3).
        self.code_spent = true;
        match self.start_noise(socket, ch, Pattern::Code, Some(&Psk::from_code(&key))) {
            Some(step) => self.attempts.push(Attempt {
                ch,
                socket,
                until: now + HANDSHAKE_TIMEOUT,
                step,
                lost_race: false,
            }),
            None => self.end(Failure::BadCode),
        }
    }

    fn hs_2(&mut self, now: Millis, at: usize, body: &[u8]) {
        let Ok(body) = HandshakeBody::decode(body) else {
            return;
        };
        let Step::Handshake(pattern, handshake) = &mut self.attempts[at].step else {
            return;
        };
        let pattern = *pattern;
        let payload = match handshake.read(&body.noise) {
            Ok(payload) => payload,
            // Someone who does not know the code cannot do better than this.
            Err(_) if pattern == Pattern::Code => return self.end(Failure::BadCode),
            Err(_) => return self.attempt_failed(now, at),
        };
        let remote = handshake.remote_static().unwrap_or_default();
        let keys = match (pattern, self.keys) {
            (Pattern::Ik, Some(keys)) => keys,
            _ => match check_payload(&payload, remote, &self.receiver, self.keys.as_ref()) {
                Ok(keys) => keys,
                Err(_) => return self.end(Failure::Identity),
            },
        };
        let Attempt {
            ch,
            socket,
            step: Step::Handshake(_, mut handshake),
            lost_race,
            ..
        } = self.attempts.remove(at)
        else {
            return;
        };
        if pattern != Pattern::Ik {
            let Ok(noise) = handshake.write(&self.identity.payload()) else {
                return self.end(Failure::Identity);
            };
            self.transmit(
                socket,
                kind::HS_3,
                ch,
                HandshakeBody {
                    noise,
                    pattern: None,
                }
                .encode(),
            );
        }
        let Ok(transport) = handshake.into_transport() else {
            return self.end(Failure::Identity);
        };
        if lost_race {
            self.close_loser(socket, ch, keys, transport);
        } else {
            self.established(now, socket, ch, keys, transport);
        }
    }

    /// Nobody answered, or somebody without the keys. The next handshake may do better.
    fn attempt_failed(&mut self, now: Millis, at: usize) {
        let attempt = self.attempts.remove(at);
        if attempt.lost_race {
            self.tidy();
        } else if self.is_direct(attempt.socket) {
            self.out.push_back(SenderOutput::Close {
                socket: attempt.socket,
                code: close::NORMAL,
            });
            self.drop_direct(now, attempt.socket, true);
        } else {
            self.hold_until = now + RETRY_SOON;
            self.not_answered(now);
        }
    }

    fn established(
        &mut self,
        now: Millis,
        socket: SocketId,
        ch: ChannelId,
        keys: PeerKeys,
        transport: Transport,
    ) {
        self.keys = Some(keys);
        self.first_by = None;
        self.turned_away = None;
        for attempt in &mut self.attempts {
            attempt.lost_race = true;
        }
        self.channel = Some(Channel {
            secure: SecureChannel::new(ch, self.identity.id().clone(), keys, transport),
            socket: Some(socket),
            lost_at: now,
            probe: None,
            resync_at: None,
            heard: false,
            heard_at: now,
            playing: false,
            accepted: false,
            caps_sent: false,
            rev: 0,
            introduced_as: String::new(),
        });
        // Requests on an older channel will get no answer on this one.
        for command in &mut self.commands {
            command.repeat();
            if command.sent.is_some() {
                command.until = now;
            }
        }
        if self.attempts.is_empty() {
            self.keep_only(socket);
        }
        self.probe(now);
    }

    /// Closes a channel that finished second, so that the receiver need not wait.
    fn close_loser(
        &mut self,
        socket: SocketId,
        ch: ChannelId,
        keys: PeerKeys,
        transport: Transport,
    ) {
        let mut secure = SecureChannel::new(ch, self.identity.id().clone(), keys, transport);
        if let Ok(bye) = secure.seal(
            None,
            None,
            &Body::Bye {
                reason: ByeReason::Done,
            },
        ) {
            self.dispatch(socket, &bye);
        }
        self.tidy();
    }

    /// Closes the ways that nothing uses once the race is over.
    fn tidy(&mut self) {
        if self.attempts.is_empty()
            && let Some(Channel {
                socket: Some(socket),
                ..
            }) = self.channel
        {
            self.keep_only(socket);
        }
    }

    /// The receiver says that a handshake is not going to work. Nobody has proven
    /// that it was the receiver.
    fn attempt_hint(&mut self, now: Millis, at: usize, body: &[u8]) {
        let Ok(hint) = Hint::decode(body) else { return };
        let attempt = self.attempts.remove(at);
        if attempt.lost_race {
            return self.tidy();
        }
        // Another way may lead to the real receiver, or to a better answer.
        let other_way = !self.attempts.is_empty() || self.relay_way().is_some();
        if self.is_direct(attempt.socket) && self.keys.is_some() && other_way {
            self.out.push_back(SenderOutput::Close {
                socket: attempt.socket,
                code: close::NORMAL,
            });
            return self.drop_direct(now, attempt.socket, true);
        }
        let relay_may_know = self.receiver_online != Some(false)
            && self.relay.as_ref().is_some_and(|relay| !relay.is_stopped());
        if self.is_direct(attempt.socket)
            && (self.paired || self.accepted.is_some())
            && relay_may_know
        {
            self.turned_away = Some((hint, now + SECOND_OPINION));
            self.out.push_back(SenderOutput::Close {
                socket: attempt.socket,
                code: close::NORMAL,
            });
            return self.drop_direct(now, attempt.socket, true);
        }
        self.take_hint(now, &hint);
    }

    fn take_hint(&mut self, now: Millis, hint: &Hint) {
        match hint.reason {
            HintReason::BadCode => self.end(Failure::BadCode),
            HintReason::RateLimited => self.end(Failure::RateLimited {
                retry_after: hint.retry_after,
            }),
            HintReason::Busy => self.end(Failure::Busy),
            HintReason::Unsupported => self.end(Failure::Unsupported),
            HintReason::Unpaired => self.unpaired(now),
            HintReason::UnknownChannel | HintReason::Other => {
                if self.code_spent && self.keys.is_none() {
                    self.end(Failure::Timeout);
                } else {
                    self.hold_until = now + RETRY_SOON;
                    self.not_answered(now);
                }
            }
        }
    }

    /// `ik` was refused.
    fn unpaired(&mut self, now: Millis) {
        if self.paired || self.accepted.is_some() {
            return self.end(Failure::Unpaired);
        }
        // The last message of the first handshake may never have arrived. A link can
        // be used again. A typed code cannot.
        if self.approval.is_none()
            && !self.tried_keys
            && matches!(self.credential, Credential::Qr(_))
        {
            self.tried_keys = true;
            self.keys = None;
            self.first_by = Some(now + FIRST_CONTACT);
            return;
        }
        self.end(if self.approval.is_some() {
            Failure::Denied(DenyReason::Declined)
        } else {
            Failure::Timeout
        });
    }

    fn tick_attempts(&mut self, now: Millis) {
        let due = |attempt: &Attempt| attempt.until <= now;
        while let Some(at) = self.attempts.iter().position(due) {
            if self.code_spent && self.keys.is_none() {
                return self.end(Failure::Timeout);
            }
            self.attempt_failed(now, at);
        }
    }

    // ------------------------------------------------------------ the channel

    /// Sends `hello`, which the receiver answers with everything as it now stands.
    fn probe(&mut self, now: Millis) {
        let hello = Body::Hello(self.profile.hello());
        let Some(channel) = &mut self.channel else {
            return;
        };
        if self.held {
            // `proceed` says it, and everything that was missed comes with the answer.
            channel.resync_at = None;
            return;
        }
        let id = channel.secure.new_request_id();
        channel.probe = Some((id, now + PROBE_TIMEOUT));
        channel.resync_at = None;
        channel.caps_sent = false;
        channel.introduced_as.clone_from(&self.profile.name);
        let _ = self.say(Some(id), None, &hello);
    }

    /// Encrypts and sends a message on the channel.
    fn say(&mut self, id: Option<u64>, re: Option<u64>, body: &Body) -> Result<(), NoiseError> {
        let Some(channel) = &mut self.channel else {
            return Ok(());
        };
        let Some(socket) = channel.socket else {
            return Ok(());
        };
        let envelope = channel.secure.seal(id, re, body)?;
        self.dispatch(socket, &envelope);
        Ok(())
    }

    fn say_bye(&mut self, reason: ByeReason) {
        let _ = self.say(None, None, &Body::Bye { reason });
    }

    fn channel_hint(&mut self, now: Millis, body: &[u8]) {
        let (Ok(hint), Some(channel)) = (Hint::decode(body), &mut self.channel) else {
            return;
        };
        match (channel.probe, hint.reason) {
            (Some(_), HintReason::UnknownChannel) => {
                // It never saw what was asked on it, or has forgotten that it did.
                for command in &mut self.commands {
                    if !matches!(command.body, Body::RtcOffer(_)) {
                        command.sent = None;
                    }
                }
                self.give_up_channel(now);
            }
            (Some(_), _) => {}
            // A receiver says this once a second at most. A question before that would
            // get no answer, and cost the five seconds that silence takes.
            (None, HintReason::UnknownChannel) if channel.socket.is_some() => {
                channel.resync_at.get_or_insert(now + HINT_PAUSE);
            }
            (None, _) if channel.socket.is_some() => self.probe(now),
            (None, _) => {}
        }
    }

    /// The receiver does not have the channel any more. The keys are enough to make
    /// a new one.
    fn give_up_channel(&mut self, now: Millis) {
        if self.accepted.is_none() && !self.paired && !self.held {
            self.first_by = Some(now + FIRST_CONTACT);
        }
        if self.channel.take().is_some_and(|channel| !channel.heard) {
            self.not_answered(now);
        }
    }

    /// A handshake came to nothing. A link that has never worked gives up after a few
    /// of them. One that has goes on, less and less often.
    fn not_answered(&mut self, now: Millis) {
        self.unanswered += 1;
        if self.accepted.is_some() {
            let pause = FIRST_BACKOFF << self.unanswered.min(6);
            self.hold_until = self.hold_until.max(now + pause.min(LAST_BACKOFF));
        } else if self.unanswered >= HANDSHAKE_TRIES {
            self.end(Failure::Timeout);
        }
    }

    /// When silence means that the receiver may have forgotten the channel.
    fn news_by(&self, channel: &Channel) -> Option<Millis> {
        let quiet = channel.socket.is_some() && channel.probe.is_none();
        let patience = if channel.accepted {
            channel.playing.then_some(PLAYING_SILENCE)
        } else {
            matches!(self.approval, Some(PairState::Pending { .. })).then_some(WAITING_SILENCE)
        };
        patience
            .filter(|_| quiet)
            .map(|patience| channel.heard_at + patience)
    }

    fn tick_channel(&mut self, now: Millis) {
        let Some(channel) = &self.channel else { return };
        let lost = channel.socket.is_none() && channel.lost_at + CHANNEL_KEPT <= now;
        if lost || channel.probe.is_some_and(|(_, by)| by <= now) {
            self.give_up_channel(now);
        } else if channel.resync_at.is_some_and(|at| at <= now) {
            if channel.probe.is_none() {
                self.probe(now);
            } else if let Some(channel) = &mut self.channel {
                channel.resync_at = None;
            }
        } else if self.news_by(channel).is_some_and(|by| by <= now) {
            self.probe(now);
        }
    }

    fn message(&mut self, now: Millis, socket: SocketId, envelope: &Envelope) {
        let Some(channel) = &mut self.channel else {
            return;
        };
        let Ok(received) = channel.secure.open(envelope) else {
            return;
        };
        channel.socket = Some(socket);
        channel.heard = true;
        channel.heard_at = now;
        self.unanswered = 0;
        self.direct_backoff = FIRST_BACKOFF;
        let lost_some = received.gap && channel.probe.is_none();
        if let Ok(raw) = received.message {
            match raw.typed() {
                Ok(body) => self.read(now, &raw, body),
                Err(field) => {
                    let refusal = Refusal::new(ErrorCode::BadRequest, &field.to_string());
                    self.reply(&raw, Body::Error(refusal));
                }
            }
        }
        if lost_some
            && self
                .channel
                .as_ref()
                .is_some_and(|channel| channel.probe.is_none())
        {
            self.probe(now);
        }
    }

    fn reply(&mut self, to: &RawMessage, body: Body) {
        if to.id.is_some() {
            let _ = self.say(None, to.id, &body);
        }
    }

    fn read(&mut self, now: Millis, raw: &RawMessage, body: Body) {
        match body {
            Body::Hello(hello) => self.read_hello(now, raw.re, hello),
            Body::PairState(state) => self.read_approval(state),
            Body::Caps(caps) => self.event(SenderEvent::Caps(caps)),
            Body::Status(status) => self.read_status(raw.re, status),
            Body::SessionClose { sid, reason } => {
                self.reply(raw, Body::Ok);
                self.event(SenderEvent::SessionClosed { sid, reason });
            }
            Body::RtcAnswer(answer) => {
                let current = self.offer.as_mut().filter(|offer| {
                    offer.sid == answer.sid
                        && offer.generation == answer.generation
                        && !offer.answered
                });
                let Some(offer) = current else { return };
                offer.answered = true;
                let held = std::mem::take(&mut offer.held);
                let command = self.commands.iter().position(
                    |command| matches!(&command.body, Body::RtcOffer(offer) if offer.generation == answer.generation && offer.sid == answer.sid),
                );
                if let Some(at) = command {
                    let id = self.commands.remove(at).id;
                    self.answer(id, Ok(Body::RtcAnswer(answer)));
                }
                for ice in held {
                    self.event(SenderEvent::RtcIce(ice));
                }
            }
            Body::RtcIce(ice) => {
                let current = self
                    .offer
                    .as_mut()
                    .filter(|offer| offer.sid == ice.sid && offer.generation == ice.generation);
                match current {
                    Some(offer) if !offer.answered => {
                        if offer.held.len() < HELD_CANDIDATES {
                            offer.held.push(ice);
                        }
                    }
                    Some(_) => self.event(SenderEvent::RtcIce(ice)),
                    None => {}
                }
            }
            Body::Ok | Body::Error(_) => self.read_answer(now, raw.re, body),
            Body::Ping => self.reply(raw, Body::Ok),
            Body::Bye { reason } => self.read_bye(now, reason),
            _ => self.reply(
                raw,
                Body::Error(Refusal::new(
                    ErrorCode::Unsupported,
                    "a sender does not answer this",
                )),
            ),
        }
    }

    fn read_hello(&mut self, now: Millis, re: Option<u64>, mut hello: Hello) {
        self.switched_off = false;
        hello.name = clean(&hello.name, MAX_NAME);
        if let Some(channel) = &mut self.channel
            && channel.probe.is_some_and(|(id, _)| re == Some(id))
        {
            channel.probe = None;
            // The rest of the opening comes right behind. If it does not, ask again.
            channel.resync_at = Some(now + PROBE_TIMEOUT);
            self.tidy();
        }
        if self.hello.as_ref() != Some(&hello) {
            self.hello = Some(hello.clone());
            self.event(SenderEvent::Hello(hello));
            self.save();
        }
    }

    fn read_approval(&mut self, state: PairState) {
        let news = self.approval.as_ref() != Some(&state);
        self.approval = Some(state.clone());
        if news || matches!(state, PairState::Pending { .. }) {
            self.event(SenderEvent::Approval(state.clone()));
        }
        match state {
            PairState::Pending { .. } => self.opening_is_complete(),
            PairState::Accepted { remember } => {
                self.accepted = Some(remember);
                self.save();
                let Some(channel) = &mut self.channel else {
                    return;
                };
                channel.accepted = true;
                if !std::mem::replace(&mut channel.caps_sent, true) {
                    let caps = Caps {
                        mime: vec![],
                        screen: None,
                        volume: false,
                        ..self.profile.caps.clone()
                    };
                    let _ = self.say(None, None, &Body::Caps(caps));
                }
            }
            PairState::Denied { reason } => self.end(Failure::Denied(reason)),
        }
    }

    /// Tells the caller to store the pairing, if there is something new in it.
    fn save(&mut self) {
        let (Some(keys), Some(remember), Some(hello)) = (self.keys, self.accepted, &self.hello)
        else {
            return;
        };
        let old = self.pairing.as_ref();
        let pairing = Pairing {
            receiver: self.receiver.clone(),
            keys,
            name: hello.name.clone(),
            kind: hello.kind.clone(),
            relay: self.relay.as_ref().map(|relay| relay.address().clone()),
            // A receiver that once stored this device may only be asked to forget it.
            guest: !remember && old.is_none_or(|old| old.guest),
        };
        if old != Some(&pairing) {
            self.pairing = Some(pairing.clone());
            self.out.push_back(SenderOutput::Save(pairing));
        }
    }

    fn read_status(&mut self, re: Option<u64>, mut status: Status) {
        if let Some(session) = &mut status.session {
            session.owner_name = clean(&session.owner_name, MAX_NAME);
        }
        if let Some(media) = &mut status.media {
            media.title = media.title.as_ref().map(|title| clean(title, MAX_TITLE));
        }
        if let Some(command) = re.and_then(|re| self.take_command(re)) {
            self.answer(command.id, Ok(Body::Status(status.clone())));
        }
        let Some(channel) = &mut self.channel else {
            return;
        };
        if status.rev >= channel.rev {
            channel.rev = status.rev;
            channel.playing = status.state == PlaybackState::Playing;
            self.event(SenderEvent::Status(status));
        }
        self.opening_is_complete();
    }

    fn opening_is_complete(&mut self) {
        if let Some(channel) = &mut self.channel
            && channel.probe.is_none()
        {
            channel.resync_at = None;
        }
    }

    fn take_command(&mut self, re: u64) -> Option<Command> {
        let at = self
            .commands
            .iter()
            .position(|command| command.sent == Some(re))?;
        Some(self.commands.remove(at))
    }

    fn read_answer(&mut self, now: Millis, re: Option<u64>, body: Body) {
        if self
            .channel
            .as_ref()
            .is_some_and(|channel| channel.probe.is_some_and(|(id, _)| re == Some(id)))
        {
            // A receiver that answers `hello` with an error still has the channel.
            if let Some(channel) = &mut self.channel {
                channel.probe = None;
            }
            return;
        }
        let Some(command) = re.and_then(|re| self.take_command(re)) else {
            return;
        };
        let result = match body {
            Body::Error(mut refusal) => {
                refusal.owner = refusal.owner.map(|owner| clean(&owner, MAX_NAME));
                Err(CommandError::Refused(refusal))
            }
            body => Ok(body),
        };
        self.answer(command.id, result);
        if command.body == Body::PairForget {
            self.close(now);
        }
    }

    fn read_bye(&mut self, now: Millis, reason: ByeReason) {
        self.channel = None;
        if reason == ByeReason::Forgotten {
            self.pairing = None;
            self.out
                .push_back(SenderOutput::Forget(self.receiver.clone()));
        }
        if reason == ByeReason::Shutdown && self.accepted.is_some() {
            // It may only be restarting. A guest finds out that its time is over.
            self.hold_until = now + SHUTDOWN_PAUSE;
            self.switched_off = true;
            self.event(SenderEvent::SwitchedOff);
        } else {
            self.end(Failure::Closed(reason));
        }
    }

    /// Sends the commands that can go now.
    fn send_commands(&mut self) {
        let Some(channel) = &self.channel else { return };
        if channel.probe.is_some() || channel.socket.is_none() {
            return;
        }
        let accepted = channel.accepted;
        let mut waiting = std::mem::take(&mut self.commands);
        let mut kept = Vec::with_capacity(waiting.len());
        for mut command in waiting.drain(..) {
            let may_go = accepted || matches!(command.body, Body::PairAnswer { .. } | Body::Ping);
            if command.sent.is_some() || !may_go {
                kept.push(command);
                continue;
            }
            let request = command.body.is_request();
            let id = self
                .channel
                .as_mut()
                .map(|channel| channel.secure.new_request_id())
                .filter(|_| request);
            if self.say(id, None, &command.body).is_err() {
                self.answer(command.id, Err(CommandError::TooLong));
            } else if request {
                command.sent = id;
                kept.push(command);
            }
        }
        self.commands = kept;
    }

    // ------------------------------------------------------------ the end of every call

    fn after(&mut self, now: Millis) {
        self.drain_relay(now);
        self.pursue(now);
        let has_new_name = |channel: &Channel| {
            channel.accepted
                && channel.probe.is_none()
                && channel.introduced_as != self.profile.name
        };
        if self.channel.as_ref().is_some_and(has_new_name) {
            self.probe(now);
        }
        self.drain_relay(now);
        self.send_commands();
        self.report();
    }

    fn report(&mut self) {
        if self.phase == Phase::Ended {
            return;
        }
        let live = self
            .channel
            .as_ref()
            .filter(|channel| channel.socket.is_some());
        let phase = match (self.accepted, live, &self.approval) {
            (Some(_), Some(channel), _) if channel.accepted && channel.probe.is_none() => {
                Phase::Ready
            }
            // A `hello` in between is over in a moment, and not worth a word.
            (Some(_), Some(channel), _) if channel.accepted => self.phase,
            (Some(_), ..) => Phase::Reconnecting,
            (None, _, Some(PairState::Pending { .. })) => Phase::WaitingForApproval,
            (None, Some(_), None) if self.held => Phase::Reached,
            (None, ..) => Phase::Connecting,
        };
        if let Some(socket) = live.and_then(|channel| channel.socket) {
            let path = if self.is_direct(socket) {
                Path::Direct
            } else {
                Path::Relay
            };
            if self.path.replace(path) != Some(path) {
                self.event(SenderEvent::Path(path));
            }
        }
        if phase != self.phase {
            self.phase = phase;
            self.event(SenderEvent::Phase(phase));
        }
    }

    fn end(&mut self, failure: Failure) {
        if self.phase != Phase::Ended {
            self.event(SenderEvent::Ended(failure));
            self.finish();
        }
    }

    fn finish(&mut self) {
        if self.phase == Phase::Ended {
            return;
        }
        for direct in std::mem::take(&mut self.direct) {
            self.out.push_back(SenderOutput::Close {
                socket: direct.socket,
                code: close::NORMAL,
            });
        }
        if let Some(mut relay) = self.relay.take() {
            relay.disconnect();
            while let Some(output) = relay.poll() {
                match output {
                    RelayOutput::Close { socket, code } => {
                        self.out.push_back(SenderOutput::Close { socket, code });
                    }
                    RelayOutput::Send { socket, frame } => {
                        self.out.push_back(SenderOutput::Send { socket, frame });
                    }
                    _ => {}
                }
            }
        }
        self.attempts.clear();
        self.channel = None;
        self.first_by = None;
        self.direct_at = None;
        for command in std::mem::take(&mut self.commands) {
            self.answer(command.id, Err(CommandError::Ended));
        }
        self.phase = Phase::Ended;
        self.event(SenderEvent::Phase(Phase::Ended));
    }

    fn answer(&mut self, id: u64, result: Result<Body, CommandError>) {
        self.event(SenderEvent::Answer { id, result });
    }

    fn event(&mut self, event: SenderEvent) {
        self.out.push_back(SenderOutput::Event(event));
    }
}

fn cpace_inputs(
    sender: &Identity,
    receiver: &DeviceId,
    code: &TypedCode,
    ch: ChannelId,
) -> cpace::Inputs {
    cpace::Inputs {
        password: code.secret_half().as_bytes().to_vec().into(),
        session: ch.0.to_vec(),
        channel: cpace::channel_input(sender.id(), receiver, code.public_half()),
        associated: Default::default(),
    }
}

impl fmt::Debug for SenderLink {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "SenderLink(to {}, {:?})", self.receiver, self.phase)
    }
}
