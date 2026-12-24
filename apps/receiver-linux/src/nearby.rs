//! Tells apps on the same network that this receiver is here (PROTOCOL.md, section 7).

use contrail_core::discovery::Advertisement;
use mdns_sd::{IfKind, IfPredicate, ServiceDaemon, ServiceInfo};

const SERVICE: &str = "_contrail._tcp.local.";

pub struct Nearby {
    daemon: ServiceDaemon,
    port: u16,
    shown: Option<Vec<(String, String)>>,
}

impl Nearby {
    /// `None` when this machine cannot do it, which only costs the list in apps:
    /// codes and QR codes work without.
    pub fn start(port: u16) -> Option<Self> {
        let started = ServiceDaemon::new().and_then(|daemon| {
            let inside = |name: &str| {
                ["docker", "br-", "veth", "virbr"]
                    .iter()
                    .any(|prefix| name.starts_with(prefix))
            };
            daemon.disable_interface(vec![IfKind::LoopbackV4, IfKind::LoopbackV6])?;
            daemon.disable_interface(IfKind::Predicate(IfPredicate::new(move |interface| {
                inside(&interface.name)
            })))?;
            Ok(daemon)
        });
        match started {
            Ok(daemon) => Some(Self {
                daemon,
                port,
                shown: None,
            }),
            Err(error) => {
                tracing::warn!(%error, "apps on this network will not find this display by themselves");
                None
            }
        }
    }

    /// Announces the receiver, or what has changed about it.
    pub fn advertise(&mut self, advertisement: &Advertisement) {
        let txt = advertisement.txt();
        if self.shown.as_ref() == Some(&txt) {
            return;
        }
        // Not the name of the machine, which its own system may be announcing.
        let host = format!("contrail-{}.local.", &advertisement.id.as_str()[..8]);
        let properties: Vec<(&str, &str)> = txt
            .iter()
            .map(|(key, value)| (key.as_str(), value.as_str()))
            .collect();
        let service = ServiceInfo::new(
            SERVICE,
            advertisement.instance(),
            &host,
            "",
            self.port,
            &properties[..],
        );
        match service.and_then(|service| self.daemon.register(service.enable_addr_auto())) {
            Ok(()) => self.shown = Some(txt),
            Err(error) => tracing::warn!(%error, "could not announce this display"),
        }
    }
}

impl Drop for Nearby {
    fn drop(&mut self) {
        // Sends the goodbye, so that the display leaves lists at once.
        if let Ok(done) = self.daemon.shutdown() {
            let _ = done.recv_timeout(std::time::Duration::from_millis(500));
        }
    }
}
