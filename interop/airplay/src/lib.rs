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
        Abilities, Backend, BackendError, BackendEvent, Cast, Command, Connection, Device,
        DeviceKey, Wake,
    },
    message::DeviceKind,
};
use mdns_sd::ServiceEvent;
use thiserror::Error;
use tokio::{runtime::Handle, sync::mpsc};

use crate::{
    device::{About, Door, Found},
    link::{Home, Link, Order},
};

mod control;
mod crypto;
mod device;
mod link;
mod media;
mod pairing;
mod plist;
mod srp;
mod tlv;
#[cfg(test)]
mod vectors;
mod wire;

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
    /// The device with this name does not know this computer any more.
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
        runtime: Handle::current(),
    })));
    let backend = Box::new(AirPlayBackend(shared.clone()));
    (backend, AirPlayIo(shared), receiver)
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
    runtime: Handle,
}

struct Running {
    orders: mpsc::UnboundedSender<Order>,
    address: Option<IpAddr>,
}

impl State {
    fn pairing(&self, id: &str, key: Option<[u8; 32]>) -> Option<&Pairing> {
        let mut pairings = self.pairings.iter();
        pairings.find(|pairing| pairing.device == id || Some(pairing.key) == key)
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

    fn lost(&self, id: &str) {
        if self.lock().known.remove(id).is_some() {
            self.tell(BackendEvent::Devices);
        }
    }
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

    fn save(&self, pairing: Pairing) {
        let mut state = self.shared.lock();
        state
            .pairings
            .retain(|known| known.device != pairing.device && known.key != pairing.key);
        state.pairings.push(pairing.clone());
        let _ = state.changes.send(Change::Save(pairing));
    }

    fn forget(&self, device: &str) {
        let mut state = self.shared.lock();
        state.pairings.retain(|known| known.device != device);
        let _ = state.changes.send(Change::Forget(device.to_owned()));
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
            while let Ok(event) = events.recv_async().await {
                let Some(shared) = shared.upgrade().map(Shared) else {
                    break;
                };
                match event {
                    ServiceEvent::ServiceResolved(service) => {
                        if let Some(found) = device::found(&service) {
                            names.insert(service.fullname.clone(), found.id.clone());
                            shared.found(found);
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

    /// What a device is, in words for a report: its maker, model and version, and nothing
    /// about whose it is.
    pub fn describe(&self, device: &DeviceKey) -> Option<String> {
        let state = self.0.lock();
        Some(state.known.get(&device.id)?.about.describe())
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
                mirror: false,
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
            Command::RtcOffer { .. }
            | Command::RtcCandidate { .. }
            | Command::Cast {
                cast: Cast::Mirror { .. },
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
