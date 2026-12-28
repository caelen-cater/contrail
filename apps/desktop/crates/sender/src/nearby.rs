//! The displays on this network (PROTOCOL.md, section 7). Nothing they say is proven.

use std::collections::HashMap;

use contrail_core::discovery::Discovered;
use contrail_core::ids::DeviceId;
use contrail_core::mdns::{Browser, Nearby as News};
use tokio::sync::mpsc::UnboundedSender;

#[derive(Default)]
pub struct Nearby {
    found: HashMap<DeviceId, Discovered>,
}

impl Nearby {
    /// Looks for as long as somebody listens. A network that does not allow it costs only
    /// the list: links and codes work without.
    pub fn look(news: UnboundedSender<News>) {
        let mut browser = match Browser::new() {
            Ok(browser) => browser,
            Err(error) => {
                tracing::info!(%error, "displays on this network are not found by themselves");
                return;
            }
        };
        tokio::spawn(async move {
            while let Some(one) = browser.next().await {
                if news.send(one).is_err() {
                    return;
                }
            }
        });
    }

    /// Gives the display that has changed.
    pub fn take(&mut self, news: News) -> DeviceId {
        match news {
            News::Found(display) => {
                let id = display.id.clone();
                if display.is_compatible() {
                    self.found.insert(id.clone(), display);
                }
                id
            }
            News::Lost(id) => {
                self.found.remove(&id);
                id
            }
        }
    }

    pub fn get(&self, id: &DeviceId) -> Option<&Discovered> {
        self.found.get(id)
    }

    pub fn addresses(&self, id: &DeviceId) -> Vec<String> {
        self.get(id)
            .map(|display| display.direct.clone())
            .unwrap_or_default()
    }

    /// Those that show a code with this first half.
    pub fn with_code<'a>(&'a self, half: &'a str) -> impl Iterator<Item = &'a Discovered> {
        self.found
            .values()
            .filter(move |display| display.public_half.as_deref() == Some(half))
    }

    /// In a fixed order, by name.
    pub fn all(&self) -> Vec<&Discovered> {
        let mut all: Vec<_> = self.found.values().collect();
        all.sort_by(|a, b| {
            (a.name.to_lowercase(), a.id.as_str()).cmp(&(b.name.to_lowercase(), b.id.as_str()))
        });
        all
    }
}
