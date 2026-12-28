//! One interface for every casting system.
//!
//! An app shows one list of devices and has one set of buttons, whether a device
//! speaks Contrail, AirPlay or Google Cast. Each system is a [`Backend`], and the
//! [`Hub`] puts them together. [`contrail`] makes the first one, over
//! [`SenderLink`]s. Nothing in the protocol or the engines knows about this module.
//!
//! A backend does its own I/O. The one for Contrail has none, like everything in this
//! crate, and so it comes with a [`ContrailIo`] for the program that has the sockets.
//! The `net` feature has them too: `Net::run_hub` runs a whole hub.

use std::{
    collections::{BTreeMap, VecDeque},
    net::{IpAddr, SocketAddr},
    sync::{Arc, Mutex, MutexGuard, PoisonError},
};

use thiserror::Error;

use crate::{
    Millis,
    api::HttpResponse,
    discovery::Discovered,
    identity::Identity,
    ids::{DeviceId, SessionId},
    message::{
        ApprovalMethod, Body, CloseReason, DeviceKind, ErrorCode, MediaLoad, MediaSource, Mode,
        PairState, PlaybackState, Profile, RtcDescription, RtcIce, SessionOpen, Status, Volume,
    },
    pairing::{Pairing, PairingLink, TypedCode},
    relay::{Frame, SocketId},
    rng::Rng,
    sender::{CommandError, Failure, Phase, SenderEvent, SenderLink, SenderOutput, Target},
};

/// Names a device among all systems.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct DeviceKey {
    /// Which system it speaks, such as `contrail`.
    pub system: String,
    /// Its name in that system.
    pub id: String,
}

/// What a device can be asked to show.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Abilities {
    /// Fetch and play a URL.
    pub url: bool,
    /// Show a live screen.
    pub mirror: bool,
    /// Play a file that this device sends.
    pub file: bool,
}

/// A device in the list.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Device {
    /// Its name for the [`Hub`].
    pub key: DeviceKey,
    /// Its name for people.
    pub name: String,
    /// What it is, for an icon.
    pub kind: DeviceKind,
    /// What it can do.
    pub abilities: Abilities,
    /// Whether [`Hub::connect`] needs a code or a PIN.
    pub needs_code: bool,
}

/// Names a connection.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Connection {
    /// Which system.
    pub system: String,
    /// A number that the system never uses twice.
    pub id: u32,
}

/// Something to show.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Cast {
    /// A URL.
    Url {
        /// `http` or `https`.
        url: String,
        /// Its MIME type.
        mime: Option<String>,
        /// What to show.
        title: Option<String>,
        /// The URL of a picture.
        poster: Option<String>,
        /// Where to start, in milliseconds.
        start_at: Millis,
    },
    /// A live screen. With Contrail that is WebRTC, and the app goes on with
    /// [`Command::RtcOffer`]. A system that does it in another way refuses the offer, and
    /// has a way of its own to take the frames.
    Mirror {
        /// What to show.
        title: Option<String>,
    },
}

/// What a person can ask for on a connection.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Command {
    /// Show something in place of what this device shows now.
    Cast {
        /// What.
        cast: Cast,
        /// Whether to end the cast of someone else for it.
        replace: bool,
    },
    /// Go on playing.
    Play,
    /// Pause.
    Pause,
    /// Go to a position, in milliseconds.
    Seek(Millis),
    /// Change the volume.
    Volume {
        /// 0 to 100.
        level: Option<u8>,
        /// Whether it is muted.
        muted: Option<bool>,
    },
    /// End the cast.
    Stop,
    /// The number that the device shows, when it asks for one.
    ApprovalNumber(String),
    /// The WebRTC offer of a mirror. The first one has the number 1.
    RtcOffer {
        /// Counts up with each offer.
        generation: u64,
        /// The session description.
        sdp: String,
    },
    /// A WebRTC candidate of this device.
    RtcCandidate {
        /// The number of the offer.
        generation: u64,
        /// The candidate.
        candidate: String,
        /// The media section, by name.
        mid: Option<String>,
        /// The media section, by number.
        mline: Option<u64>,
    },
}

/// How a connection is doing.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ConnectionState {
    /// On the way.
    Connecting,
    /// Someone has to let this device in. With `number`, by typing here what the
    /// device shows.
    WaitingForApproval {
        /// Whether to ask for a number.
        number: bool,
    },
    /// Ready for commands.
    Ready,
    /// Finished, and why.
    Ended(BackendError),
}

/// What a device is showing.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Playback {
    /// What it is doing.
    pub state: PlaybackState,
    /// Whether this device started it.
    pub own: bool,
    /// Who did.
    pub by: Option<String>,
    /// What it is.
    pub title: Option<String>,
    /// Milliseconds.
    pub position: Millis,
    /// Milliseconds.
    pub duration: Option<Millis>,
    /// Whether [`Command::Seek`] works.
    pub seekable: bool,
    /// The volume.
    pub volume: Volume,
    /// What went wrong, when `state` is [`PlaybackState::Error`].
    pub error: Option<ErrorCode>,
}

/// What a backend has to say.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum BackendEvent {
    /// The list of devices has changed.
    Devices,
    /// A connection has got to another state.
    Connection(Connection, ConnectionState),
    /// A device shows something else, or shows it differently.
    Playback(Connection, Playback),
    /// A command did not work.
    Refused(Connection, BackendError),
    /// The answer to a WebRTC offer.
    RtcAnswer(Connection, RtcDescription),
    /// A WebRTC candidate of the device.
    RtcCandidate(Connection, RtcIce),
}

/// Why something did not work, in terms that fit every system.
#[derive(Clone, Debug, PartialEq, Eq, Error)]
pub enum BackendError {
    /// There is no such device or connection.
    #[error("there is no such device")]
    NotFound,
    /// The device cannot do that.
    #[error("the device cannot do that")]
    NotSupported,
    /// The device wants a code, and there was none or a wrong one.
    #[error("the code is missing or wrong")]
    Code,
    /// The device, or the person at it, said no.
    #[error("the device said no")]
    Refused,
    /// Someone else is casting. Ask whether to replace them.
    #[error("someone else is casting")]
    Busy {
        /// Who.
        by: Option<String>,
    },
    /// The device cannot be reached, or stopped answering.
    #[error("the device cannot be reached")]
    Unreachable,
    /// Something else.
    #[error("{0}")]
    Other(String),
}

/// Tells whoever polls a [`Hub`] that there is something to hear. It may be called from
/// any thread, and must not call the hub itself.
pub type Wake = Arc<dyn Fn() + Send + Sync>;

/// A casting system.
pub trait Backend: Send {
    /// Its name, which never changes.
    fn system(&self) -> &str;

    /// The devices it can see now.
    fn devices(&self) -> Vec<Device>;

    /// Connects to one of them. `code` is what a person typed, for a device that
    /// [needs one](Device::needs_code).
    fn connect(
        &mut self,
        now: Millis,
        device: &str,
        code: Option<&str>,
    ) -> Result<Connection, BackendError>;

    /// Asks for something. What comes of it is told by [`Backend::poll`].
    fn command(
        &mut self,
        now: Millis,
        connection: &Connection,
        command: Command,
    ) -> Result<(), BackendError>;

    /// Ends a connection. A URL cast goes on.
    fn disconnect(&mut self, now: Millis, connection: &Connection);

    /// The next thing it has to say.
    fn poll(&mut self) -> Option<BackendEvent>;

    /// Does what is due.
    fn tick(&mut self, now: Millis);

    /// When [`Backend::tick`] is due.
    fn deadline(&self) -> Option<Millis>;

    /// A backend with threads or tasks of its own calls `wake` when they have put
    /// something in the way of [`Backend::poll`]. One that only does something when it is
    /// called has no use for it.
    fn wake_with(&mut self, wake: Wake) {
        let _ = wake;
    }

    /// The device's address, when a connection goes straight to it over the local
    /// network. A program that serves a file over HTTP needs to know (PROTOCOL.md
    /// section 13).
    fn direct_address(&self, connection: &Connection) -> Option<IpAddr> {
        let _ = connection;
        None
    }
}

/// All systems together. A device that speaks two of them is in the list twice.
#[derive(Default)]
pub struct Hub {
    backends: Vec<Box<dyn Backend>>,
    wake: Option<Wake>,
}

impl Hub {
    /// A hub with no systems.
    pub fn new() -> Self {
        Self::default()
    }

    /// Adds a system.
    pub fn add(&mut self, mut backend: Box<dyn Backend>) {
        if let Some(wake) = &self.wake {
            backend.wake_with(wake.clone());
        }
        self.backends.push(backend);
    }

    /// Whom to tell when a system has something to say. See [`Backend::wake_with`].
    pub fn wake_with(&mut self, wake: Wake) {
        for backend in &mut self.backends {
            backend.wake_with(wake.clone());
        }
        self.wake = Some(wake);
    }

    fn backend(&mut self, system: &str) -> Result<&mut Box<dyn Backend>, BackendError> {
        let mut backends = self.backends.iter_mut();
        backends
            .find(|backend| backend.system() == system)
            .ok_or(BackendError::NotFound)
    }

    /// Every device of every system, by name.
    pub fn devices(&self) -> Vec<Device> {
        let mut devices: Vec<Device> = self
            .backends
            .iter()
            .flat_map(|backend| backend.devices())
            .collect();
        devices
            .sort_by(|a, b| (a.name.to_lowercase(), &a.key).cmp(&(b.name.to_lowercase(), &b.key)));
        devices
    }

    /// Connects to a device. See [`Backend::connect`].
    pub fn connect(
        &mut self,
        now: Millis,
        device: &DeviceKey,
        code: Option<&str>,
    ) -> Result<Connection, BackendError> {
        self.backend(&device.system)?.connect(now, &device.id, code)
    }

    /// Asks for something. See [`Backend::command`].
    pub fn command(
        &mut self,
        now: Millis,
        connection: &Connection,
        command: Command,
    ) -> Result<(), BackendError> {
        self.backend(&connection.system)?
            .command(now, connection, command)
    }

    /// Ends a connection.
    pub fn disconnect(&mut self, now: Millis, connection: &Connection) {
        if let Ok(backend) = self.backend(&connection.system) {
            backend.disconnect(now, connection);
        }
    }

    /// The device's address. See [`Backend::direct_address`].
    pub fn direct_address(&self, connection: &Connection) -> Option<IpAddr> {
        let mut backends = self.backends.iter();
        backends
            .find(|backend| backend.system() == connection.system)?
            .direct_address(connection)
    }

    /// The next thing that any system has to say.
    pub fn poll(&mut self) -> Option<BackendEvent> {
        self.backends.iter_mut().find_map(|backend| backend.poll())
    }

    /// Does what is due.
    pub fn tick(&mut self, now: Millis) {
        for backend in &mut self.backends {
            if backend.deadline().is_some_and(|at| at <= now) {
                backend.tick(now);
            }
        }
    }

    /// When [`Hub::tick`] is due.
    pub fn deadline(&self) -> Option<Millis> {
        self.backends
            .iter()
            .filter_map(|backend| backend.deadline())
            .min()
    }
}

// ---------------------------------------------------------------- Contrail

const SYSTEM: &str = "contrail";

/// Makes the backend for Contrail devices, and the end of it that has to do with
/// sockets, storage and discovery.
pub fn contrail(
    identity: Identity,
    profile: Profile,
    pairings: Vec<Pairing>,
) -> (Box<dyn Backend>, ContrailIo) {
    let shared = Arc::new(Mutex::new(Contrail {
        identity,
        profile,
        pairings: pairings
            .into_iter()
            .map(|pairing| (pairing.receiver.clone(), pairing))
            .collect(),
        nearby: BTreeMap::new(),
        links: BTreeMap::new(),
        moved: Vec::new(),
        next_link: 1,
        rng: Rng::system(),
        events: VecDeque::new(),
        io: VecDeque::new(),
        wake: None,
    }));
    (
        Box::new(ContrailBackend(shared.clone())),
        ContrailIo(shared),
    )
}

struct Contrail {
    identity: Identity,
    profile: Profile,
    pairings: BTreeMap<DeviceId, Pairing>,
    nearby: BTreeMap<DeviceId, Discovered>,
    links: BTreeMap<u32, Link>,
    /// Receivers that were found after a link to them was made, which has not heard yet.
    moved: Vec<DeviceId>,
    next_link: u32,
    rng: Rng,
    events: VecDeque<BackendEvent>,
    io: VecDeque<(u32, SenderOutput)>,
    wake: Option<Wake>,
}

struct Link {
    engine: SenderLink,
    status: Option<Status>,
    session: Option<SessionId>,
    /// What to load once the `session.open` with this number has worked.
    opening: Option<(u64, SessionId, Option<MediaLoad>)>,
}

struct ContrailBackend(Arc<Mutex<Contrail>>);

/// What the program with the sockets does for the Contrail [`Backend`]. It is a
/// [`SenderLink`] for each connection, by the number in [`Connection::id`].
#[derive(Clone)]
pub struct ContrailIo(Arc<Mutex<Contrail>>);

// A panic in another thread leaves nothing half done that matters here.
fn lock(shared: &Mutex<Contrail>) -> MutexGuard<'_, Contrail> {
    shared.lock().unwrap_or_else(PoisonError::into_inner)
}

impl ContrailIo {
    /// The next socket, HTTP or storage request, and for which connection. Events never
    /// come this way.
    pub fn poll(&self) -> Option<(u32, SenderOutput)> {
        lock(&self.0).io.pop_front()
    }

    /// Discovery has found a receiver, or news of one.
    pub fn found(&self, device: Discovered) {
        let mut contrail = lock(&self.0);
        contrail.moved.push(device.id.clone());
        contrail.nearby.insert(device.id.clone(), device);
        self.nearby_changed(contrail);
    }

    /// A receiver is no longer on the network.
    pub fn lost(&self, device: &DeviceId) {
        let mut contrail = lock(&self.0);
        if contrail.nearby.remove(device).is_some() {
            self.nearby_changed(contrail);
        }
    }

    /// Discovery runs beside the loop that has the hub, which has to hear of this.
    fn nearby_changed(&self, mut contrail: MutexGuard<'_, Contrail>) {
        contrail.events.push_back(BackendEvent::Devices);
        let wake = contrail.wake.clone();
        drop(contrail);
        if let Some(wake) = wake {
            wake();
        }
    }

    /// A socket is open.
    pub fn opened(&self, now: Millis, connection: u32, socket: SocketId) {
        lock(&self.0).drive(connection, |link| link.opened(now, socket), now);
    }

    /// A socket has delivered a frame.
    pub fn frame(&self, now: Millis, connection: u32, socket: SocketId, frame: Frame) {
        lock(&self.0).drive(connection, |link| link.frame(now, socket, frame), now);
    }

    /// A socket has closed, or could not be opened.
    pub fn closed(&self, now: Millis, connection: u32, socket: SocketId, code: Option<u16>) {
        lock(&self.0).drive(connection, |link| link.closed(now, socket, code), now);
    }

    /// An HTTP request has its answer, or failed without one.
    pub fn http_done(&self, now: Millis, connection: u32, id: u64, response: Option<HttpResponse>) {
        lock(&self.0).drive(connection, |link| link.http_done(now, id, response), now);
    }
}

impl Contrail {
    fn drive(&mut self, id: u32, call: impl FnOnce(&mut SenderLink), now: Millis) {
        if let Some(link) = self.links.get_mut(&id) {
            call(&mut link.engine);
            self.drain(id, now);
        }
    }

    fn start(&mut self, now: Millis, target: Target) -> Connection {
        let id = self.next_link;
        self.next_link += 1;
        let engine = SenderLink::new(self.identity.clone(), self.profile.clone(), target, now);
        self.links.insert(
            id,
            Link {
                engine,
                status: None,
                session: None,
                opening: None,
            },
        );
        self.drain(id, now);
        connection(id)
    }

    /// Tells the links where discovery has seen their receivers. A paired one can be
    /// connected to before it has been seen at all.
    fn follow(&mut self, now: Millis) {
        for receiver in std::mem::take(&mut self.moved) {
            let Some(direct) = self.nearby.get(&receiver).map(|found| found.direct.clone()) else {
                continue;
            };
            let links = self.links.iter();
            let links = links.filter(|(_, link)| *link.engine.receiver() == receiver);
            for id in links.map(|(id, _)| *id).collect::<Vec<_>>() {
                let news = |link: &mut SenderLink| {
                    link.set_addresses(now, &direct);
                    if matches!(link.phase(), Phase::Connecting | Phase::Reconnecting) {
                        link.hurry(now);
                    }
                };
                self.drive(id, news, now);
            }
        }
    }

    fn target(&self, id: &DeviceId, code: Option<&str>) -> Result<Target, BackendError> {
        let nearby = self.nearby.get(id);
        let mut direct = nearby
            .map(|device| device.direct.clone())
            .unwrap_or_default();
        // A scanned link works in the place of a code.
        let link = code.and_then(|code| PairingLink::parse(code).ok());
        if let Some(pairing) = self.pairings.get(id) {
            // It also says where the receiver is, on networks that do not.
            if let Some(link) = link.filter(|link| link.receiver == *id) {
                direct.extend(link.direct);
            }
            return Ok(Target::Paired {
                pairing: pairing.clone(),
                direct,
            });
        }
        let code = code.ok_or(BackendError::Code)?;
        if let Some(link) = link {
            return if link.receiver == *id {
                Ok(Target::Link(link))
            } else {
                Err(BackendError::Code)
            };
        }
        let code = TypedCode::parse(code).map_err(|_| BackendError::Code)?;
        let device = nearby.ok_or(BackendError::NotFound)?;
        if device.public_half.as_deref() != Some(code.public_half()) {
            return Err(BackendError::Code);
        }
        Ok(Target::Code {
            receiver: id.clone(),
            code,
            relay: device.relay.clone(),
            direct,
        })
    }

    /// Takes everything one link has to say, and sorts it.
    fn drain(&mut self, id: u32, now: Millis) {
        while let Some(output) = self.links.get_mut(&id).and_then(|link| link.engine.poll()) {
            match output {
                SenderOutput::Event(event) => self.link_event(id, event, now),
                output => {
                    match &output {
                        SenderOutput::Save(pairing) => {
                            self.pairings
                                .insert(pairing.receiver.clone(), pairing.clone());
                            self.events.push_back(BackendEvent::Devices);
                        }
                        SenderOutput::Forget(receiver) => {
                            self.pairings.remove(receiver);
                            self.events.push_back(BackendEvent::Devices);
                        }
                        _ => {}
                    }
                    self.io.push_back((id, output));
                }
            }
        }
        if self
            .links
            .get(&id)
            .is_some_and(|link| link.engine.phase() == Phase::Ended)
        {
            self.links.remove(&id);
        }
    }

    fn link_event(&mut self, id: u32, event: SenderEvent, now: Millis) {
        let Some(link) = self.links.get_mut(&id) else {
            return;
        };
        let state = |state| Some(BackendEvent::Connection(connection(id), state));
        let event = match event {
            SenderEvent::Phase(Phase::Ready) => state(ConnectionState::Ready),
            SenderEvent::Phase(Phase::Connecting | Phase::Reconnecting) => {
                state(ConnectionState::Connecting)
            }
            SenderEvent::Approval(PairState::Pending { method, .. }) => {
                let number = method == Some(ApprovalMethod::Number);
                state(ConnectionState::WaitingForApproval { number })
            }
            SenderEvent::Ended(failure) => state(ConnectionState::Ended(translate(&failure))),
            SenderEvent::Status(status) => {
                let playback = playback(&status, link.session.as_ref());
                link.status = Some(status);
                Some(BackendEvent::Playback(connection(id), playback))
            }
            SenderEvent::Answer {
                id: answered,
                result,
            } => match (link.opening.take_if(|(open, ..)| *open == answered), result) {
                (Some((_, sid, load)), Ok(_)) => {
                    link.session = Some(sid);
                    if let Some(load) = load {
                        link.engine.send(now, Body::MediaLoad(load));
                    }
                    None
                }
                (_, Ok(Body::RtcAnswer(answer))) => {
                    Some(BackendEvent::RtcAnswer(connection(id), answer))
                }
                (_, Ok(_)) => None,
                (_, Err(error)) => Some(BackendEvent::Refused(connection(id), refusal(error))),
            },
            SenderEvent::RtcIce(ice) => Some(BackendEvent::RtcCandidate(connection(id), ice)),
            SenderEvent::SessionClosed { sid, .. } => {
                link.session = link.session.take().filter(|own| *own != sid);
                None
            }
            _ => None,
        };
        self.events.extend(event);
    }

    fn command(&mut self, now: Millis, id: u32, command: Command) -> Result<(), BackendError> {
        let link = self.links.get_mut(&id).ok_or(BackendError::NotFound)?;
        let own = || link.session.clone().ok_or(BackendError::NotSupported);
        let body = match command {
            Command::Cast { cast, replace } => {
                let sid = SessionId::random(&mut self.rng);
                let running = link
                    .status
                    .as_ref()
                    .and_then(|status| status.session.as_ref());
                let takeover = running
                    .filter(|_| replace)
                    .map(|session| session.sid.clone());
                let (mode, title, load) = match cast {
                    Cast::Url {
                        url,
                        mime,
                        title,
                        poster,
                        start_at,
                    } => {
                        let load = MediaLoad {
                            sid: sid.clone(),
                            source: MediaSource::Url(url),
                            mime,
                            title: title.clone(),
                            poster,
                            start_at: Some(start_at).filter(|at| *at > 0),
                            paused: false,
                        };
                        (Mode::Url, title, Some(load))
                    }
                    Cast::Mirror { title } => (Mode::Mirror, title, None),
                };
                let open = SessionOpen {
                    sid: sid.clone(),
                    mode,
                    takeover,
                    title,
                };
                let open = link.engine.send(now, Body::SessionOpen(open));
                link.opening = Some((open, sid, load));
                self.drain(id, now);
                return Ok(());
            }
            Command::Play => Body::Play { sid: None },
            Command::Pause => Body::Pause { sid: None },
            Command::Seek(position) => Body::Seek {
                position,
                sid: None,
            },
            Command::Volume { level, muted } => Body::Volume { level, muted },
            Command::Stop => match own() {
                Ok(sid) => Body::SessionClose {
                    sid,
                    reason: CloseReason::Done,
                },
                Err(_) => Body::Stop { sid: None },
            },
            Command::ApprovalNumber(number) => Body::PairAnswer { number },
            Command::RtcOffer { generation, sdp } => Body::RtcOffer(RtcDescription {
                sid: own()?,
                generation,
                sdp,
            }),
            Command::RtcCandidate {
                generation,
                candidate,
                mid,
                mline,
            } => Body::RtcIce(RtcIce {
                sid: own()?,
                generation,
                candidate,
                mid,
                mline,
            }),
        };
        link.engine.send(now, body);
        self.drain(id, now);
        Ok(())
    }
}

fn connection(id: u32) -> Connection {
    Connection {
        system: SYSTEM.to_owned(),
        id,
    }
}

fn playback(status: &Status, own: Option<&SessionId>) -> Playback {
    let media = status.media.as_ref();
    Playback {
        state: status.state,
        own: status
            .session
            .as_ref()
            .is_some_and(|session| Some(&session.sid) == own),
        by: status
            .session
            .as_ref()
            .map(|session| session.owner_name.clone()),
        title: media.and_then(|media| media.title.clone()),
        position: media.map_or(0, |media| media.position),
        duration: media.and_then(|media| media.duration),
        seekable: media.is_some_and(|media| media.seekable),
        volume: status.volume,
        error: status.error.as_ref().map(|(code, _)| code.clone()),
    }
}

fn translate(failure: &Failure) -> BackendError {
    match failure {
        Failure::BadCode | Failure::RateLimited { .. } | Failure::Unpaired => BackendError::Code,
        Failure::Denied(_) | Failure::Closed(_) => BackendError::Refused,
        Failure::Busy => BackendError::Busy { by: None },
        Failure::Offline | Failure::Relay | Failure::Timeout => BackendError::Unreachable,
        Failure::Unsupported | Failure::Identity => BackendError::Other(failure.to_string()),
    }
}

fn refusal(error: CommandError) -> BackendError {
    match error {
        CommandError::Refused(refusal) => match refusal.code {
            ErrorCode::Busy => BackendError::Busy { by: refusal.owner },
            ErrorCode::NotSupported | ErrorCode::Unsupported | ErrorCode::Format => {
                BackendError::NotSupported
            }
            ErrorCode::WrongNumber => BackendError::Code,
            _ => BackendError::Other(refusal.message),
        },
        CommandError::NoAnswer | CommandError::Ended => BackendError::Unreachable,
        CommandError::TooLong => BackendError::Other(error.to_string()),
    }
}

impl Backend for ContrailBackend {
    fn system(&self) -> &str {
        SYSTEM
    }

    fn devices(&self) -> Vec<Device> {
        let contrail = lock(&self.0);
        let device = |id: &DeviceId, name: &str, kind: DeviceKind, abilities, needs_code| Device {
            key: DeviceKey {
                system: SYSTEM.to_owned(),
                id: id.to_string(),
            },
            name: name.to_owned(),
            kind,
            abilities,
            needs_code,
        };
        let nearby = contrail
            .nearby
            .values()
            .filter(|found| found.is_compatible())
            .map(|found| {
                let pairing = contrail.pairings.get(&found.id);
                let kind = pairing.map_or(DeviceKind::Display, |pairing| pairing.kind.clone());
                let abilities = Abilities {
                    url: found.modes.contains(&Mode::Url),
                    mirror: found.modes.contains(&Mode::Mirror),
                    file: found.modes.contains(&Mode::File),
                };
                device(&found.id, &found.name, kind, abilities, pairing.is_none())
            });
        // Paired ones can be reached through their relay. What they can do is known
        // for sure once they are connected.
        let far = contrail
            .pairings
            .values()
            .filter(|pairing| {
                pairing.relay.is_some() && !contrail.nearby.contains_key(&pairing.receiver)
            })
            .map(|pairing| {
                let abilities = Abilities {
                    url: true,
                    mirror: true,
                    file: true,
                };
                device(
                    &pairing.receiver,
                    &pairing.name,
                    pairing.kind.clone(),
                    abilities,
                    false,
                )
            });
        nearby.chain(far).collect()
    }

    fn connect(
        &mut self,
        now: Millis,
        device: &str,
        code: Option<&str>,
    ) -> Result<Connection, BackendError> {
        let mut contrail = lock(&self.0);
        let id = DeviceId::parse(device).map_err(|_| BackendError::NotFound)?;
        let target = contrail.target(&id, code)?;
        Ok(contrail.start(now, target))
    }

    fn command(
        &mut self,
        now: Millis,
        connection: &Connection,
        command: Command,
    ) -> Result<(), BackendError> {
        lock(&self.0).command(now, connection.id, command)
    }

    fn disconnect(&mut self, now: Millis, connection: &Connection) {
        lock(&self.0).drive(connection.id, |link| link.close(now), now);
    }

    fn poll(&mut self) -> Option<BackendEvent> {
        lock(&self.0).events.pop_front()
    }

    fn tick(&mut self, now: Millis) {
        let mut contrail = lock(&self.0);
        contrail.follow(now);
        for id in contrail.links.keys().copied().collect::<Vec<_>>() {
            contrail.drive(id, |link| link.tick(now), now);
        }
    }

    fn deadline(&self) -> Option<Millis> {
        let contrail = lock(&self.0);
        let links = contrail.links.values();
        links
            .filter_map(|link| link.engine.deadline())
            .chain((!contrail.moved.is_empty()).then_some(0))
            .min()
    }

    fn wake_with(&mut self, wake: Wake) {
        lock(&self.0).wake = Some(wake);
    }

    fn direct_address(&self, connection: &Connection) -> Option<IpAddr> {
        let contrail = lock(&self.0);
        let address = contrail
            .links
            .get(&connection.id)?
            .engine
            .direct_address()?;
        Some(address.parse::<SocketAddr>().ok()?.ip())
    }
}
