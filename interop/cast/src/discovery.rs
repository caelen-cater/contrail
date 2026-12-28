//! Finding Cast devices on the local network: `_googlecast._tcp`.
//!
//! What the record holds is in `cast/common/public/receiver_info.cc` of Open Screen.

use std::net::{IpAddr, SocketAddr};

use contrail_core::{message::DeviceKind, text::clean};
use mdns_sd::{IfKind, IfPredicate, ResolvedService, ServiceDaemon, instance_name_unescaped};

pub const SERVICE: &str = "_googlecast._tcp.local.";

const VIDEO_OUT: u64 = 1;

/// A device that was found.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Found {
    pub id: String,
    pub name: String,
    pub kind: DeviceKind,
    /// Whether it has a picture, or only sound.
    pub has_picture: bool,
    pub model: Option<String>,
    pub addresses: Vec<SocketAddr>,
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

fn read<'a>(
    instance: &str,
    txt: impl Fn(&str) -> Option<&'a str>,
    mut addresses: Vec<IpAddr>,
    port: u16,
) -> Option<Found> {
    // Those only mean something together with an interface.
    addresses.retain(|address| !matches!(address, IpAddr::V6(v6) if v6.is_unicast_link_local()));
    // Devices listen on both, and networks that pass on only the older one are common.
    addresses.sort();
    if addresses.is_empty() {
        return None;
    }
    let abilities = txt("ca").and_then(|sum| sum.parse::<u64>().ok());
    let has_picture = abilities.is_none_or(|sum| sum & VIDEO_OUT != 0);
    let id = txt("id").filter(|id| !id.is_empty()).unwrap_or(instance);
    let name = txt("fn")
        .filter(|name| !name.is_empty())
        .unwrap_or(instance);
    Some(Found {
        id: clean(id, 128),
        name: clean(name, contrail_core::text::MAX_NAME),
        kind: if has_picture {
            DeviceKind::Tv
        } else {
            DeviceKind::Other("speaker".to_owned())
        },
        has_picture,
        model: txt("md").map(|model| clean(model, 64)),
        addresses: addresses
            .into_iter()
            .map(|address| SocketAddr::new(address, port))
            .collect(),
    })
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    fn from(record: &[(&str, &'static str)], addresses: &[&str]) -> Option<Found> {
        let txt = |name: &str| {
            let mut record = record.iter();
            record
                .find(|(key, _)| *key == name)
                .map(|(_, value)| *value)
        };
        let addresses = addresses.iter().map(|text| text.parse().unwrap()).collect();
        read("Chromecast-0123", txt, addresses, 8009)
    }

    #[test]
    fn a_television_a_speaker_and_one_that_says_nothing() {
        let tv = from(
            &[("id", "ab12"), ("fn", "Kitchen TV"), ("ca", "463365")],
            &["fe80::1", "2001:db8::5", "192.168.1.20"],
        )
        .unwrap();
        assert_eq!((tv.id.as_str(), tv.name.as_str()), ("ab12", "Kitchen TV"));
        assert_eq!((tv.kind, tv.has_picture), (DeviceKind::Tv, true));
        let shown: Vec<_> = tv.addresses.iter().map(ToString::to_string).collect();
        assert_eq!(shown, ["192.168.1.20:8009", "[2001:db8::5]:8009"]);

        let speaker = from(
            &[("id", "cd"), ("fn", "Bath"), ("ca", "199172")],
            &["10.0.0.9"],
        );
        assert!(!speaker.unwrap().has_picture);

        let plain = from(&[], &["10.0.0.9"]).unwrap();
        assert_eq!((plain.id, plain.name, plain.has_picture), {
            ("Chromecast-0123".into(), "Chromecast-0123".into(), true)
        });
        assert_eq!(from(&[("id", "ab12")], &["fe80::1"]), None);
    }

    #[test]
    fn a_name_from_a_stranger_can_do_no_harm() {
        let odd = from(&[("id", "x"), ("fn", "TV\u{202e}\u{7}")], &["10.0.0.9"]).unwrap();
        assert_eq!(odd.name, "TV");
    }
}
