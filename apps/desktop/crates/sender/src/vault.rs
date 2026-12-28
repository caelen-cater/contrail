//! What has to survive a restart: who we are, and the displays that know us.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::Context;
use contrail_core::identity::Identity;
use contrail_core::ids::DeviceId;
use contrail_core::pairing::Pairing;
use data_encoding::BASE64;
use serde::{Deserialize, Serialize};

const IDENTITY: &str = "sender-identity";
const DISPLAYS: &str = "displays.json";

#[derive(Debug, Clone)]
pub struct Known {
    pub pairing: Pairing,
    /// Unix milliseconds.
    pub used_at: u64,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    pairing: String,
    used_at: u64,
}

pub struct Vault {
    folder: PathBuf,
    /// The one used last comes first.
    known: Vec<Known>,
}

impl Vault {
    pub fn open(folder: &Path) -> anyhow::Result<Self> {
        make_private_folder(folder)
            .with_context(|| format!("could not make {}", folder.display()))?;
        let mut vault = Self {
            folder: folder.to_owned(),
            known: Vec::new(),
        };
        // A list that cannot be read costs people a code to type, and no more.
        if let Some(bytes) = vault.read(DISPLAYS)? {
            let entries: Vec<Entry> = serde_json::from_slice(&bytes)
                .inspect_err(|error| tracing::error!(%error, "the list of displays is damaged"))
                .unwrap_or_default();
            vault.known = entries
                .into_iter()
                .filter_map(|entry| {
                    let bytes = BASE64.decode(entry.pairing.as_bytes()).ok()?;
                    Some(Known {
                        pairing: Pairing::from_bytes(&bytes).ok()?,
                        used_at: entry.used_at,
                    })
                })
                .collect();
        }
        Ok(vault)
    }

    /// Made on first use.
    pub fn identity(&self) -> anyhow::Result<Identity> {
        if let Some(bytes) = self.read(IDENTITY)? {
            return Identity::from_bytes(&bytes).with_context(|| {
                format!(
                    "{} is damaged. Without it every display has to be asked again: delete it to start over",
                    self.folder.join(IDENTITY).display()
                )
            });
        }
        let identity = Identity::generate();
        self.write(IDENTITY, &identity.to_bytes())?;
        Ok(identity)
    }

    pub fn known(&self) -> &[Known] {
        &self.known
    }

    pub fn get(&self, id: &DeviceId) -> Option<&Known> {
        self.known
            .iter()
            .find(|known| known.pairing.receiver == *id)
    }

    /// Guests are kept until the program ends, and never written down.
    pub fn save(&mut self, pairing: Pairing) {
        self.known
            .retain(|known| known.pairing.receiver != pairing.receiver);
        self.known.insert(
            0,
            Known {
                pairing,
                used_at: now(),
            },
        );
        self.store();
    }

    pub fn used(&mut self, id: &DeviceId) {
        if let Some(at) = self
            .known
            .iter()
            .position(|known| known.pairing.receiver == *id)
        {
            let mut known = self.known.remove(at);
            known.used_at = now();
            self.known.insert(0, known);
            self.store();
        }
    }

    pub fn forget(&mut self, id: &DeviceId) -> Option<Pairing> {
        let at = self
            .known
            .iter()
            .position(|known| known.pairing.receiver == *id)?;
        let known = self.known.remove(at);
        self.store();
        Some(known.pairing)
    }

    fn store(&self) {
        let entries: Vec<Entry> = self
            .known
            .iter()
            .filter(|known| !known.pairing.guest)
            .map(|known| Entry {
                pairing: BASE64.encode(&known.pairing.to_bytes()),
                used_at: known.used_at,
            })
            .collect();
        let written = serde_json::to_vec(&entries)
            .map_err(anyhow::Error::from)
            .and_then(|bytes| self.write(DISPLAYS, &bytes));
        if let Err(error) = written {
            tracing::error!(%error, "the list of displays could not be saved");
        }
    }

    fn read(&self, name: &str) -> anyhow::Result<Option<Vec<u8>>> {
        let path = self.folder.join(name);
        match std::fs::read(&path) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error).with_context(|| format!("could not read {}", path.display())),
        }
    }

    /// Whole or not at all, even if the power goes.
    fn write(&self, name: &str, bytes: &[u8]) -> anyhow::Result<()> {
        let path = self.folder.join(name);
        let temporary = self.folder.join(format!("{name}.new"));
        let write = || -> std::io::Result<()> {
            let mut file = private_file(&temporary)?;
            file.write_all(bytes)?;
            file.sync_all()?;
            std::fs::rename(&temporary, &path)
        };
        write().with_context(|| format!("could not write {}", path.display()))
    }
}

#[cfg(unix)]
fn make_private_folder(path: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::DirBuilderExt;
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(path)
}

/// Windows keeps a person's own folders from others by itself.
#[cfg(not(unix))]
fn make_private_folder(path: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(path)
}

fn private_file(path: &Path) -> std::io::Result<std::fs::File> {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path)
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[cfg(test)]
mod tests {
    use super::*;
    use contrail_core::message::DeviceKind;

    fn pairing(name: &str, guest: bool) -> Pairing {
        let display = Identity::generate();
        Pairing {
            receiver: display.id().clone(),
            keys: display.public(),
            name: name.into(),
            kind: DeviceKind::Display,
            relay: None,
            guest,
        }
    }

    #[test]
    fn keeps_who_we_are_and_the_displays_but_no_visits() {
        let folder = tempfile::tempdir().unwrap();
        let mut vault = Vault::open(folder.path()).unwrap();
        let id = vault.identity().unwrap().id().clone();
        let (kitchen, office) = (pairing("Kitchen", false), pairing("Office", false));
        vault.save(kitchen.clone());
        vault.save(office.clone());
        vault.save(pairing("A café", true));
        assert_eq!(vault.known().len(), 3);
        vault.used(&kitchen.receiver);
        assert_eq!(vault.known()[0].pairing.name, "Kitchen");

        let mut vault = Vault::open(folder.path()).unwrap();
        assert_eq!(*vault.identity().unwrap().id(), id);
        let names: Vec<_> = vault.known().iter().map(|k| &k.pairing.name).collect();
        assert_eq!(names, ["Kitchen", "Office"]);
        assert_eq!(vault.forget(&office.receiver), Some(office));
        assert_eq!(Vault::open(folder.path()).unwrap().known().len(), 1);
    }

    #[test]
    fn a_damaged_list_is_an_empty_one() {
        let folder = tempfile::tempdir().unwrap();
        std::fs::write(folder.path().join(DISPLAYS), "[{").unwrap();
        assert!(Vault::open(folder.path()).unwrap().known().is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn nobody_else_can_read_the_key() {
        use std::os::unix::fs::PermissionsExt;
        let folder = tempfile::tempdir().unwrap();
        let vault = Vault::open(&folder.path().join("a")).unwrap();
        vault.identity().unwrap();
        let mode = |path: PathBuf| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(folder.path().join("a")), 0o700);
        assert_eq!(mode(folder.path().join("a").join(IDENTITY)), 0o600);
    }
}
