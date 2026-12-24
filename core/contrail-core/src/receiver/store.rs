//! What a receiver keeps between runs.

use thiserror::Error;

use crate::{
    Millis,
    cbor::{BadField, Map, Value},
    identity::PeerKeys,
    message::DeviceKind,
    pairing::Budget,
};

/// The most paired devices that are kept. The one that was not seen for the longest
/// time makes room for a new one.
pub(super) const MAX_PAIRED: usize = 500;

/// Stored state cannot be read. Starting without it forgets every paired device.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Error)]
#[error("the stored state is damaged or from a newer version")]
pub struct BadState;

#[derive(Clone)]
pub(super) struct Paired {
    pub keys: PeerKeys,
    pub name: String,
    pub kind: DeviceKind,
    /// Unix milliseconds.
    pub paired_at: u64,
    /// Unix milliseconds.
    pub last_seen_at: u64,
}

pub(super) struct Stored {
    pub budget: Budget,
    pub paired: Vec<Paired>,
    /// The public half that a relay gave, and which relay.
    pub code: Option<(String, String)>,
}

impl Stored {
    pub fn empty() -> Self {
        Self {
            budget: Budget::full(),
            paired: Vec::new(),
            code: None,
        }
    }

    pub fn encode(&self, now: Millis, wall_clock: u64) -> Vec<u8> {
        let paired: Vec<Value> = self
            .paired
            .iter()
            .map(|device| {
                Map::new()
                    .with("idk", &device.keys.idk)
                    .with("xpk", &device.keys.xpk)
                    .with("name", &device.name)
                    .with("kind", device.kind.as_str())
                    .with("paired", device.paired_at)
                    .with("seen", device.last_seen_at)
                    .into()
            })
            .collect();
        let budget = Map::new()
            .with("left", u64::from(self.budget.left()))
            .with("streak", u64::from(self.budget.streak()))
            .with("refill", self.budget.until_refill(now));
        let code = self
            .code
            .as_ref()
            .map(|(relay, half)| Map::new().with("relay", relay).with("half", half));
        Map::new()
            .with("v", 1)
            .with("at", wall_clock)
            .with("budget", budget)
            .with("paired", paired)
            .with_some("code", code)
            .encode()
    }

    pub fn decode(bytes: &[u8], now: Millis, wall_clock: u64) -> Result<Self, BadState> {
        Map::decode(bytes)
            .ok()
            .filter(|map| map.uint("v") == Ok(1))
            .and_then(|map| Self::read(&map, now, wall_clock).ok())
            .ok_or(BadState)
    }

    fn read(map: &Map, now: Millis, wall_clock: u64) -> Result<Self, BadField> {
        let budget = map
            .opt_map("budget")?
            .ok_or_else(|| BadField::new("budget"))?;
        // Nothing for the time a device was off when its clock has gone backwards.
        let elapsed = wall_clock.saturating_sub(map.uint("at")?);
        let mut paired = Vec::new();
        for device in map.list("paired")? {
            let Value::Map(device) = device else {
                return Err(BadField::new("paired"));
            };
            paired.push(Paired {
                keys: PeerKeys {
                    idk: device.array("idk")?,
                    xpk: device.array("xpk")?,
                },
                name: device.text("name")?.to_owned(),
                kind: DeviceKind::parse(device.text("kind")?),
                paired_at: device.uint("paired")?,
                last_seen_at: device.uint("seen")?,
            });
        }
        Ok(Self {
            budget: Budget::restore(
                budget.uint("left")?,
                budget.uint("streak")?,
                budget.uint("refill")?,
                elapsed,
                now,
            ),
            paired,
            code: match map.opt_map("code")? {
                Some(code) => Some((
                    code.text("relay")?.to_owned(),
                    code.text("half")?.to_owned(),
                )),
                None => None,
            },
        })
    }
}
