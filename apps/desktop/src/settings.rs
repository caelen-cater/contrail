//! What the person has set, in a file that only this program writes.

use std::path::{Path, PathBuf};

use anyhow::Context;
use contrail_core::address::RelayAddress;
use serde::{Deserialize, Serialize};

pub const RELAY: &str = "contrail.sh";
/// Windows takes AltGr for Ctrl and Alt, and some keyboards write letters with it.
const HOTKEY: &str = if cfg!(windows) {
    "Ctrl+Shift+F9"
} else {
    "Ctrl+Alt+S"
};
/// As in the protocol, in bytes.
const LONGEST_NAME: usize = 64;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub name: String,
    pub relay: String,
    pub sound: bool,
    /// The keys that stop sharing, as `Ctrl+Alt+S`. Empty for none.
    pub hotkey: String,
    pub autostart: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            name: computer_name(),
            relay: RELAY.into(),
            sound: true,
            hotkey: HOTKEY.into(),
            autostart: false,
        }
    }
}

/// Some of them, from the page.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct Change {
    pub name: Option<String>,
    pub relay: Option<String>,
    pub sound: Option<bool>,
    pub hotkey: Option<String>,
    pub autostart: Option<bool>,
}

/// What is wrong with a change, by the name of the setting.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Wrong {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub relay: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hotkey: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub autostart: Option<String>,
}

impl Settings {
    /// Takes what makes sense, and says what does not.
    pub fn change(&mut self, change: Change) -> Wrong {
        let mut wrong = Wrong::default();
        if let Some(name) = change.name {
            let name = shortened(name.trim());
            self.name = if name.is_empty() {
                computer_name()
            } else {
                name.to_owned()
            };
        }
        if let Some(relay) = change.relay {
            match relay.trim() {
                "" => self.relay = RELAY.into(),
                relay => match RelayAddress::parse(relay) {
                    Ok(address) => self.relay = address.host_value(),
                    Err(_) => {
                        wrong.relay = Some(
                            "That is not the name of a site. It looks like contrail.example.org."
                                .into(),
                        );
                    }
                },
            }
        }
        if let Some(sound) = change.sound {
            self.sound = sound;
        }
        if let Some(hotkey) = change.hotkey {
            self.hotkey = hotkey;
        }
        if let Some(autostart) = change.autostart {
            self.autostart = autostart;
        }
        wrong
    }

    pub fn address(&self) -> RelayAddress {
        RelayAddress::parse(&self.relay)
            .or_else(|_| RelayAddress::parse(RELAY))
            .expect("the usual site is an address")
    }
}

pub struct Store {
    path: PathBuf,
    pub settings: Settings,
}

impl Store {
    /// A file that cannot be read is no reason not to start.
    pub fn open(folder: &Path) -> Self {
        let path = folder.join("desktop.json");
        let settings = std::fs::read(&path)
            .ok()
            .and_then(|bytes| {
                serde_json::from_slice(&bytes)
                    .inspect_err(
                        |error| tracing::warn!(%error, "the settings are damaged, starting afresh"),
                    )
                    .ok()
            })
            .unwrap_or_default();
        Self { path, settings }
    }

    pub fn save(&self) -> anyhow::Result<()> {
        let folder = self.path.parent().context("no folder for the settings")?;
        std::fs::create_dir_all(folder)?;
        let new = self.path.with_extension("json.new");
        std::fs::write(&new, serde_json::to_vec_pretty(&self.settings)?)?;
        std::fs::rename(&new, &self.path)?;
        Ok(())
    }
}

/// Cut where a character ends.
fn shortened(name: &str) -> &str {
    let mut end = name.len().min(LONGEST_NAME);
    while !name.is_char_boundary(end) {
        end -= 1;
    }
    name[..end].trim_end()
}

/// The name its owner gave it, or else the one it has on the network.
fn computer_name() -> String {
    #[cfg(target_os = "linux")]
    let name = pretty_name().or_else(|| std::fs::read_to_string("/etc/hostname").ok());
    #[cfg(not(target_os = "linux"))]
    let name = std::env::var("COMPUTERNAME").ok();
    name.map(|name| shortened(name.trim()).to_owned())
        .filter(|name| !name.is_empty() && name != "localhost")
        .unwrap_or_else(|| "A computer".into())
}

#[cfg(target_os = "linux")]
fn pretty_name() -> Option<String> {
    let about = std::fs::read_to_string("/etc/machine-info").ok()?;
    let line = about
        .lines()
        .find_map(|line| line.strip_prefix("PRETTY_HOSTNAME="))?;
    let name = line.trim_matches(['"', '\'']).trim();
    (!name.is_empty()).then(|| name.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_change_takes_what_makes_sense() {
        let mut settings = Settings::default();
        let wrong = settings.change(Change {
            name: Some("  Sam’s laptop ".into()),
            relay: Some("https://Relay.Example.org".into()),
            sound: Some(false),
            ..Change::default()
        });
        assert_eq!(wrong, Wrong::default());
        assert_eq!(settings.name, "Sam’s laptop");
        assert_eq!(settings.address().host_value(), "relay.example.org");
        assert!(!settings.sound);

        let wrong = settings.change(Change {
            name: Some(" ".into()),
            relay: Some("https://relay.example.org/c/abc".into()),
            ..Change::default()
        });
        assert!(wrong.relay.is_some());
        assert_eq!(settings.address().host_value(), "relay.example.org");
        assert_eq!(settings.name, computer_name());
        settings.change(Change {
            relay: Some(String::new()),
            ..Change::default()
        });
        assert_eq!(settings.relay, RELAY);
    }

    #[test]
    fn a_long_name_is_cut_between_characters() {
        let name = "é".repeat(40);
        assert_eq!(shortened(&name).chars().count(), 32);
    }

    #[test]
    fn settings_come_back_and_damage_does_not_stop_the_start() {
        let folder = tempfile::tempdir().unwrap();
        let mut store = Store::open(folder.path());
        store.settings.sound = false;
        store.save().unwrap();
        assert_eq!(Store::open(folder.path()).settings, store.settings);
        std::fs::write(folder.path().join("desktop.json"), "{").unwrap();
        assert_eq!(Store::open(folder.path()).settings, Settings::default());
        // One that an older version wrote has fewer of them.
        std::fs::write(folder.path().join("desktop.json"), r#"{"name":"Desk"}"#).unwrap();
        let settings = Store::open(folder.path()).settings;
        assert_eq!((settings.name.as_str(), settings.sound), ("Desk", true));
    }
}
