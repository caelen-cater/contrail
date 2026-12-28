//! Notices that this computer has woken up or is on another network, which is when a broken
//! connection is worth another try at once.
//!
//! Each system has a way of its own to say so. Looking every other second costs next to
//! nothing, and is the same everywhere.

use std::time::{Duration, SystemTime};

use contrail_display::engine;
use tokio::sync::mpsc::UnboundedSender;

const LOOK_EVERY: Duration = Duration::from_secs(2);
/// A computer that is only busy is never this late.
const ASLEEP: Duration = Duration::from_secs(8);

struct Seen {
    at: SystemTime,
    addresses: Vec<String>,
}

impl Seen {
    fn now() -> Self {
        let mut addresses = engine::addresses(0);
        addresses.sort();
        Self {
            at: SystemTime::now(),
            addresses,
        }
    }

    fn is_news_after(&self, before: &Self) -> bool {
        let gone = self.at.duration_since(before.at).unwrap_or_default();
        gone > ASLEEP || (!self.addresses.is_empty() && self.addresses != before.addresses)
    }
}

pub async fn watch(tell: UnboundedSender<()>) {
    let mut before = Seen::now();
    while !tell.is_closed() {
        tokio::time::sleep(LOOK_EVERY).await;
        let now = Seen::now();
        if now.is_news_after(&before) {
            tracing::info!("this computer has woken up, or is on another network");
            let _ = tell.send(());
        }
        before = now;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sleep_and_another_address_are_news() {
        let seen = |after: u64, addresses: &[&str]| Seen {
            at: SystemTime::UNIX_EPOCH + Duration::from_secs(1000 + after),
            addresses: addresses.iter().map(|&address| address.into()).collect(),
        };
        let before = seen(0, &["192.168.1.5:0"]);
        assert!(!seen(2, &["192.168.1.5:0"]).is_news_after(&before));
        assert!(seen(3600, &["192.168.1.5:0"]).is_news_after(&before));
        assert!(seen(2, &["10.0.0.7:0"]).is_news_after(&before));
        // There is nothing to try while there is no network, and it is news when it is back.
        let off = seen(4, &[]);
        assert!(!off.is_news_after(&before));
        assert!(seen(6, &["192.168.1.5:0"]).is_news_after(&off));
    }
}
