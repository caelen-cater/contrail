//! Addresses of relays (PROTOCOL.md section 5.1).

use core::fmt;
use std::net::Ipv6Addr;

use thiserror::Error;

use crate::ids::DeviceId;

/// Where a relay is, in the one form that everything else is made from.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct RelayAddress {
    secure: bool,
    host: String,
    /// Absent when it is the default for the scheme.
    port: Option<u16>,
}

/// A text is not a relay host.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Error)]
pub enum AddressError {
    /// Nothing was given.
    #[error("the address is empty")]
    Empty,
    /// It starts with a scheme that is not `http` or `https`.
    #[error("the address has to start with http:// or https://, or with neither")]
    Scheme,
    /// There is a path, a user name or something else around the host.
    #[error("the address may only have a host and a port")]
    NotJustAHost,
    /// The host has characters that no host name has.
    #[error("the host name is malformed")]
    Host,
    /// The port is not a number from 1 to 65535.
    #[error("the port is not a number from 1 to 65535")]
    Port,
}

impl RelayAddress {
    /// Reads a relay host: `host`, `host:port` or a full origin.
    pub fn parse(text: &str) -> Result<Self, AddressError> {
        let text = text.trim();
        if text.is_empty() {
            return Err(AddressError::Empty);
        }
        let (scheme, rest) = match text.split_once("://") {
            Some((scheme, rest)) => (Some(scheme.to_ascii_lowercase()), rest),
            None => (None, text),
        };
        if rest.contains(['/', '@', '?', '#', '\\']) {
            return Err(AddressError::NotJustAHost);
        }
        let (host, port) = split_port(rest)?;
        let host = normal_host(host)?;
        let secure = match scheme.as_deref() {
            None => !is_loopback(&host),
            Some("https") => true,
            Some("http") => false,
            Some(_) => return Err(AddressError::Scheme),
        };
        Ok(Self {
            secure,
            port: port.filter(|port| *port != default_port(secure)),
            host,
        })
    }

    /// The host value: what is signed, and what a `Host` header holds.
    pub fn host_value(&self) -> String {
        match self.port {
            Some(port) => format!("{}:{port}", self.host),
            None => self.host.clone(),
        }
    }

    /// The origin of the relay's HTTP API and pages.
    pub fn origin(&self) -> String {
        format!(
            "{}://{}",
            if self.secure { "https" } else { "http" },
            self.host_value()
        )
    }

    /// What to type into a browser to get to the web sender. A public name does on its
    /// own. For everything else browsers try `http` first, so the scheme is part of it.
    pub fn site(&self) -> String {
        let public = self.host.contains('.')
            && !self.host.starts_with('[')
            && !self.host.ends_with(".local")
            && !self.host.ends_with(|last: char| last.is_ascii_digit());
        if self.secure && public && self.port.is_none() {
            self.host.clone()
        } else {
            self.origin()
        }
    }

    /// The URL of a room's socket.
    pub fn socket_url(&self, room: &DeviceId) -> String {
        let scheme = if self.secure { "wss" } else { "ws" };
        format!("{scheme}://{}/v1/ws?room={room}", self.host_value())
    }

    /// Whether the connection is encrypted by the transport too.
    pub fn is_secure(&self) -> bool {
        self.secure
    }
}

/// The relay host: the form for `r`, for the TXT record and for stored pairings.
impl fmt::Display for RelayAddress {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.secure == is_loopback(&self.host) {
            f.write_str(&self.origin())
        } else {
            f.write_str(&self.host_value())
        }
    }
}

fn default_port(secure: bool) -> u16 {
    if secure { 443 } else { 80 }
}

fn is_loopback(host: &str) -> bool {
    matches!(host, "localhost" | "127.0.0.1" | "[::1]")
}

fn split_port(text: &str) -> Result<(&str, Option<u16>), AddressError> {
    let host_end = text.rfind(']').map_or(0, |at| at + 1);
    match text[host_end..].rfind(':') {
        None => Ok((text, None)),
        Some(at) => {
            let (host, port) = (&text[..host_end + at], &text[host_end + at + 1..]);
            let digits = !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit());
            let port = port.parse().ok().filter(|port| digits && *port != 0);
            Ok((host, Some(port.ok_or(AddressError::Port)?)))
        }
    }
}

fn normal_host(host: &str) -> Result<String, AddressError> {
    if let Some(inner) = host.strip_prefix('[') {
        let address: Ipv6Addr = inner
            .strip_suffix(']')
            .and_then(|inner| inner.parse().ok())
            .ok_or(AddressError::Host)?;
        // `new URL().host` writes these in hexadecimal, and the relay compares with that.
        if let ([0, 0, 0, 0, 0, 0xffff, a, b], Some(_)) =
            (address.segments(), address.to_ipv4_mapped())
        {
            return Ok(format!("[::ffff:{a:x}:{b:x}]"));
        }
        return Ok(format!("[{address}]"));
    }
    let valid = !host.is_empty()
        && host.len() <= 253
        && host.split('.').all(|label| !label.is_empty())
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_'));
    if valid {
        Ok(host.to_ascii_lowercase())
    } else {
        Err(AddressError::Host)
    }
}

/// Checks a direct address, `<address>:<port>`, and gives it in a normal form.
pub fn direct_address(text: &str) -> Result<String, AddressError> {
    if text.contains(['/', '@', '?', '#', '\\']) {
        return Err(AddressError::NotJustAHost);
    }
    let (host, port) = split_port(text)?;
    Ok(format!(
        "{}:{}",
        normal_host(host)?,
        port.ok_or(AddressError::Port)?
    ))
}

/// The URL of a direct connection.
pub(crate) fn direct_url(address: &str) -> String {
    format!("ws://{address}/v1/ws")
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn the_address_to_type_works_as_it_is() {
        for (relay, site) in [
            ("contrail.sh", "contrail.sh"),
            ("contrail.sh:8443", "https://contrail.sh:8443"),
            ("192.168.1.5:8443", "https://192.168.1.5:8443"),
            ("192.168.1.5", "https://192.168.1.5"),
            ("box.local", "https://box.local"),
            ("box", "https://box"),
            ("localhost:8080", "http://localhost:8080"),
        ] {
            assert_eq!(RelayAddress::parse(relay).unwrap().site(), site);
        }
    }

    #[test]
    fn a_relay_host_survives_a_round_trip() {
        for text in [
            "contrail.sh",
            "contrail.sh:8443",
            "localhost:8080",
            "127.0.0.1",
            "[::1]:8080",
            "http://192.168.1.5:8080",
            "https://localhost:8443",
            "http://[fd00::20]",
        ] {
            assert_eq!(RelayAddress::parse(text).unwrap().to_string(), text);
        }
        assert_eq!(
            RelayAddress::parse("https://Contrail.sh:443")
                .unwrap()
                .to_string(),
            "contrail.sh"
        );
        assert_eq!(
            RelayAddress::parse("http://localhost").unwrap().to_string(),
            "localhost"
        );
        assert_eq!(
            RelayAddress::parse("http://[::ffff:10.0.0.7]:80")
                .unwrap()
                .host_value(),
            "[::ffff:a00:7]"
        );
    }

    #[test]
    fn urls_follow_the_scheme() {
        let room = DeviceId::parse("mfrggzdfmztwq2lknnwg").unwrap();
        let url = |text: &str| RelayAddress::parse(text).unwrap().socket_url(&room);
        assert_eq!(
            url("contrail.sh"),
            "wss://contrail.sh/v1/ws?room=mfrggzdfmztwq2lknnwg"
        );
        assert_eq!(
            url("http://192.168.1.5:8080"),
            "ws://192.168.1.5:8080/v1/ws?room=mfrggzdfmztwq2lknnwg"
        );
    }

    #[test]
    fn direct_addresses_need_a_port_and_nothing_else() {
        assert_eq!(
            direct_address("192.168.1.20:27272").unwrap(),
            "192.168.1.20:27272"
        );
        assert_eq!(
            direct_address("[FD00::20]:27272").unwrap(),
            "[fd00::20]:27272"
        );
        for bad in [
            "192.168.1.20",
            "host:0",
            "host:1/x",
            "a@b:1",
            "[fd00::20",
            ":1",
            "fd00::1:1",
        ] {
            assert!(direct_address(bad).is_err(), "{bad}");
        }
    }
}
