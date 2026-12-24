//! A network of one relay, one receiver and any number of senders, in one thread and
//! with a clock that only moves when the test says so.

use std::collections::BTreeMap;

use contrail_core::{
    Millis,
    address::RelayAddress,
    api::HttpRequest,
    envelope::Envelope,
    identity::Identity,
    ids::DeviceId,
    message::{Body, Caps, DeviceKind, Mode, PairState, Profile, Status, VideoCap},
    pairing::{Pairing, PairingLink, TypedCode},
    receiver::{
        Offer, PlayerOrder, PlayerState, PlayerUpdate, Prompt, Receiver, ReceiverEvent,
        ReceiverOutput, Settings,
    },
    relay::{Frame, SocketId, close},
    rng::Rng,
    sender::{CommandError, Failure, Phase, SenderEvent, SenderLink, SenderOutput, Target},
};

use crate::relay::{MemoryRelay, RelayAction};

/// The relay host of every [`World`].
const HOST: &str = "relay.test";
/// The receiver's direct address in every [`World`].
const ADDRESS: &str = "10.0.0.1:27272";
/// How often anything may happen at one moment before the world takes it for a loop.
const LOOP_LIMIT: u32 = 20_000;

/// What a device with everything says about itself.
pub fn profile(name: &str) -> Profile {
    Profile {
        name: name.to_owned(),
        kind: DeviceKind::Other("other".to_owned()),
        app: "contrail-testkit/0.1.0".to_owned(),
        caps: Caps {
            modes: vec![Mode::Url, Mode::Mirror, Mode::File],
            video: vec![VideoCap {
                codec: "h264".to_owned(),
                width: 1920,
                height: 1080,
                fps: 30,
            }],
            audio: vec!["opus".to_owned()],
            mime: vec!["video/mp4".to_owned(), "image/png".to_owned()],
            screen: Some((1920, 1080)),
            volume: true,
            features: Vec::new(),
        },
    }
}

/// A receiver with the world's relay, and the rules it has out of the box.
pub fn settings() -> Settings {
    Settings {
        relay: RelayAddress::parse(HOST).ok(),
        ..Settings::default()
    }
}

/// A receiver, and everything it has said.
pub struct ReceiverNode {
    /// The engine.
    pub engine: Receiver,
    /// Its events, oldest first.
    pub events: Vec<ReceiverEvent>,
    /// The last state it stored.
    pub stored: Option<Vec<u8>>,
    /// Everything it was set up with, to start it again.
    pub identity: Identity,
    settings: Settings,
}

impl ReceiverNode {
    /// The offer on the screen.
    pub fn offer(&self) -> Offer {
        self.engine.offer()
    }

    /// The question on the screen. Panics when there is none.
    pub fn prompt(&self) -> Prompt {
        self.engine.prompt().expect("a prompt is up")
    }

    /// The orders to the player so far.
    pub fn orders(&self) -> Vec<PlayerOrder> {
        let order = |event: &ReceiverEvent| match event {
            ReceiverEvent::Player(order) => Some(order.clone()),
            _ => None,
        };
        self.events.iter().filter_map(order).collect()
    }
}

/// A sender, and everything it has said.
pub struct SenderNode {
    /// Who it is.
    pub identity: Identity,
    /// The engine.
    pub engine: SenderLink,
    /// Its events, oldest first.
    pub events: Vec<SenderEvent>,
    /// What it has stored about the receiver.
    pub saved: Option<Pairing>,
    /// Whether it was told to delete that.
    pub forgotten: bool,
}

impl SenderNode {
    /// The last `status`.
    pub fn status(&self) -> Option<&Status> {
        self.events.iter().rev().find_map(|event| match event {
            SenderEvent::Status(status) => Some(status),
            _ => None,
        })
    }

    /// The last `pair.state`.
    pub fn approval(&self) -> Option<&PairState> {
        self.events.iter().rev().find_map(|event| match event {
            SenderEvent::Approval(state) => Some(state),
            _ => None,
        })
    }

    /// Why the link has ended, if it has.
    pub fn failure(&self) -> Option<&Failure> {
        self.events.iter().find_map(|event| match event {
            SenderEvent::Ended(failure) => Some(failure),
            _ => None,
        })
    }

    /// The outcome of a request.
    pub fn answer(&self, id: u64) -> Option<&Result<Body, CommandError>> {
        self.events.iter().find_map(|event| match event {
            SenderEvent::Answer {
                id: answered,
                result,
            } if *answered == id => Some(result),
            _ => None,
        })
    }

    /// Whether the link is ready for commands.
    pub fn is_ready(&self) -> bool {
        self.engine.phase() == Phase::Ready
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum End {
    Receiver(SocketId),
    Sender(usize, SocketId),
    Relay(u32),
}

struct Wire {
    device: End,
    far: End,
    /// The end that has hung up, and hears nothing more.
    hung_up: Option<End>,
}

impl Wire {
    fn far_from(&self, end: End) -> Option<End> {
        if self.hung_up == Some(end) {
            None
        } else if self.device == end {
            Some(self.far)
        } else {
            (self.far == end).then_some(self.device)
        }
    }
}

#[derive(Debug)]
enum Action {
    Connect { from: End, url: String },
    Deliver { wire: u32, to: End, frame: Frame },
    Closed { at: End, code: Option<u16> },
    Http { from: End, request: HttpRequest },
}

type Meddler = Box<dyn FnMut(&Envelope, &mut Rng) -> Vec<Millis>>;

/// A network of one relay, one receiver and any number of senders.
pub struct World {
    /// The time.
    pub now: Millis,
    /// The relay.
    pub relay: MemoryRelay,
    /// Whether the relay can be reached.
    pub relay_up: bool,
    /// Whether the receiver takes direct connections.
    pub direct_up: bool,
    /// The receiver.
    pub receiver: ReceiverNode,
    /// The senders.
    pub senders: Vec<SenderNode>,
    /// How long a frame travels.
    pub latency: Millis,
    /// Every envelope between devices, in the order it was sent.
    pub log: Vec<Envelope>,
    /// Whether media starts to play by itself.
    pub autoplay: bool,
    /// Decides the fate of each envelope between devices: one extra delay for each
    /// copy to deliver, so nothing for one that is lost.
    pub meddler: Option<Meddler>,
    rng: Rng,
    wires: BTreeMap<u32, Wire>,
    next_wire: u32,
    queue: BTreeMap<(Millis, u64), Action>,
    order: u64,
}

impl World {
    /// A world with a receiver that has just started.
    pub fn new(seed: u64) -> Self {
        Self::with_settings(seed, settings())
    }

    /// A world with a receiver set up like this.
    pub fn with_settings(seed: u64, settings: Settings) -> Self {
        let mut rng = Rng::seeded_for_tests(seed);
        let identity = Identity::generate_with(&mut rng);
        let engine = start_receiver(&identity, &settings, None, 0, &mut rng);
        let mut world = Self {
            now: 0,
            relay: MemoryRelay::new(HOST, rng.fork()),
            relay_up: true,
            direct_up: true,
            receiver: ReceiverNode {
                engine,
                events: Vec::new(),
                stored: None,
                identity,
                settings,
            },
            senders: Vec::new(),
            latency: 10,
            log: Vec::new(),
            autoplay: true,
            meddler: None,
            rng,
            wires: BTreeMap::new(),
            next_wire: 1,
            queue: BTreeMap::new(),
            order: 0,
        };
        world.run(500);
        world
    }

    /// The link in the QR code.
    pub fn link(&self) -> PairingLink {
        PairingLink::parse(&self.receiver.offer().url.expect("the receiver has a link"))
            .expect("the receiver's link is one")
    }

    /// The code on the screen.
    pub fn code(&self) -> TypedCode {
        self.receiver.offer().code.expect("the receiver has a code")
    }

    /// A target for this typed code.
    pub fn code_target(&self, code: TypedCode) -> Target {
        Target::Code {
            receiver: self.receiver.engine.id().clone(),
            code,
            relay: RelayAddress::parse(HOST).ok(),
            direct: Vec::new(),
        }
    }

    /// The receiver's direct address.
    pub fn address(&self) -> String {
        ADDRESS.to_owned()
    }

    /// Adds a sender with a new identity. Gives its number.
    pub fn sender(&mut self, name: &str, target: Target) -> usize {
        let identity = Identity::generate_with(&mut self.rng);
        self.sender_with(identity, name, target)
    }

    /// Adds a sender.
    pub fn sender_with(&mut self, identity: Identity, name: &str, target: Target) -> usize {
        let engine = SenderLink::with_rng(
            identity.clone(),
            profile(name),
            target,
            self.now,
            self.rng.fork(),
        );
        let node = SenderNode {
            identity,
            engine,
            events: Vec::new(),
            saved: None,
            forgotten: false,
        };
        self.senders.push(node);
        self.senders.len() - 1
    }

    /// Adds a sender by link, lets it in for good, and waits until it is ready.
    pub fn paired_sender(&mut self, name: &str) -> usize {
        let identity = Identity::generate_with(&mut self.rng);
        self.paired_sender_with(identity, name)
    }

    /// [`World::paired_sender`] with a known identity.
    pub fn paired_sender_with(&mut self, identity: Identity, name: &str) -> usize {
        let target = Target::Link(self.link());
        let sender = self.sender_with(identity, name, target);
        self.run(3_000);
        let prompt = self.receiver.prompt();
        assert!(
            self.receiver
                .engine
                .answer(self.now, prompt.id, true, Some(true))
        );
        self.run(1_500);
        assert!(
            self.senders[sender].is_ready(),
            "{:?}",
            self.senders[sender].events
        );
        sender
    }

    /// Sends a request and waits for its outcome.
    pub fn ask(&mut self, sender: usize, body: Body) -> Result<Body, CommandError> {
        let id = self.senders[sender].engine.send(self.now, body);
        self.run(1_000);
        if self.senders[sender].answer(id).is_none() {
            self.run(10_000);
        }
        self.senders[sender]
            .answer(id)
            .cloned()
            .expect("every request has an outcome")
    }

    /// Starts another link of a sender that is paired, from what it stored.
    pub fn link_again(&mut self, sender: usize) -> usize {
        let node = &self.senders[sender];
        let pairing = node.saved.clone().expect("the sender has stored a pairing");
        let identity = node.identity.clone();
        self.sender_with(
            identity,
            "again",
            Target::Paired {
                pairing,
                direct: Vec::new(),
            },
        )
    }

    /// The player reports a state.
    pub fn player(&mut self, state: PlayerState) {
        self.report(PlayerUpdate::new(state));
    }

    /// The player reports, and everyone hears of it.
    pub fn report(&mut self, update: PlayerUpdate) {
        self.receiver.engine.player(self.now, update);
        self.run(300);
    }

    /// Stops the receiver without a word and starts it again from what it stored.
    pub fn restart_receiver(&mut self, off_for: Millis) {
        self.cut_receiver(None);
        self.queue
            .retain(|_, action| !action.concerns(|end| matches!(end, End::Receiver(_))));
        self.now += off_for;
        self.receiver.engine = start_receiver(
            &self.receiver.identity,
            &self.receiver.settings,
            self.receiver.stored.as_deref(),
            self.now,
            &mut self.rng,
        );
        self.run(500);
    }

    /// Cuts every connection of the receiver.
    pub fn cut_receiver(&mut self, code: Option<u16>) {
        self.cut(|end| matches!(end, End::Receiver(_)), code);
    }

    /// Cuts every connection of a sender.
    pub fn cut_sender(&mut self, sender: usize, code: Option<u16>) {
        self.cut(
            |end| matches!(end, End::Sender(at, _) if *at == sender),
            code,
        );
    }

    fn cut(&mut self, of: impl Fn(&End) -> bool, code: Option<u16>) {
        let cut: Vec<u32> = self
            .wires
            .iter()
            .filter(|(_, wire)| of(&wire.device) || of(&wire.far))
            .map(|(id, _)| *id)
            .collect();
        for id in cut {
            if let Some(wire) = self.wires.remove(&id) {
                self.later(
                    self.latency,
                    Action::Closed {
                        at: wire.device,
                        code,
                    },
                );
                self.later(self.latency, Action::Closed { at: wire.far, code });
            }
        }
    }

    /// Gives the receiver an envelope through its relay socket, whoever wrote it.
    pub fn inject_to_receiver(&mut self, envelope: &Envelope) {
        self.feed_receiver(Frame::Binary(envelope.encode().expect("the envelope fits")));
    }

    /// Gives a sender an envelope through its relay socket, whoever wrote it.
    pub fn inject_to_sender(&mut self, sender: usize, envelope: &Envelope) {
        self.feed_sender(
            sender,
            Frame::Binary(envelope.encode().expect("the envelope fits")),
        );
    }

    /// Gives the receiver a frame through its relay socket. Nothing happens while it
    /// has none.
    pub fn feed_receiver(&mut self, frame: Frame) {
        let socket = self
            .wires
            .values()
            .find_map(|wire| match (wire.device, wire.far) {
                (End::Receiver(socket), End::Relay(_)) => Some(socket),
                _ => None,
            });
        if let Some(socket) = socket {
            self.receiver.engine.frame(self.now, socket, frame);
        }
        self.run(0);
    }

    /// Gives a sender a frame through its relay socket. Nothing happens while it has
    /// none.
    pub fn feed_sender(&mut self, sender: usize, frame: Frame) {
        let socket = self
            .wires
            .values()
            .find_map(|wire| match (wire.device, wire.far) {
                (End::Sender(at, socket), End::Relay(_)) if at == sender => Some(socket),
                _ => None,
            });
        if let Some(socket) = socket {
            self.senders[sender].engine.frame(self.now, socket, frame);
        }
        self.run(0);
    }

    /// Lets time pass.
    pub fn run(&mut self, time: Millis) {
        let until = self.now + time;
        let (mut at, mut steps) = (self.now, 0);
        loop {
            self.collect();
            let queued = self.queue.keys().next().map(|(at, _)| *at);
            let engines = self
                .senders
                .iter()
                .filter_map(|sender| sender.engine.deadline());
            let next = queued
                .into_iter()
                .chain(engines)
                .chain(self.receiver.engine.deadline())
                .chain(self.relay.deadline())
                .min()
                .filter(|next| *next <= until);
            let Some(next) = next else { break };
            self.now = self.now.max(next);
            steps = if self.now == at { steps + 1 } else { 0 };
            at = self.now;
            assert!(
                steps < LOOP_LIMIT,
                "something happens for ever at {}",
                self.now
            );
            self.step();
        }
        self.now = until;
    }

    /// Lets time pass until something is so, or a time is over. Gives whether it is so.
    pub fn run_until(&mut self, limit: Millis, mut so: impl FnMut(&Self) -> bool) -> bool {
        let until = self.now + limit;
        while self.now < until {
            if so(self) {
                return true;
            }
            self.run(10);
        }
        so(self)
    }

    fn step(&mut self) {
        let due = |deadline: Option<Millis>, now| deadline.is_some_and(|at| at <= now);
        if due(self.receiver.engine.deadline(), self.now) {
            self.receiver.engine.tick(self.now);
        }
        for sender in &mut self.senders {
            if due(sender.engine.deadline(), self.now) {
                sender.engine.tick(self.now);
            }
        }
        if due(self.relay.deadline(), self.now) {
            self.relay.tick(self.now);
        }
        self.collect();
        while let Some(entry) = self.queue.first_entry() {
            if entry.key().0 > self.now {
                break;
            }
            let action = entry.remove();
            self.act(action);
            self.collect();
        }
    }

    fn later(&mut self, delay: Millis, action: Action) {
        self.order += 1;
        self.queue.insert((self.now + delay, self.order), action);
    }

    /// Takes everything that engines and relay want done.
    fn collect(&mut self) {
        while let Some(output) = self.receiver.engine.poll() {
            match output {
                ReceiverOutput::Open { socket, url } => self.open(End::Receiver(socket), url),
                ReceiverOutput::Send { socket, frame } => self.send(End::Receiver(socket), frame),
                ReceiverOutput::Close { socket, code } => self.hang_up(End::Receiver(socket), code),
                ReceiverOutput::Http(request) => self.request(End::Receiver(SocketId(0)), request),
                ReceiverOutput::Store(state) => self.receiver.stored = Some(state),
                ReceiverOutput::Event(event) => {
                    if self.autoplay
                        && let ReceiverEvent::Player(order) = &event
                    {
                        self.play(order.clone());
                    }
                    self.receiver.events.push(event);
                }
            }
        }
        for at in 0..self.senders.len() {
            while let Some(output) = self.senders[at].engine.poll() {
                match output {
                    SenderOutput::Open { socket, url } => self.open(End::Sender(at, socket), url),
                    SenderOutput::Send { socket, frame } => {
                        self.send(End::Sender(at, socket), frame)
                    }
                    SenderOutput::Close { socket, code } => {
                        self.hang_up(End::Sender(at, socket), code)
                    }
                    SenderOutput::Http(request) => {
                        self.request(End::Sender(at, SocketId(0)), request)
                    }
                    SenderOutput::Save(pairing) => self.senders[at].saved = Some(pairing),
                    SenderOutput::Forget(_) => {
                        self.senders[at].saved = None;
                        self.senders[at].forgotten = true;
                    }
                    SenderOutput::Event(event) => self.senders[at].events.push(event),
                }
            }
        }
        while let Some(action) = self.relay.poll() {
            match action {
                RelayAction::Send(name, frame) => self.send(End::Relay(name), frame),
                RelayAction::Close(name, code) => self.hang_up(End::Relay(name), code),
            }
        }
    }

    fn play(&mut self, order: PlayerOrder) {
        let engine = &mut self.receiver.engine;
        match order {
            PlayerOrder::Load(load) => {
                let state = if load.paused {
                    PlayerState::Paused
                } else {
                    PlayerState::Playing
                };
                let update = PlayerUpdate {
                    load: Some(load.load),
                    position: Some(load.start_at),
                    duration: Some(600_000),
                    ..PlayerUpdate::new(state)
                };
                engine.player(self.now, update);
            }
            PlayerOrder::Play => engine.player(self.now, PlayerUpdate::new(PlayerState::Playing)),
            PlayerOrder::Pause => engine.player(self.now, PlayerUpdate::new(PlayerState::Paused)),
            PlayerOrder::Seek { position } => {
                let playing =
                    engine.status(self.now).state == contrail_core::message::PlaybackState::Playing;
                let state = if playing {
                    PlayerState::Playing
                } else {
                    PlayerState::Paused
                };
                let update = PlayerUpdate {
                    position: Some(position),
                    ..PlayerUpdate::new(state)
                };
                engine.player(self.now, update);
            }
            PlayerOrder::RtcOffer(offer) => {
                engine.rtc_answer(
                    self.now,
                    offer.generation,
                    format!("answer to {}", offer.sdp),
                );
                engine.rtc_connected(self.now, true);
            }
            _ => {}
        }
    }

    fn open(&mut self, from: End, url: String) {
        self.later(self.latency, Action::Connect { from, url });
    }

    fn request(&mut self, from: End, request: HttpRequest) {
        self.later(self.latency, Action::Http { from, request });
    }

    fn wire_of(&self, end: End) -> Option<(u32, End)> {
        self.wires
            .iter()
            .find_map(|(id, wire)| Some((*id, wire.far_from(end)?)))
    }

    fn send(&mut self, from: End, frame: Frame) {
        let Some((wire, to)) = self.wire_of(from) else {
            return;
        };
        let mut copies = vec![0];
        // Devices write to the relay, and it forwards. Meddle once, on the way in.
        if !matches!(from, End::Relay(_))
            && let Frame::Binary(bytes) = &frame
            && let Ok(envelope) = Envelope::decode(bytes)
            && envelope.ch.is_some()
        {
            if let Some(meddler) = &mut self.meddler {
                copies = meddler(&envelope, &mut self.rng);
            }
            self.log.push(envelope);
        }
        for delay in copies {
            self.later(
                self.latency + delay,
                Action::Deliver {
                    wire,
                    to,
                    frame: frame.clone(),
                },
            );
        }
    }

    fn hang_up(&mut self, from: End, code: u16) {
        if let Some((wire, to)) = self.wire_of(from) {
            // What was sent before the close still arrives.
            self.later(
                self.latency,
                Action::Closed {
                    at: to,
                    code: Some(code),
                },
            );
            if let Some(wire) = self.wires.get_mut(&wire) {
                wire.hung_up = Some(from);
            }
        }
        self.queue.retain(
            |_, action| !matches!(action, Action::Connect { from: end, .. } if *end == from),
        );
    }

    fn act(&mut self, action: Action) {
        match action {
            Action::Connect { from, url } => {
                let far = self.connect(from, &url);
                match far {
                    Some(far) => {
                        self.wires.insert(
                            self.next_wire,
                            Wire {
                                device: from,
                                far,
                                hung_up: None,
                            },
                        );
                        self.next_wire += 1;
                        match from {
                            End::Receiver(socket) => self.receiver.engine.opened(self.now, socket),
                            End::Sender(at, socket) => {
                                self.senders[at].engine.opened(self.now, socket)
                            }
                            End::Relay(_) => {}
                        }
                    }
                    None => self.act(Action::Closed {
                        at: from,
                        code: None,
                    }),
                }
            }
            Action::Deliver { wire, to, frame } => {
                if self
                    .wires
                    .get(&wire)
                    .and_then(|wire| wire.far_from(to))
                    .is_none()
                {
                    return;
                }
                match to {
                    End::Receiver(socket) => self.receiver.engine.frame(self.now, socket, frame),
                    End::Sender(at, socket) => {
                        self.senders[at].engine.frame(self.now, socket, frame)
                    }
                    End::Relay(name) => self.relay.frame(self.now, name, frame),
                }
            }
            Action::Closed { at, code } => {
                if let Some((wire, _)) = self.wire_of(at) {
                    self.wires.remove(&wire);
                }
                match at {
                    End::Receiver(socket) => self.receiver.engine.closed(self.now, socket, code),
                    End::Sender(at, socket) => {
                        self.senders[at].engine.closed(self.now, socket, code)
                    }
                    End::Relay(name) => self.relay.closed(self.now, name),
                }
            }
            Action::Http { from, request } => {
                let response = self.relay_up.then(|| self.relay.http(self.now, &request));
                match from {
                    End::Receiver(_) => self
                        .receiver
                        .engine
                        .http_done(self.now, request.id, response),
                    End::Sender(at, _) => self.senders[at]
                        .engine
                        .http_done(self.now, request.id, response),
                    End::Relay(_) => {}
                }
            }
        }
    }

    fn connect(&mut self, from: End, url: &str) -> Option<End> {
        if url == format!("ws://{ADDRESS}/v1/ws") {
            let taken = self.direct_up && matches!(from, End::Sender(..));
            return taken.then(|| End::Receiver(self.receiver.engine.accept_direct(self.now)));
        }
        let room = url
            .strip_prefix(&format!("wss://{HOST}/v1/ws?room="))
            .filter(|_| self.relay_up)?;
        let name = self.next_wire;
        self.relay
            .opened(self.now, name, DeviceId::parse(room).ok()?);
        Some(End::Relay(name))
    }

    /// Takes the relay away, or brings it back.
    pub fn set_relay_up(&mut self, up: bool) {
        self.relay_up = up;
        if !up {
            self.cut(|end| matches!(end, End::Relay(_)), Some(close::NORMAL + 1));
        }
        self.run(100);
    }
}

impl Action {
    fn concerns(&self, of: impl Fn(&End) -> bool) -> bool {
        match self {
            Self::Connect { from, .. } | Self::Http { from, .. } => of(from),
            Self::Deliver { to, .. } => of(to),
            Self::Closed { at, .. } => of(at),
        }
    }
}

fn start_receiver(
    identity: &Identity,
    settings: &Settings,
    state: Option<&[u8]>,
    now: Millis,
    rng: &mut Rng,
) -> Receiver {
    let wall_clock = 1_700_000_000_000 + now;
    Receiver::with_rng(
        identity.clone(),
        profile("Kitchen TV"),
        settings.clone(),
        state,
        now,
        wall_clock,
        rng.fork(),
    )
    .expect("the receiver reads what it stored")
}
