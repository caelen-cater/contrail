//! Every display there is, whatever it speaks.

use std::{
    collections::BTreeMap,
    net::IpAddr,
    path::PathBuf,
    sync::{Arc, Mutex, PoisonError},
    time::Duration,
};

use anyhow::{Context, Result, bail};
use contrail_core::{
    backend::{
        BackendError, BackendEvent, Command, Connection, ContrailIo, Device, DeviceKey, Hub,
        contrail,
    },
    mdns::{Browser, Nearby},
    message::{Caps, DeviceKind, Mode, Profile},
    net::{HubHandle, HubUpdate, Net, TlsOptions},
    pairing::PairingLink,
};
#[cfg(feature = "airplay")]
use contrail_interop_airplay::{self as airplay, AirPlayIo, Change};
#[cfg(feature = "google-cast")]
use contrail_interop_cast::{self as cast, CastIo};
use tokio::{
    sync::mpsc,
    time::{Instant, timeout, timeout_at},
};

use crate::{store::Store, words::THE_DISPLAY};

/// Everybody is asked at once, and again after one, three and seven seconds.
const PATIENCE: Duration = Duration::from_secs(8);
/// After the second time, whoever is on this network has most likely answered.
const SETTLED: Duration = Duration::from_secs(2);

/// The Contrail displays that this network has shown, by their keys, and whether with an
/// address.
type Seen = Arc<Mutex<BTreeMap<String, bool>>>;

pub struct Displays {
    pub hub: HubHandle,
    updates: mpsc::UnboundedReceiver<HubUpdate>,
    store: Store,
    began: Instant,
    seen: Seen,
    #[cfg(feature = "google-cast")]
    cast: CastIo,
    #[cfg(feature = "airplay")]
    airplay: AirPlayIo,
    #[cfg(feature = "airplay")]
    changes: mpsc::UnboundedReceiver<Change>,
}

/// A display to connect to.
pub struct Choice {
    pub key: DeviceKey,
    pub name: String,
    /// What takes the place of a typed code.
    pub code: Option<String>,
    pub needs_code: bool,
}

impl From<Device> for Choice {
    fn from(device: Device) -> Self {
        Self {
            key: device.key,
            name: device.name,
            code: None,
            needs_code: device.needs_code,
        }
    }
}

impl Choice {
    /// Whether what plays there ends as soon as this computer leaves.
    pub fn needs_company(&self) -> bool {
        self.key.system == "airplay"
    }
}

impl Displays {
    pub async fn new(state: Option<PathBuf>) -> Result<Self> {
        let store = Store::open(state)?;
        let profile = Profile {
            name: this_computer(),
            kind: DeviceKind::Desktop,
            app: concat!("contrail-send/", env!("CARGO_PKG_VERSION")).to_owned(),
            caps: Caps {
                modes: vec![Mode::Url],
                ..Caps::default()
            },
        };
        let mut hub = Hub::new();
        let (backend, io) = contrail(store.identity()?, profile, store.pairings());
        hub.add(backend);
        #[cfg(feature = "google-cast")]
        let cast = {
            let (backend, cast) = contrail_interop_cast::google_cast();
            hub.add(backend);
            cast
        };
        #[cfg(feature = "airplay")]
        let (airplay, changes) = {
            let (backend, airplay, changes) = airplay::airplay(&this_computer(), store.airplay());
            hub.add(backend);
            (airplay, changes)
        };
        let net = Net::new(&TlsOptions::default())?;
        let (hub, updates) = net.run_hub(hub, io.clone());
        let seen = Seen::default();
        let looks = [
            look(io, seen.clone()),
            #[cfg(feature = "google-cast")]
            cast.look().map_err(|error| error.to_string()),
            #[cfg(feature = "airplay")]
            airplay.look().map_err(|error| error.to_string()),
        ];
        // What stops one stops them all.
        if let Some(error) = looks.into_iter().find_map(Result::err) {
            eprintln!("Displays cannot be found by themselves here, only by address: {error}");
        }
        Ok(Self {
            hub,
            updates,
            store,
            began: Instant::now(),
            seen,
            #[cfg(feature = "google-cast")]
            cast,
            #[cfg(feature = "airplay")]
            airplay,
            #[cfg(feature = "airplay")]
            changes,
        })
    }

    /// The next thing that happens. Nothing only at the very end.
    pub async fn next(&mut self) -> Option<BackendEvent> {
        loop {
            let update = self.updates.recv().await?;
            self.keep_changes();
            match update {
                HubUpdate::Event(event) => return Some(event),
                // A guest is known for only as long as this program runs.
                HubUpdate::Save(pairing) if pairing.guest => {}
                HubUpdate::Save(pairing) => {
                    if let Err(error) = self.store.save(&pairing) {
                        eprintln!("The display will ask again next time: {error}");
                    }
                }
                HubUpdate::Forget(display) => self.store.forget(&display),
            }
        }
    }

    /// Something that was agreed on comes before the news that it was.
    fn keep_changes(&mut self) {
        #[cfg(feature = "airplay")]
        while let Ok(change) = self.changes.try_recv() {
            if let Err(error) = self.store.change_airplay(&change) {
                eprintln!("The display will ask again next time: {error}");
            }
        }
    }

    pub async fn list(&self) -> Vec<Device> {
        let devices = self.hub.with(|hub, _| hub.devices()).await;
        devices.unwrap_or_default()
    }

    /// Listens for a while, and gives everything that was there.
    pub async fn look(&mut self, time: Duration) -> Vec<Device> {
        let _ = timeout(time, async { while self.next().await.is_some() {} }).await;
        self.list().await
    }

    /// Finds a display by its name, the link behind its QR code, or its address.
    pub async fn find(&mut self, wanted: &str) -> Result<Choice> {
        if wanted.contains("://") {
            let link = PairingLink::parse(wanted)
                .context("This link is not complete. Copy the one behind the QR code again.")?;
            let key = DeviceKey {
                system: "contrail".to_owned(),
                id: link.receiver.to_string(),
            };
            let name = self.name(&key).await;
            return Ok(Choice {
                key,
                name: name.unwrap_or_else(|| THE_DISPLAY.to_owned()),
                code: Some(wanted.to_owned()),
                needs_code: true,
            });
        }
        if let Some(address) = address(wanted)
            && let Some(key) = self.add(wanted, address).await
        {
            return Ok(Choice {
                key,
                name: wanted.to_owned(),
                code: None,
                needs_code: false,
            });
        }
        let settled = self.began + SETTLED;
        let over = Instant::now() + PATIENCE;
        loop {
            let now = Instant::now();
            match pick(&self.list().await, wanted, now >= settled) {
                Pick::One(device) => return Ok((*device).into()),
                Pick::Several(names) => bail!(
                    "Several displays have {wanted} in their name: {}. Use the whole name.",
                    names.join(", ")
                ),
                Pick::None if now >= over => break,
                Pick::None => {}
            }
            let look_again = if now < settled { settled } else { over };
            let news =
                async { while !matches!(self.next().await, Some(BackendEvent::Devices) | None) {} };
            let _ = timeout_at(look_again, news).await;
        }
        let list = self.list().await;
        if list.is_empty() {
            bail!(
                "There is no display on this network, or it hides them. Use the link behind the display's QR code in place of its name."
            );
        }
        let names: Vec<_> = list.iter().map(|device| device.name.as_str()).collect();
        bail!(
            "There is no display named {wanted}. These are here: {}.",
            names.join(", ")
        );
    }

    /// What a display calls itself, if it is in the list.
    pub async fn name(&self, display: &DeviceKey) -> Option<String> {
        let list = self.list().await;
        let device = list.into_iter().find(|device| device.key == *display);
        device.map(|device| device.name)
    }

    /// Whether a display is on this network. Displays that were met before are in the list
    /// without that, because there may be a way to them through the internet.
    pub fn is_here(&self, display: &DeviceKey) -> bool {
        let seen = self.seen.lock().unwrap_or_else(PoisonError::into_inner);
        display.system != "contrail" || seen.contains_key(&display.id)
    }

    fn has_address(&self, display: &DeviceKey) -> bool {
        let seen = self.seen.lock().unwrap_or_else(PoisonError::into_inner);
        seen.get(&display.id) == Some(&true)
    }

    /// What is at an address has to be tried out.
    #[allow(unused_variables, clippy::unused_async)]
    async fn add(&self, name: &str, address: std::net::SocketAddr) -> Option<DeviceKey> {
        #[cfg(feature = "airplay")]
        if airplay::is_airplay(address).await {
            return Some(self.airplay.add(name, address));
        }
        #[cfg(feature = "google-cast")]
        return Some(self.cast.add(name, address));
        #[cfg(not(feature = "google-cast"))]
        None
    }

    pub async fn connect(&self, choice: &Choice) -> Result<Connection, BackendError> {
        let (key, code) = (choice.key.clone(), choice.code.clone());
        let connected = self
            .hub
            .with(move |hub, now| hub.connect(now, &key, code.as_deref()))
            .await;
        connected.unwrap_or(Err(BackendError::Unreachable))
    }

    pub async fn command(&self, on: &Connection, command: Command) -> Result<(), BackendError> {
        let on = on.clone();
        let sent = self
            .hub
            .with(move |hub, now| hub.command(now, &on, command));
        sent.await.unwrap_or(Ok(()))
    }

    /// Whether an AirPlay device has been let in with a code before. One that asks for it
    /// again may be another one. Contrail displays prove who they are in any case.
    #[allow(unused_variables)]
    pub fn knows(&self, choice: &Choice) -> bool {
        #[cfg(feature = "airplay")]
        return choice.key.system == airplay::SYSTEM && self.airplay.knows(&choice.key);
        #[cfg(not(feature = "airplay"))]
        false
    }

    /// Lets go of what was agreed on with a device. False if there is nothing of that kind.
    #[allow(unused_variables)]
    pub fn forget(&mut self, choice: &Choice) -> bool {
        let is_known = self.knows(choice);
        #[cfg(feature = "airplay")]
        if is_known {
            self.airplay.forget(&choice.key);
            self.keep_changes();
        }
        is_known
    }

    /// What kind of device it is, without saying whose.
    pub fn describe(&self, device: &DeviceKey) -> String {
        match device.system.as_str() {
            #[cfg(feature = "airplay")]
            airplay::SYSTEM => {
                let about = self.airplay.describe(device);
                format!("AirPlay, {}", about.unwrap_or_default())
            }
            #[cfg(feature = "google-cast")]
            cast::SYSTEM => {
                let model = self.cast.model(device);
                format!(
                    "Google Cast, {}",
                    model.as_deref().unwrap_or("model unknown")
                )
            }
            _ => "A Contrail display".to_owned(),
        }
    }

    /// What was said lately to the devices and by them, where that is known.
    pub fn trace(&self) -> Vec<String> {
        #[cfg(feature = "airplay")]
        return self.airplay.trace();
        #[cfg(not(feature = "airplay"))]
        Vec::new()
    }

    #[cfg(feature = "google-cast")]
    pub fn mirror_cast(
        &self,
        on: &Connection,
        what: cast::MirrorOffer,
    ) -> Result<(cast::Frames, mpsc::UnboundedReceiver<cast::MirrorEvent>), BackendError> {
        self.cast.mirror(on, what)
    }

    #[cfg(feature = "airplay")]
    pub fn mirror_airplay(
        &self,
        on: &Connection,
        what: airplay::MirrorOffer,
    ) -> Result<
        (
            airplay::Frames,
            mpsc::UnboundedReceiver<airplay::MirrorEvent>,
        ),
        BackendError,
    > {
        self.airplay.mirror(on, what)
    }

    /// Connects once more, straight over this network, as soon as the display has shown up
    /// on it. A connection that was made before that stays on its way through the internet.
    /// Nothing if the display does not show up.
    pub async fn come_closer(
        &mut self,
        on: &Connection,
        choice: &Choice,
    ) -> Option<Result<Connection, BackendError>> {
        let until = self.began + PATIENCE;
        let here = async {
            while !self.has_address(&choice.key) {
                self.next().await?;
            }
            Some(())
        };
        timeout_at(until, here).await.ok().flatten()?;
        self.leave(on).await;
        Some(self.connect(choice).await)
    }

    pub async fn direct_address(&self, on: &Connection) -> Option<IpAddr> {
        let on = on.clone();
        let address = self.hub.with(move |hub, _| hub.direct_address(&on));
        address.await.flatten()
    }

    /// Ends a connection, and waits until that has been said.
    pub async fn leave(&mut self, on: &Connection) {
        let on = on.clone();
        self.hub
            .with(move |hub, now| hub.disconnect(now, &on))
            .await;
        self.look(Duration::from_millis(300)).await;
    }
}

/// Keeps looking for Contrail displays.
fn look(io: ContrailIo, seen: Seen) -> Result<(), String> {
    let mut browser = Browser::new().map_err(|error| error.to_string())?;
    tokio::spawn(async move {
        while let Some(news) = browser.next().await {
            let seen = || seen.lock().unwrap_or_else(PoisonError::into_inner);
            match news {
                Nearby::Found(display) => {
                    seen().insert(display.id.to_string(), !display.direct.is_empty());
                    io.found(display);
                }
                Nearby::Lost(display) => {
                    seen().remove(display.as_str());
                    io.lost(&display);
                }
            }
        }
    });
    Ok(())
}

/// What a name leads to.
#[derive(Debug)]
enum Pick {
    One(Box<Device>),
    /// Their names.
    Several(Vec<String>),
    None,
}

/// The device with this name, or the only one that has it as a part of its own. That one
/// only once the network has settled: the one with exactly this name may not have
/// answered yet.
fn pick(devices: &[Device], wanted: &str, settled: bool) -> Pick {
    let wanted = wanted.to_lowercase();
    let name = |device: &&Device| device.name.to_lowercase();
    if let Some(device) = devices.iter().find(|device| name(device) == wanted) {
        return Pick::One(Box::new(device.clone()));
    }
    let like: Vec<_> = devices
        .iter()
        .filter(|device| settled && name(device).contains(&wanted))
        .collect();
    match like[..] {
        [] => Pick::None,
        [device] => Pick::One(Box::new(device.clone())),
        _ => Pick::Several(like.iter().map(|device| device.name.clone()).collect()),
    }
}

fn address(text: &str) -> Option<std::net::SocketAddr> {
    let bare = text.parse::<IpAddr>().map(|address| (address, 0).into());
    bare.or_else(|_| text.parse()).ok()
}

fn this_computer() -> String {
    let name = std::process::Command::new("hostname").output();
    let name = name.map(|output| String::from_utf8_lossy(&output.stdout).into_owned());
    match name.unwrap_or_default().trim() {
        "" => "A computer".to_owned(),
        name => name.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use contrail_core::backend::Abilities;

    fn devices(names: &[&str]) -> Vec<Device> {
        let device = |name: &&str| Device {
            key: DeviceKey {
                system: "contrail".to_owned(),
                id: (*name).to_owned(),
            },
            name: (*name).to_owned(),
            kind: DeviceKind::Tv,
            abilities: Abilities::default(),
            needs_code: true,
        };
        names.iter().map(device).collect()
    }

    fn picked(names: &[&str], wanted: &str, settled: bool) -> Option<String> {
        match pick(&devices(names), wanted, settled) {
            Pick::One(device) => Some(device.name),
            _ => None,
        }
    }

    #[test]
    fn a_whole_name_is_taken_at_once_and_never_for_another() {
        assert_eq!(picked(&["Oslo TV"], "oslo", false), None);
        assert_eq!(
            picked(&["Oslo TV", "Oslo"], "oslo", false).as_deref(),
            Some("Oslo")
        );
        assert_eq!(
            picked(&["Oslo TV"], "oslo", true).as_deref(),
            Some("Oslo TV")
        );
    }

    #[test]
    fn several_with_the_same_part_are_named() {
        let names = ["Living room", "Living room 2", "Attic"];
        assert!(matches!(
            pick(&devices(&names), "living", false),
            Pick::None
        ));
        let Pick::Several(like) = pick(&devices(&names), "living", true) else {
            panic!("one of two was taken");
        };
        assert_eq!(like, names[..2]);
        assert!(matches!(pick(&devices(&names), "bed", true), Pick::None));
    }
}
