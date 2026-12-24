//! What a receiver says about itself on the local network (PROTOCOL.md section 7).
//!
//! These are the names and values. The `mdns` feature has the sockets.

use crate::{
    address::{RelayAddress, direct_address},
    envelope::VERSION,
    ids::DeviceId,
    message::Mode,
    text::{MAX_NAME, clean, cut},
};

/// The DNS-SD service type.
pub const SERVICE: &str = "_contrail._tcp.local.";
/// The port a receiver listens on when it is free.
pub const DEFAULT_PORT: u16 = 27_272;
/// The longest DNS label, and so the longest instance name.
const MAX_LABEL: usize = 63;

/// What a receiver advertises.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Advertisement {
    /// The device ID.
    pub id: DeviceId,
    /// The display name.
    pub name: String,
    /// The key fingerprint.
    pub fingerprint: String,
    /// The modes it has.
    pub modes: Vec<Mode>,
    /// Its relay.
    pub relay: Option<RelayAddress>,
    /// The public half of the typed code that is shown now.
    pub public_half: Option<String>,
}

impl Advertisement {
    /// The instance name: the display name, as much of it as DNS allows.
    pub fn instance(&self) -> &str {
        cut(&self.name, MAX_LABEL)
    }

    /// The TXT record.
    pub fn txt(&self) -> Vec<(String, String)> {
        let modes: Vec<&str> = self.modes.iter().map(Mode::as_str).collect();
        let mut txt = vec![
            ("v", VERSION.to_string()),
            ("id", self.id.to_string()),
            ("n", self.name.clone()),
            ("fp", self.fingerprint.clone()),
            ("c", modes.join(",")),
        ];
        txt.extend(self.relay.as_ref().map(|relay| ("r", relay.to_string())));
        txt.extend(self.public_half.clone().map(|half| ("pc", half)));
        txt.into_iter()
            .map(|(key, value)| (key.to_owned(), value))
            .collect()
    }
}

/// A receiver found on the local network. Nothing in it is proven: a handshake shows
/// who is really there.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Discovered {
    /// The device ID.
    pub id: DeviceId,
    /// The display name, fit to show.
    pub name: String,
    /// The key fingerprint.
    pub fingerprint: Option<String>,
    /// The protocol versions it speaks.
    pub protocol: Vec<u64>,
    /// The modes it has.
    pub modes: Vec<Mode>,
    /// Its relay.
    pub relay: Option<RelayAddress>,
    /// The public half of its typed code.
    pub public_half: Option<String>,
    /// Where it listens, as `<address>:<port>`.
    pub direct: Vec<String>,
}

impl Discovered {
    /// Reads a TXT record. `None` when it names no device. Unknown keys and values
    /// that make no sense are left out.
    pub fn from_txt(instance: &str, txt: &[(String, String)], direct: &[String]) -> Option<Self> {
        let value = |name: &str| {
            txt.iter()
                .find(|(key, _)| key.eq_ignore_ascii_case(name))
                .map(|(_, value)| value.as_str())
        };
        let list = |name: &str| value(name).unwrap_or_default().split(',').map(str::trim);
        Some(Self {
            id: DeviceId::parse(value("id")?).ok()?,
            name: clean(value("n").unwrap_or(instance), MAX_NAME),
            fingerprint: value("fp").filter(|fp| fp.len() == 43).map(str::to_owned),
            protocol: list("v")
                .filter_map(|version| version.parse().ok())
                .collect(),
            modes: list("c")
                .filter(|mode| !mode.is_empty())
                .map(Mode::parse)
                .collect(),
            relay: value("r").and_then(|relay| RelayAddress::parse(relay).ok()),
            public_half: value("pc")
                .filter(|half| crate::pairing::is_public_half(half))
                .map(str::to_owned),
            direct: direct
                .iter()
                .filter_map(|address| direct_address(address).ok())
                .collect(),
        })
    }

    /// Whether this crate can talk to it.
    pub fn is_compatible(&self) -> bool {
        self.protocol.contains(&VERSION)
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    fn advertisement() -> Advertisement {
        Advertisement {
            id: DeviceId::parse("mfrggzdfmztwq2lknnwg").unwrap(),
            name: "Kitchen TV".to_owned(),
            fingerprint: "a".repeat(43),
            modes: vec![Mode::Url, Mode::Mirror],
            relay: Some(RelayAddress::parse("contrail.sh").unwrap()),
            public_half: Some("K7".to_owned()),
        }
    }

    #[test]
    fn what_is_advertised_is_what_is_found() {
        let sent = advertisement();
        let found = Discovered::from_txt(
            sent.instance(),
            &sent.txt(),
            &["10.0.0.7:27272".into(), "x".into()],
        )
        .unwrap();
        assert!(found.is_compatible());
        assert_eq!((found.id, found.name), (sent.id, sent.name));
        assert_eq!(
            (found.modes, found.relay, found.public_half),
            (sent.modes, sent.relay, sent.public_half)
        );
        assert_eq!(found.direct, ["10.0.0.7:27272"]);
    }

    #[test]
    fn a_record_from_a_stranger_can_do_no_harm() {
        let record = |pairs: &[(&str, &str)]| {
            let txt: Vec<_> = pairs
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect();
            Discovered::from_txt("TV", &txt, &[])
        };
        assert_eq!(record(&[]), None);
        assert_eq!(record(&[("id", "<script>")]), None);
        let odd = record(&[
            ("ID", "mfrggzdfmztwq2lknnwg"),
            ("n", "TV\u{7}\u{202e}"),
            ("v", "2, x"),
            ("r", "a/b"),
            ("pc", "k7"),
            ("new", "?"),
        ])
        .unwrap();
        assert_eq!(odd.name, "TV");
        assert!(!odd.is_compatible());
        assert_eq!(
            (odd.relay, odd.public_half, odd.modes),
            (None, None, vec![])
        );
    }

    #[test]
    fn an_instance_name_fits_in_a_dns_label() {
        let name = "\u{e9}".repeat(32);
        assert_eq!(name.len(), 64);
        let advertisement = Advertisement {
            name,
            ..advertisement()
        };
        assert_eq!(advertisement.instance().len(), 62);
    }
}
