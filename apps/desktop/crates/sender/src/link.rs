//! One conversation with one display: the engine of `contrail-core`, with sockets and a
//! clock.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr, UdpSocket};
use std::time::{Duration, Instant};

use contrail_core::Millis;
use contrail_core::address::RelayAddress;
use contrail_core::identity::Identity;
use contrail_core::message::{Body, Profile};
use contrail_core::pairing::Pairing;
use contrail_core::receiver::SocketId;
use contrail_core::sender::{Path, SenderEvent, SenderLink, SenderOutput, Target};
use contrail_display::wire::{Wire, WireEvent};
use tokio::sync::mpsc;

/// What the link wants its owner to do.
#[derive(Debug)]
#[allow(clippy::large_enum_variant)]
pub enum Said {
    Save(Pairing),
    Forget,
    Event(SenderEvent),
}

pub struct Link {
    engine: SenderLink,
    wire: Wire,
    inbox: mpsc::Receiver<WireEvent>,
    started: Instant,
    /// Where the open sockets lead.
    open: HashMap<SocketId, String>,
    relay: Option<RelayAddress>,
}

impl Link {
    /// With `hold`, a display that does not know us is found but asks nobody until
    /// `proceed`.
    pub fn new(
        identity: Identity,
        profile: Profile,
        target: Target,
        hold: bool,
    ) -> anyhow::Result<Self> {
        let relay = match &target {
            Target::Link(link) => link.relay.clone(),
            Target::Code { relay, .. } => relay.clone(),
            Target::Paired { pairing, .. } => pairing.relay.clone(),
        };
        let host = relay.as_ref().map(RelayAddress::host_value);
        let (wire, inbox) = Wire::new(host.as_deref(), None)?;
        let mut engine = SenderLink::new(identity, profile, target, 0);
        if hold {
            engine.hold();
        }
        Ok(Self {
            engine,
            wire,
            inbox,
            started: Instant::now(),
            open: HashMap::new(),
            relay,
        })
    }

    fn now(&self) -> Millis {
        self.started.elapsed().as_millis() as Millis
    }

    /// Waits for the network or the clock, and tells the engine. Nothing is lost when this
    /// is dropped halfway.
    pub async fn turn(&mut self) {
        let due = self
            .engine
            .deadline()
            .map(|at| self.started + Duration::from_millis(at));
        let sleep = async {
            match due {
                Some(at) => tokio::time::sleep_until(at.into()).await,
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            Some(event) = self.inbox.recv() => {
                let now = self.now();
                match event {
                    WireEvent::Opened(socket) => self.engine.opened(now, socket),
                    WireEvent::Frame(socket, frame) => self.engine.frame(now, socket, frame),
                    WireEvent::Closed(socket, code) => {
                        self.open.remove(&socket);
                        self.engine.closed(now, socket, code);
                    }
                    WireEvent::Http(id, response) => self.engine.http_done(now, id, response),
                }
            }
            () = sleep => {
                let now = self.now();
                self.engine.tick(now);
            }
        }
    }

    /// Does what the engine wants done on the network, and gives what it says to us.
    pub fn poll(&mut self) -> Option<Said> {
        loop {
            match self.engine.poll()? {
                SenderOutput::Open { socket, url } => {
                    self.open.insert(socket, url.clone());
                    self.wire.open(socket, url);
                }
                SenderOutput::Send { socket, frame } => {
                    if !self.wire.send(socket, frame) {
                        self.open.remove(&socket);
                        self.engine.closed(self.now(), socket, None);
                    }
                }
                SenderOutput::Close { socket, code } => {
                    self.open.remove(&socket);
                    self.wire.close(socket, code);
                }
                SenderOutput::Http(request) => self.wire.http(request),
                SenderOutput::Save(pairing) => return Some(Said::Save(pairing)),
                SenderOutput::Forget(_) => return Some(Said::Forget),
                SenderOutput::Event(event) => return Some(Said::Event(event)),
            }
        }
    }

    pub fn send(&mut self, body: Body) -> u64 {
        self.engine.send(self.now(), body)
    }

    pub fn forget(&mut self) -> u64 {
        self.engine.forget(self.now())
    }

    pub fn rename(&mut self, name: &str) {
        self.engine.rename(self.now(), name);
    }

    pub fn proceed(&mut self) {
        self.engine.proceed(self.now());
    }

    pub fn hurry(&mut self) {
        self.engine.hurry(self.now());
    }

    pub fn fetch_ice_servers(&mut self) {
        self.engine.fetch_ice_servers(self.now());
    }

    pub fn set_addresses(&mut self, addresses: &[String]) {
        self.engine.set_addresses(self.now(), addresses);
    }

    /// The address of this computer that the display is talking to, when no relay is in
    /// between.
    pub fn local_address(&self) -> Option<IpAddr> {
        if self.engine.path() != Some(Path::Direct) {
            return None;
        }
        let relay = self
            .relay
            .as_ref()
            .map(|relay| relay.socket_url(self.engine.receiver()));
        let direct = self
            .open
            .values()
            .find(|url| Some(*url) != relay.as_ref())?;
        let host = direct.strip_prefix("ws://")?.split('/').next()?;
        way_to(host.parse().ok()?)
    }

    /// Says goodbye. The rest of it goes out on its own.
    pub fn close(mut self) {
        self.engine.close(self.now());
        while self.poll().is_some() {}
        tokio::spawn(async move { self.wire.finish().await });
    }
}

/// Which address of this computer leads to another one. Nothing is sent for that.
fn way_to(other: SocketAddr) -> Option<IpAddr> {
    let any: SocketAddr = if other.is_ipv4() {
        ([0, 0, 0, 0], 0).into()
    } else {
        ([0u16; 8], 0).into()
    };
    let socket = UdpSocket::bind(any).ok()?;
    socket.connect(other).ok()?;
    Some(socket.local_addr().ok()?.ip())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_way_to_this_computer_is_this_computer() {
        let here: SocketAddr = "127.0.0.1:27272".parse().unwrap();
        assert_eq!(way_to(here), Some(here.ip()));
    }
}
