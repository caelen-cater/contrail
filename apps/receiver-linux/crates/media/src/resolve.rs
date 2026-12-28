//! Browsers hide their addresses behind names such as `3f0c….local`. Most
//! machines cannot look those up without extra set-up, so this does.

use std::net::IpAddr;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use mdns_sd::{HostnameResolutionEvent, ServiceDaemon};

const PATIENCE: Duration = Duration::from_secs(2);

/// Replaces a `.local` name in an ICE candidate with its address. `None` when
/// nobody answers, which is normal on networks that block multicast: the
/// browser can still reach us.
pub(super) fn resolve_candidate(candidate: &str) -> Option<String> {
    let name = candidate.split(' ').nth(4)?;
    if !name.ends_with(".local") {
        return Some(candidate.to_owned());
    }
    let address = lookup(name)?;
    Some(candidate.replacen(name, &address.to_string(), 1))
}

fn lookup(name: &str) -> Option<IpAddr> {
    static DAEMON: OnceLock<Option<ServiceDaemon>> = OnceLock::new();
    let daemon = DAEMON
        .get_or_init(|| {
            ServiceDaemon::new()
                .inspect_err(|error| tracing::warn!(%error, "no multicast DNS"))
                .ok()
        })
        .as_ref()?;
    let events = daemon
        .resolve_hostname(&format!("{name}."), Some(PATIENCE.as_millis() as u64))
        .ok()?;
    let deadline = Instant::now() + PATIENCE;
    while let Ok(event) = events.recv_deadline(deadline) {
        if let HostnameResolutionEvent::AddressesFound(_, addresses) = event {
            let addresses: Vec<IpAddr> = addresses
                .iter()
                .map(|address| address.to_ip_addr())
                .collect();
            return addresses
                .iter()
                .find(|a| a.is_ipv4())
                .or(addresses.first())
                .copied();
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn leaves_plain_addresses_alone() {
        let candidate = "candidate:1 1 udp 2113937151 192.168.1.20 51234 typ host";
        assert_eq!(resolve_candidate(candidate).as_deref(), Some(candidate));
        assert_eq!(resolve_candidate("nonsense"), None);
    }
}
