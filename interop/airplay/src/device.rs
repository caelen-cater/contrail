//! What a device says of itself, on the network (`_airplay._tcp`) and when it is asked.
//!
//! The numbers of the features and the flags are from pyatv and tvpipe, see
//! interop/README.md.

use std::net::{IpAddr, SocketAddr};

use contrail_core::text::{MAX_NAME, clean};
use mdns_sd::{IfKind, IfPredicate, ResolvedService, ServiceDaemon, instance_name_unescaped};

use crate::plist::{Map, Value};

pub const SERVICE: &str = "_airplay._tcp.local.";

const VIDEO: u32 = 0;
const SCREEN: u32 = 7;
/// Video on the televisions of other makers.
const VIDEO_TOO: u32 = 49;
/// Any of these stands for HomeKit pairing.
const HOMEKIT: [u32; 4] = [38, 43, 46, 48];

const SHOWS_CODE: u32 = 1 << 3;
const HAS_PASSWORD: u32 = 1 << 7;
const PAIRS_ONCE: u32 = 1 << 9;
/// Something is on that came from another device.
const IN_USE: u32 = 1 << 17;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Features(pub u64);

impl Features {
    /// `0xLOW` or `0xLOW,0xHIGH`, where the zeros in front of LOW may be missing.
    fn read(text: &str) -> Option<Self> {
        let word = |text: &str| u32::from_str_radix(text.trim().strip_prefix("0x")?, 16).ok();
        let (low, high) = text.split_once(',').unwrap_or((text, "0x0"));
        Some(Self(u64::from(word(high)?) << 32 | u64::from(word(low)?)))
    }

    fn has(self, bit: u32) -> bool {
        self.0 >> bit & 1 == 1
    }

    pub fn has_picture(self) -> bool {
        self.has(VIDEO) || self.has(VIDEO_TOO)
    }

    fn has_homekit(self) -> bool {
        HOMEKIT.iter().any(|bit| self.has(*bit))
    }

    /// Whether it can show a live screen of this sender, which only knows the keys that
    /// HomeKit pairing gives.
    pub fn can_mirror(self) -> bool {
        self.has(SCREEN) && self.has_homekit()
    }
}

/// How a device lets others in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Door {
    /// It knows nothing of pairing.
    Open,
    /// It takes everybody on its network. If it does not after all, it shows a code.
    Everybody,
    /// It shows a code, once.
    Code,
    /// Its owner has given it a password.
    Password,
}

/// A device that was found, or was added by its address.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Found {
    pub id: String,
    pub name: String,
    pub about: About,
    pub addresses: Vec<SocketAddr>,
}

/// What it is and what it wants.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct About {
    pub features: Features,
    flags: u32,
    /// Its long-term key, as it claims.
    pub key: Option<[u8; 32]>,
    pub maker: Option<String>,
    pub model: Option<String>,
    /// The version of its AirPlay.
    pub version: Option<String>,
    /// It takes only the people in its Apple Home, or only its owner.
    pub is_private: bool,
}

impl About {
    pub fn door(&self) -> Door {
        let has = |flag| self.flags & flag != 0;
        let is_apples = self
            .model
            .as_ref()
            .is_some_and(|model| model.starts_with("AppleTV"));
        match self.features.has_homekit() {
            _ if has(SHOWS_CODE) => Door::Code,
            true if has(HAS_PASSWORD) => Door::Password,
            // Other makers say so too, and mostly mean the first time for each device,
            // which they do not insist on.
            true if has(PAIRS_ONCE) && is_apples => Door::Code,
            true => Door::Everybody,
            false => Door::Open,
        }
    }

    pub fn is_in_use(&self) -> bool {
        self.flags & IN_USE != 0
    }

    /// Reads the answer to `GET /info`, which is newer than what was found.
    pub fn update(&mut self, info: &Map) {
        if let Some(features) = info.whole("features") {
            self.features = Features(features as u64);
        }
        if let Some(flags) = info.whole("statusFlags") {
            self.flags = flags as u32;
        }
        if let Some(key) = info.data("pk").and_then(|key| key.try_into().ok()) {
            self.key = Some(key);
        }
        let text = |name| info.text(name).map(|text| clean(text, 64));
        self.maker = text("manufacturer").or(self.maker.take());
        self.model = text("model").or(self.model.take());
        self.version = text("sourceVersion").or(self.version.take());
    }

    /// For a report: no name, no address.
    pub fn describe(&self) -> String {
        let known = [&self.maker, &self.model].into_iter().flatten();
        let mut words: Vec<_> = known.map(String::as_str).collect();
        if words.is_empty() {
            words.push("model unknown");
        }
        let version = self.version.as_deref().unwrap_or("unknown");
        format!(
            "{}, version {version}, features {:#x}, flags {:#x}",
            words.join(" "),
            self.features.0,
            self.flags,
        )
    }
}

/// The volume that `GET /info` tells, in decibels.
pub fn volume(info: &Map) -> Option<f64> {
    match info.get("isMuted") {
        Some(Value::Bool(true)) => Some(crate::media::SILENT),
        _ => info.number("initialVolume"),
    }
}

pub fn daemon() -> Result<ServiceDaemon, mdns_sd::Error> {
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

pub fn found(service: &ResolvedService) -> Option<Found> {
    let instance = service.fullname.strip_suffix(SERVICE)?;
    let instance = instance_name_unescaped(instance.trim_end_matches('.'));
    let txt = |name: &str| service.txt_properties.get_property_val_str(name);
    let addresses = service.addresses.iter().map(|address| address.to_ip_addr());
    read(&instance, txt, addresses.collect(), service.port)
}

/// A device whose record has not come with its name and address, or never does.
pub fn unknown(service: &ResolvedService) -> Option<Found> {
    let instance = service.fullname.strip_suffix(SERVICE)?;
    let instance = instance_name_unescaped(instance.trim_end_matches('.'));
    let is_known = service
        .txt_properties
        .get_property_val_str("features")
        .is_some();
    let addresses = service.addresses.iter().map(|address| address.to_ip_addr());
    let addresses = sorted(addresses.collect(), service.port);
    (!is_known && !addresses.is_empty()).then(|| Found {
        id: clean(&instance, 64),
        name: clean(&instance, MAX_NAME),
        about: About::default(),
        addresses,
    })
}

fn sorted(mut addresses: Vec<IpAddr>, port: u16) -> Vec<SocketAddr> {
    // Those only mean something together with an interface.
    addresses.retain(|address| !matches!(address, IpAddr::V6(v6) if v6.is_unicast_link_local()));
    addresses.sort();
    let addresses = addresses.into_iter();
    addresses
        .map(|address| SocketAddr::new(address, port))
        .collect()
}

fn read<'a>(
    instance: &str,
    txt: impl Fn(&str) -> Option<&'a str>,
    addresses: Vec<IpAddr>,
    port: u16,
) -> Option<Found> {
    let addresses = sorted(addresses, port);
    let features = txt("features").and_then(Features::read)?;
    if addresses.is_empty() || !features.has_picture() {
        return None;
    }
    let text = |name| {
        let text: Option<&str> = txt(name);
        text.map(|text| clean(text, 64))
            .filter(|text| !text.is_empty())
    };
    let flags = text("flags").or_else(|| text("sf")).unwrap_or_default();
    let flags = u32::from_str_radix(flags.trim_start_matches("0x"), 16).unwrap_or(0);
    let password = text("pw").is_some_and(|text| text == "1" || text == "true");
    Some(Found {
        id: text("deviceid").unwrap_or_else(|| clean(instance, 64)),
        name: clean(instance, MAX_NAME),
        about: About {
            features,
            flags: if password {
                flags | HAS_PASSWORD
            } else {
                flags
            },
            key: txt("pk").and_then(key),
            maker: text("manufacturer"),
            model: text("model"),
            version: text("srcvers"),
            is_private: txt("acl") == Some("1") || txt("act") == Some("2"),
        },
        addresses,
    })
}

fn key(hex: &str) -> Option<[u8; 32]> {
    let bytes = hex.as_bytes().chunks(2).map(|pair| {
        let pair = std::str::from_utf8(pair).ok()?;
        u8::from_str_radix(pair, 16).ok()
    });
    bytes.collect::<Option<Vec<_>>>()?.try_into().ok()
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    fn from(record: &[(&str, &'static str)]) -> Option<Found> {
        let txt = |name: &str| {
            let mut record = record.iter();
            record
                .find(|(key, _)| *key == name)
                .map(|(_, value)| *value)
        };
        let addresses = ["fe80::1", "192.168.1.20"].map(|text| text.parse().unwrap());
        read("Living room", txt, addresses.to_vec(), 7000)
    }

    /// The first two as pyatv and dart_cast have written them down from real devices.
    #[test]
    fn an_apple_tv_another_television_and_a_speaker() {
        let apple = from(&[
            ("deviceid", "02:11:22:33:44:55"),
            ("features", "0x4A7FDFD5,0x3C177FDE"),
            ("flags", "0x644"),
            ("model", "AppleTV6,2"),
            (
                "pk",
                "0101010101010101010101010101010101010101010101010101010101010101",
            ),
        ])
        .unwrap();
        assert_eq!(apple.about.features.0, 0x3c17_7fde_4a7f_dfd5);
        assert_eq!(apple.about.door(), Door::Code);
        assert_eq!(apple.about.key, Some([1; 32]));
        assert!(apple.about.features.can_mirror());
        assert_eq!(apple.addresses.len(), 1);

        // Its LOW has only six digits.
        let other = from(&[
            ("features", "0x7F8AD0,0xBCF46"),
            ("flags", "0x244"),
            ("manufacturer", "TCL"),
        ])
        .unwrap();
        assert_eq!(other.about.features.0, 0x000b_cf46_007f_8ad0);
        assert_eq!(other.about.door(), Door::Everybody);
        assert_eq!(other.id, "Living room");

        let speaker = from(&[("features", "0x4A7FCA00,0x3C356BD0"), ("flags", "0x4")]);
        // The number of the first picture feature is not in it, but that of the second.
        assert_eq!(
            speaker.map(|speaker| speaker.about.features.has(VIDEO)),
            None
        );
    }

    #[test]
    fn a_real_apple_tv_describes_itself() {
        let info = crate::vectors::named("an Apple TV describes itself").get("info");
        let info = crate::plist::read(&info).unwrap();
        let mut about = About::default();
        about.update(&info);
        assert_eq!(about.features.0, 0x3c17_7fde_4a7f_dfd5);
        assert_eq!((about.door(), about.is_in_use()), (Door::Code, false));
        assert_eq!(about.model.as_deref(), Some("AppleTV6,2"));
        assert_eq!(about.version.as_deref(), Some("960.13.1"));
        assert_eq!(volume(&info), Some(0.0));
    }

    #[test]
    fn a_device_says_whom_it_lets_in() {
        let door = |flags: u32, features: u64| {
            About {
                features: Features(features),
                flags,
                ..About::default()
            }
            .door()
        };
        let homekit = 1 << 48;
        assert_eq!(door(0x4c4, homekit), Door::Password);
        assert_eq!(door(0x4cc, homekit), Door::Code);
        assert_eq!(door(0x4, homekit), Door::Everybody);
        assert_eq!(door(0x4, 1), Door::Open);
        assert_eq!(door(0x80, 1), Door::Open);
    }

    #[test]
    fn what_it_says_when_asked_counts_for_more() {
        let mut about = from(&[("features", "0x1"), ("model", "A")]).unwrap().about;
        about.update(&Map::from([
            ("features", (-1_i64).into()),
            ("statusFlags", 0x20644_i64.into()),
            ("pk", vec![2; 32].into()),
        ]));
        assert!(about.is_in_use() && about.features.can_mirror());
        assert_eq!(about.key, Some([2; 32]));
        assert_eq!(about.model.as_deref(), Some("A"));
    }
}
