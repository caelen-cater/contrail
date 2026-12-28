//! Finding receivers on the local network, and being found. Feature `mdns`.
//!
//! PROTOCOL.md section 7 says what is in a record, and [`discovery`](crate::discovery)
//! reads and writes it.

use std::{collections::HashMap, net::IpAddr, time::Duration};

use mdns_sd::{
    HostnameResolutionEvent, IfKind, IfPredicate, Receiver as Events, ResolvedService,
    ServiceDaemon, ServiceEvent, ServiceInfo, instance_name_unescaped,
};
use thiserror::Error;

use crate::{
    discovery::{Advertisement, Discovered, SERVICE},
    ids::DeviceId,
};

/// The network does not let this device look for others, or be found. Links and typed
/// codes work without that.
#[derive(Debug, Error)]
#[error("local discovery does not work here: {0}")]
pub struct DiscoveryError(#[from] mdns_sd::Error);

fn daemon() -> Result<ServiceDaemon, DiscoveryError> {
    let daemon = ServiceDaemon::new()?;
    // Containers and virtual machines have networks that nobody casts to.
    let inside = |name: &str| {
        ["docker", "br-", "veth", "virbr", "vmnet"]
            .iter()
            .any(|prefix| name.starts_with(prefix))
    };
    daemon.disable_interface(vec![IfKind::LoopbackV4, IfKind::LoopbackV6])?;
    daemon.disable_interface(IfKind::Predicate(IfPredicate::new(move |interface| {
        inside(&interface.name)
    })))?;
    Ok(daemon)
}

/// Announces a receiver for as long as it lives.
pub struct Advertiser {
    daemon: ServiceDaemon,
    port: u16,
    shown: Option<(Advertisement, String)>,
}

impl Advertiser {
    /// `port` is where the receiver takes direct connections.
    pub fn new(port: u16) -> Result<Self, DiscoveryError> {
        Ok(Self {
            daemon: daemon()?,
            port,
            shown: None,
        })
    }

    /// Announces a receiver, or what has changed about it. Call it with
    /// [`Receiver::advertisement`](crate::receiver::Receiver::advertisement) at each
    /// new offer.
    pub fn show(&mut self, advertisement: &Advertisement) -> Result<(), DiscoveryError> {
        if self
            .shown
            .as_ref()
            .is_some_and(|(shown, _)| shown == advertisement)
        {
            return Ok(());
        }
        // Not the machine's own name, which its system may announce with other
        // addresses.
        let host = format!("contrail-{}.local.", advertisement.id);
        let txt = advertisement.txt();
        let service = ServiceInfo::new(
            SERVICE,
            advertisement.instance(),
            &host,
            "",
            self.port,
            &txt[..],
        )?
        .enable_addr_auto();
        let name = service.get_fullname().to_owned();
        if let Some((_, old)) = self.shown.take_if(|(_, old)| *old != name) {
            self.daemon.unregister(&old)?;
        }
        self.daemon.register(service)?;
        self.shown = Some((advertisement.clone(), name));
        Ok(())
    }
}

impl Drop for Advertiser {
    fn drop(&mut self) {
        // Says goodbye, so that the receiver leaves the lists at once.
        if let Ok(done) = self.daemon.shutdown() {
            let _ = done.recv_timeout(Duration::from_millis(500));
        }
    }
}

/// For how many milliseconds an address is asked for: at once, and after one and three
/// seconds.
const ASK_FOR: u64 = 5_000;

/// News from the local network.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Nearby {
    /// A receiver is there, or something about it has changed.
    Found(Discovered),
    /// A receiver has gone.
    Lost(DeviceId),
}

/// Looks for receivers for as long as it lives.
pub struct Browser {
    daemon: ServiceDaemon,
    events: Events<ServiceEvent>,
    /// The device behind each service, because a goodbye only has the service's name.
    names: HashMap<String, DeviceId>,
    /// Computers whose address is being asked for. It is as long as somebody listens.
    asked: HashMap<String, Events<HostnameResolutionEvent>>,
}

impl Browser {
    /// Starts looking.
    pub fn new() -> Result<Self, DiscoveryError> {
        let daemon = daemon()?;
        let events = daemon.browse(SERVICE)?;
        Ok(Self {
            daemon,
            events,
            names: HashMap::new(),
            asked: HashMap::new(),
        })
    }

    /// The next news, or nothing when none came in this time.
    pub fn next_within(&mut self, time: Duration) -> Option<Nearby> {
        let until = std::time::Instant::now() + time;
        loop {
            let left = until.saturating_duration_since(std::time::Instant::now());
            let event = self.events.recv_timeout(left).ok()?;
            if let Some(news) = self.read(event) {
                return Some(news);
            }
        }
    }

    /// The next news. Nothing when there will be no more.
    pub async fn next(&mut self) -> Option<Nearby> {
        loop {
            let event = self.events.recv_async().await.ok()?;
            if let Some(news) = self.read(event) {
                return Some(news);
            }
        }
    }

    fn read(&mut self, event: ServiceEvent) -> Option<Nearby> {
        match event {
            ServiceEvent::ServiceResolved(service) => {
                let found = discovered(&service)?;
                self.ask_for_address(&service.host, found.direct.is_empty());
                self.names
                    .insert(service.fullname.clone(), found.id.clone());
                Some(Nearby::Found(found))
            }
            ServiceEvent::ServiceRemoved(_, name) => {
                let id = self.names.remove(&name)?;
                // After a change of name the same device is there twice for a moment.
                (!self.names.values().any(|other| *other == id)).then_some(Nearby::Lost(id))
            }
            _ => None,
        }
    }
}

impl Browser {
    /// What is said over IPv6 has only addresses of IPv6 in it, and where that comes first
    /// it is one that no URL can name. For the library an address is an address, so it does
    /// not ask for another one by itself.
    fn ask_for_address(&mut self, host: &str, is_missing: bool) {
        if !is_missing {
            self.asked.remove(host);
        } else if let Ok(answers) = self.daemon.resolve_hostname(host, Some(ASK_FOR)) {
            self.asked.insert(host.to_owned(), answers);
        }
    }
}

impl Drop for Browser {
    fn drop(&mut self) {
        let _ = self.daemon.shutdown();
    }
}

fn discovered(service: &ResolvedService) -> Option<Discovered> {
    let instance = service
        .fullname
        .strip_suffix(SERVICE)?
        .trim_end_matches('.');
    let txt: Vec<(String, String)> = service
        .txt_properties
        .iter()
        .map(|property| (property.key().to_owned(), property.val_str().to_owned()))
        .collect();
    let mut direct: Vec<String> = service
        .addresses
        .iter()
        .filter_map(|address| match address.to_ip_addr() {
            IpAddr::V4(address) => Some(format!("{address}:{}", service.port)),
            // Those only mean something together with an interface, which a URL cannot
            // name.
            IpAddr::V6(address) if address.is_unicast_link_local() => None,
            IpAddr::V6(address) => Some(format!("[{address}]:{}", service.port)),
        })
        .collect();
    direct.sort();
    Discovered::from_txt(&instance_name_unescaped(instance), &txt, &direct)
}
