//! AirPlay devices as a [`Backend`] of `contrail-core`, for systems that have no AirPlay
//! of their own.
//!
//! ```no_run
//! # use contrail_core::{backend::{Hub, contrail}, identity::Identity, net::{Net, TlsOptions}};
//! # async fn example(profile: contrail_core::message::Profile) -> Result<(), Box<dyn std::error::Error>> {
//! let mut hub = Hub::new();
//! let (backend, contrail_io) = contrail(Identity::generate(), profile, vec![]);
//! hub.add(backend);
//! let saved = vec![];                     // Pairing::from_bytes(..) of every one
//! let (backend, airplay_io, mut changes) = contrail_interop_airplay::airplay("My computer", saved);
//! hub.add(backend);
//! airplay_io.look()?;
//! let (hub, updates) = Net::new(&TlsOptions::default())?.run_hub(hub, contrail_io);
//! # Ok(()) }
//! ```
//!
//! From there on an Apple TV is one more [`Device`] in [`Hub::devices`], and takes the
//! same commands as a Contrail display. It does its own I/O, on tokio.
//!
//! [`Hub::devices`]: contrail_core::backend::Hub::devices
#![forbid(unsafe_code)]
#![warn(missing_docs)]

use std::{
    collections::{BTreeMap, VecDeque},
    net::{IpAddr, SocketAddr},
    sync::{Arc, Mutex, MutexGuard, PoisonError},
};

use contrail_core::{
    Millis,
    backend::{
        Abilities, Backend, BackendError, BackendEvent, Command, Connection, Device, DeviceKey,
        Wake,
    },
    message::DeviceKind,
    text::clean,
};
use mdns_sd::ServiceEvent;
use thiserror::Error;
use tokio::{runtime::Handle, sync::mpsc};

use crate::{
    control::Trace,
    device::{About, Door, Found},
    link::{Home, Link, Order},
};

mod control;
mod crypto;
mod device;
mod link;
mod media;
#[cfg(feature = "mirror")]
mod mirror;
mod pairing;
mod plist;
mod srp;
mod tlv;
#[cfg(test)]
mod vectors;
mod wire;

pub use link::{CHANGED, PRIVATE, SHUT_OUT};
#[cfg(feature = "mirror")]
pub use mirror::{Frame, Frames, MirrorEvent, MirrorOffer};
pub use pairing::Pairing;

/// What a [`DeviceKey`] and a [`Connection`] of this backend have as their `system`.
pub const SYSTEM: &str = "airplay";
const DEFAULT_PORT: u16 = 7000;

/// The network does not let this device look for others. An address still works.
#[derive(Debug, Error)]
#[error("local discovery does not work here: {0}")]
pub struct DiscoveryError(#[from] mdns_sd::Error);

/// What has to be there the next time, so that no code has to be typed again.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Change {
    /// Keep this in place of what there was for the same device.
    Save(Pairing),
    /// What there was for the device with this name is of no more use.
    Forget(String),
}

/// Makes the backend, the end of it that has to do with finding devices, and what there
/// is to store. Devices list this computer as `name`.
///
/// # Panics
///
/// When it is not called on a tokio runtime, which it goes on to use.
pub fn airplay(
    name: &str,
    pairings: Vec<Pairing>,
) -> (Box<dyn Backend>, AirPlayIo, mpsc::UnboundedReceiver<Change>) {
    let (changes, receiver) = mpsc::unbounded_channel();
    let shared = Shared(Arc::new(Mutex::new(State {
        name: name.to_owned(),
        known: BTreeMap::new(),
        pairings,
        changes,
        links: BTreeMap::new(),
        next_link: 1,
        events: VecDeque::new(),
        wake: None,
        trace: Trace::default(),
        runtime: Handle::current(),
    })));
    let backend = Box::new(AirPlayBackend(shared.clone()));
    (backend, AirPlayIo(shared), receiver)
}

/// Whether an AirPlay device answers at an address, for a program that was given one and not
/// told what is there. Port 0 stands for the usual one.
pub async fn is_airplay(mut address: SocketAddr) -> bool {
    if address.port() == 0 {
        address.set_port(DEFAULT_PORT);
    }
    let mut rng = contrail_core::rng::Rng::system();
    let asked = async {
        let trace = control::Trace::default();
        let mut device = control::Control::dial(&[address], trace, &mut rng).await?;
        device.info().await
    };
    let answer = tokio::time::timeout(std::time::Duration::from_secs(3), asked).await;
    matches!(answer, Ok(Ok(_) | Err(control::Trouble::Status(_))))
}

/// Tells the backend which devices there are.
#[derive(Clone)]
pub struct AirPlayIo(Shared);

struct AirPlayBackend(Shared);

#[derive(Clone)]
struct Shared(Arc<Mutex<State>>);

struct State {
    name: String,
    known: BTreeMap<String, Found>,
    pairings: Vec<Pairing>,
    changes: mpsc::UnboundedSender<Change>,
    links: BTreeMap<u32, Running>,
    next_link: u32,
    events: VecDeque<BackendEvent>,
    wake: Option<Wake>,
    trace: Trace,
    runtime: Handle,
}

struct Running {
    orders: mpsc::UnboundedSender<Order>,
    address: Option<IpAddr>,
}

impl State {
    fn pairing(&self, id: &str, key: Option<[u8; 32]>) -> Option<&Pairing> {
        let find = |fits: &dyn Fn(&Pairing) -> bool| self.pairings.iter().find(|its| fits(its));
        find(&|pairing| pairing.device == id).or_else(|| find(&|its| Some(its.key) == key))
    }

    fn known_as(&self, device: &DeviceKey) -> Option<&Pairing> {
        let found = self.known.get(&device.id);
        self.pairing(&device.id, found.and_then(|found| found.about.key))
    }

    /// Drops every pairing that is not to be kept.
    fn retain(&mut self, keep: impl Fn(&Pairing) -> bool) {
        for gone in self.pairings.extract_if(.., |pairing| !keep(pairing)) {
            let _ = self.changes.send(Change::Forget(gone.device));
        }
    }
}

impl Shared {
    // A panic in another thread leaves nothing half done that matters here.
    fn lock(&self) -> MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn tell(&self, event: BackendEvent) {
        let mut state = self.lock();
        state.events.push_back(event);
        let wake = state.wake.clone();
        drop(state);
        if let Some(wake) = wake {
            wake();
        }
    }

    fn found(&self, found: Found) {
        let is_news = {
            let mut state = self.lock();
            let old = state.known.insert(found.id.clone(), found.clone());
            old.as_ref() != Some(&found)
        };
        if is_news {
            self.tell(BackendEvent::Devices);
        }
    }

    /// The same for a service, by its full name. One that was asked itself may have had
    /// another name until its record came.
    fn serves(&self, names: &mut BTreeMap<String, String>, service: String, found: Found) {
        let old = names.insert(service, found.id.clone());
        if let Some(old) = old.filter(|old| !names.values().any(|id| id == old)) {
            self.lost(&old);
        }
        self.found(found);
    }

    fn lost(&self, id: &str) {
        if self.lock().known.remove(id).is_some() {
            self.tell(BackendEvent::Devices);
        }
    }
}

/// Asks a device for what is usually in its record.
async fn ask(mut device: Found) -> Option<Found> {
    let mut rng = contrail_core::rng::Rng::system();
    let trace = Trace::default();
    let control = control::Control::dial(&device.addresses, trace, &mut rng).await;
    let info = control.ok()?.info().await.ok()?;
    device.about.update(&info);
    if let Some(id) = info.text("deviceID") {
        device.id = clean(id, 64);
    }
    device.about.features.has_picture().then_some(device)
}

/// What a link sees of the backend.
struct Guest {
    shared: Shared,
    link: u32,
}

impl Home for Guest {
    fn tell(&self, event: BackendEvent) {
        self.shared.tell(event);
    }

    fn reached(&self, address: SocketAddr) {
        if let Some(link) = self.shared.lock().links.get_mut(&self.link) {
            link.address = Some(address.ip());
        }
    }

    fn pairing(&self, id: &str, key: Option<[u8; 32]>) -> Option<Pairing> {
        self.shared.lock().pairing(id, key).cloned()
    }

    fn learnt(&self, id: &str, about: &About) {
        let known = self.shared.lock().known.get(id).cloned();
        if let Some(known) = known {
            let about = about.clone();
            self.shared.found(Found { about, ..known });
        }
    }

    fn save(&self, pairing: Pairing) {
        let mut state = self.shared.lock();
        state
            .pairings
            .retain(|known| known.device != pairing.device);
        // The same one under another name, such as its address.
        state.retain(|known| known.key != pairing.key);
        state.pairings.push(pairing.clone());
        let _ = state.changes.send(Change::Save(pairing));
    }
}

impl AirPlayIo {
    /// Starts looking for devices on the local network, for as long as the backend lives.
    pub fn look(&self) -> Result<(), DiscoveryError> {
        let daemon = device::daemon()?;
        let events = daemon.browse(device::SERVICE)?;
        // Weak, so that the search ends with the backend.
        let shared = Arc::downgrade(&self.0.0);
        let runtime = self.0.lock().runtime.clone();
        runtime.spawn(async move {
            // The device behind each service, because a goodbye has only its name.
            let mut names = BTreeMap::new();
            let (asked, mut answers) = mpsc::unbounded_channel();
            loop {
                let event = tokio::select! {
                    event = events.recv_async() => event,
                    Some((service, found)) = answers.recv() => {
                        if let Some(shared) = shared.upgrade().map(Shared)
                            && !names.contains_key(&service)
                        {
                            shared.serves(&mut names, service, found);
                        }
                        continue;
                    }
                };
                let (Ok(event), Some(shared)) = (event, shared.upgrade().map(Shared)) else {
                    break;
                };
                match event {
                    ServiceEvent::ServiceResolved(service) => {
                        if let Some(found) = device::found(&service) {
                            shared.serves(&mut names, service.fullname.clone(), found);
                        } else if let Some(unknown) = device::unknown(&service) {
                            let asked = asked.clone();
                            tokio::spawn(async move {
                                if let Some(found) = ask(unknown).await {
                                    let _ = asked.send((service.fullname.clone(), found));
                                }
                            });
                        }
                    }
                    ServiceEvent::ServiceRemoved(_, name) => {
                        if let Some(id) = names.remove(&name)
                            && !names.values().any(|other| *other == id)
                        {
                            shared.lost(&id);
                        }
                    }
                    _ => {}
                }
            }
            let _ = daemon.shutdown();
        });
        Ok(())
    }

    /// Says what is going to be sent of a live screen, and gives the end where the frames
    /// go in and what the device wants of the encoder. The live screen itself starts with
    /// [`Cast::Mirror`], after this. The device has room for one: a second one ends the
    /// first.
    ///
    /// [`Cast::Mirror`]: contrail_core::backend::Cast::Mirror
    #[cfg(feature = "mirror")]
    pub fn mirror(
        &self,
        connection: &Connection,
        what: MirrorOffer,
    ) -> Result<(Frames, mpsc::UnboundedReceiver<MirrorEvent>), BackendError> {
        let state = self.0.lock();
        let link = state.links.get(&connection.id);
        let link = link.filter(|_| connection.system == SYSTEM);
        let (frames, events, feed) = mirror::feed(what);
        link.and_then(|link| link.orders.send(Order::Mirror(feed)).ok())
            .ok_or(BackendError::NotFound)?;
        Ok((frames, events))
    }

    /// Adds a device by its address, for networks that do not let devices find each
    /// other. Port 0 stands for the usual one.
    pub fn add(&self, name: &str, mut address: SocketAddr) -> DeviceKey {
        if address.port() == 0 {
            address.set_port(DEFAULT_PORT);
        }
        let id = address.to_string();
        self.0.found(Found {
            id: id.clone(),
            name: name.to_owned(),
            about: About::default(),
            addresses: vec![address],
        });
        key(id)
    }

    /// Whether this computer has been paired with a device. If it then wants a code all the
    /// same, it is not certain that it is still the same one.
    pub fn knows(&self, device: &DeviceKey) -> bool {
        self.0.lock().known_as(device).is_some()
    }

    /// Forgets a device, so that it is let in as a new one. This is for a person to decide,
    /// who knows that it has been reset or replaced. What follows is a [`Change::Forget`].
    pub fn forget(&self, device: &DeviceKey) {
        let mut state = self.0.lock();
        while let Some(name) = state.known_as(device).map(|known| known.device.clone()) {
            state.retain(|known| known.device != name);
        }
    }

    /// What a device is, in words for a report: its maker, model and version, and nothing
    /// about whose it is.
    pub fn describe(&self, device: &DeviceKey) -> Option<String> {
        let state = self.0.lock();
        Some(state.known.get(&device.id)?.about.describe())
    }
}

impl AirPlayIo {
    /// What devices were asked lately and what they answered, for a report: names of
    /// requests, numbers and nothing else. The next call starts anew.
    pub fn trace(&self) -> Vec<String> {
        self.0.lock().trace.take()
    }
}

fn key(id: String) -> DeviceKey {
    DeviceKey {
        system: SYSTEM.to_owned(),
        id,
    }
}

impl Backend for AirPlayBackend {
    fn system(&self) -> &str {
        SYSTEM
    }

    fn devices(&self) -> Vec<Device> {
        let state = self.0.lock();
        let device = |found: &Found| Device {
            key: key(found.id.clone()),
            name: found.name.clone(),
            kind: DeviceKind::Tv,
            abilities: Abilities {
                url: true,
                mirror: cfg!(feature = "mirror") && found.about.features.can_mirror(),
                file: true,
            },
            // A code that the device shows is asked for when it shows it.
            needs_code: found.about.door() == Door::Password
                && state.pairing(&found.id, found.about.key).is_none(),
        };
        state.known.values().map(device).collect()
    }

    fn connect(
        &mut self,
        _: Millis,
        device: &str,
        code: Option<&str>,
    ) -> Result<Connection, BackendError> {
        let mut state = self.0.lock();
        let found = state.known.get(device).ok_or(BackendError::NotFound)?;
        let found = found.clone();
        if found.about.is_private && state.pairing(&found.id, found.about.key).is_none() {
            return Err(BackendError::Other(link::PRIVATE.to_owned()));
        }
        let id = state.next_link;
        state.next_link += 1;
        let (orders, queue) = mpsc::unbounded_channel();
        let running = Running {
            orders,
            address: None,
        };
        state.links.insert(id, running);
        let connection = Connection {
            system: SYSTEM.to_owned(),
            id,
        };
        let link = Link {
            connection: connection.clone(),
            found,
            code: code.map(str::to_owned),
            name: state.name.clone(),
            orders: queue,
            trace: state.trace.clone(),
            home: Arc::new(Guest {
                shared: self.0.clone(),
                link: id,
            }),
        };
        let last = self.0.clone();
        state.runtime.spawn(async move {
            link.run().await;
            last.lock().links.remove(&id);
        });
        Ok(connection)
    }

    fn command(
        &mut self,
        _: Millis,
        connection: &Connection,
        command: Command,
    ) -> Result<(), BackendError> {
        let state = self.0.lock();
        let link = state
            .links
            .get(&connection.id)
            .ok_or(BackendError::NotFound)?;
        match command {
            Command::RtcOffer { .. } | Command::RtcCandidate { .. } => {
                Err(BackendError::NotSupported)
            }
            #[cfg(not(feature = "mirror"))]
            Command::Cast {
                cast: contrail_core::backend::Cast::Mirror { .. },
                ..
            } => Err(BackendError::NotSupported),
            command => link
                .orders
                .send(Order::Command(command))
                .map_err(|_| BackendError::NotFound),
        }
    }

    /// Unlike elsewhere, a film ends with the connection: an AirPlay device plays only
    /// for as long as its sender is there.
    fn disconnect(&mut self, _: Millis, connection: &Connection) {
        if let Some(link) = self.0.lock().links.get(&connection.id) {
            let _ = link.orders.send(Order::Close);
        }
    }

    fn poll(&mut self) -> Option<BackendEvent> {
        self.0.lock().events.pop_front()
    }

    fn tick(&mut self, _: Millis) {}

    /// Its tasks keep their own time.
    fn deadline(&self) -> Option<Millis> {
        None
    }

    fn wake_with(&mut self, wake: Wake) {
        self.0.lock().wake = Some(wake);
    }

    fn direct_address(&self, connection: &Connection) -> Option<IpAddr> {
        self.0.lock().links.get(&connection.id)?.address
    }
}

impl Drop for AirPlayBackend {
    fn drop(&mut self) {
        for link in self.0.lock().links.values() {
            let _ = link.orders.send(Order::Close);
        }
    }
}
