//! Google Cast devices as a [`Backend`] of `contrail-core`.
//!
//! ```no_run
//! # use contrail_core::{backend::{Hub, contrail}, identity::Identity, net::{Net, TlsOptions}};
//! # async fn example(profile: contrail_core::message::Profile) -> Result<(), Box<dyn std::error::Error>> {
//! let mut hub = Hub::new();
//! let (backend, contrail_io) = contrail(Identity::generate(), profile, vec![]);
//! hub.add(backend);
//! let (backend, cast_io) = contrail_interop_cast::google_cast();
//! hub.add(backend);
//! cast_io.look()?;
//! let (hub, updates) = Net::new(&TlsOptions::default())?.run_hub(hub, contrail_io);
//! # Ok(()) }
//! ```
//!
//! From there on a Chromecast is one more [`Device`] in [`Hub::devices`], and takes the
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
    ids::SessionId,
    message::DeviceKind,
    rng::Rng,
};
use mdns_sd::ServiceEvent;
use thiserror::Error;
use tokio::{runtime::Handle, sync::mpsc};
use tokio_rustls::rustls::ClientConfig;

use crate::{discovery::Found, link::Link, socket::Order};

mod discovery;
mod link;
mod media;
mod socket;
#[cfg(feature = "mirror")]
mod stream;
mod wire;

#[cfg(feature = "mirror")]
pub use stream::{Codec, Frame, Frames, Limits, MirrorEvent, MirrorOffer};

/// What a [`DeviceKey`] and a [`Connection`] of this backend have as their `system`.
pub const SYSTEM: &str = "google-cast";
const DEFAULT_PORT: u16 = 8009;

/// The network does not let this device look for others. An address still works.
#[derive(Debug, Error)]
#[error("local discovery does not work here: {0}")]
pub struct DiscoveryError(#[from] mdns_sd::Error);

/// Makes the backend, and the end of it that has to do with finding devices.
///
/// # Panics
///
/// When it is not called on a tokio runtime, which it goes on to use.
pub fn google_cast() -> (Box<dyn Backend>, CastIo) {
    let shared = Shared(Arc::new(Mutex::new(State {
        known: BTreeMap::new(),
        links: BTreeMap::new(),
        next_link: 1,
        events: VecDeque::new(),
        wake: None,
        tls: socket::tls(),
        runtime: Handle::current(),
    })));
    (Box::new(CastBackend(shared.clone())), CastIo(shared))
}

/// Tells the backend which devices there are.
#[derive(Clone)]
pub struct CastIo(Shared);

struct CastBackend(Shared);

#[derive(Clone)]
struct Shared(Arc<Mutex<State>>);

struct State {
    known: BTreeMap<String, Found>,
    links: BTreeMap<u32, Running>,
    next_link: u32,
    events: VecDeque<BackendEvent>,
    wake: Option<Wake>,
    tls: Arc<ClientConfig>,
    runtime: Handle,
}

struct Running {
    orders: mpsc::UnboundedSender<Order>,
    address: Option<IpAddr>,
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

impl CastIo {
    /// Starts looking for devices on the local network, for as long as the backend lives.
    pub fn look(&self) -> Result<(), DiscoveryError> {
        let daemon = discovery::daemon()?;
        let events = daemon.browse(discovery::SERVICE)?;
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
                        if let Some(found) = discovery::found(&service) {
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

    /// Says what can be sent of a live screen, and gives the end where the frames go in
    /// and what the device wants of the encoder. The mirror itself starts with
    /// [`Cast::Mirror`], before this or after. The device has room for one: a second one
    /// ends the first.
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
        let (frames, events, feed) = stream::feed();
        link.and_then(|link| link.orders.send(Order::Mirror(what, feed)).ok())
            .ok_or(BackendError::NotFound)?;
        Ok((frames, events))
    }

    /// The maker's name for what the device is, such as `Chromecast Ultra`.
    pub fn model(&self, device: &DeviceKey) -> Option<String> {
        let state = self.0.lock();
        state.known.get(&device.id)?.model.clone()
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
            kind: DeviceKind::Tv,
            has_picture: true,
            model: None,
            addresses: vec![address],
        });
        key(id)
    }
}

fn key(id: String) -> DeviceKey {
    DeviceKey {
        system: SYSTEM.to_owned(),
        id,
    }
}

impl Backend for CastBackend {
    fn system(&self) -> &str {
        SYSTEM
    }

    fn devices(&self) -> Vec<Device> {
        let device = |found: &Found| Device {
            key: key(found.id.clone()),
            name: found.name.clone(),
            kind: found.kind.clone(),
            abilities: Abilities {
                url: true,
                mirror: found.has_picture && cfg!(feature = "mirror"),
                file: true,
            },
            needs_code: false,
        };
        self.0.lock().known.values().map(device).collect()
    }

    fn connect(
        &mut self,
        _: Millis,
        device: &str,
        _: Option<&str>,
    ) -> Result<Connection, BackendError> {
        let mut state = self.0.lock();
        let found = state.known.get(device).ok_or(BackendError::NotFound)?;
        let addresses = found.addresses.clone();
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

        let itself = connection.clone();
        let me = format!("sender-{}", SessionId::random(&mut Rng::system()));
        let (here, there) = (self.0.clone(), self.0.clone());
        let reached = move |address: SocketAddr| {
            if let Some(link) = here.lock().links.get_mut(&id) {
                link.address = Some(address.ip());
            }
        };
        let (tls, last) = (state.tls.clone(), self.0.clone());
        state.runtime.spawn(async move {
            let make = |now| Link::new(itself, me, now);
            let tell = move |event| there.tell(event);
            socket::run(tls, addresses, make, queue, reached, tell).await;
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
            Command::ApprovalNumber(_)
            | Command::RtcOffer { .. }
            | Command::RtcCandidate { .. } => Err(BackendError::NotSupported),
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

impl Drop for CastBackend {
    fn drop(&mut self) {
        for link in self.0.lock().links.values() {
            let _ = link.orders.send(Order::Close);
        }
    }
}
