//! The folder with what has to survive a restart and is nobody else's business.

use std::io::Write;
use std::path::{Path, PathBuf};

use anyhow::Context;
use contrail_core::rng::Rng;

/// The key for the local API and the settings page.
pub const API_KEY: &str = "api-key";
const IDENTITY: &str = "identity";
const ENGINE: &str = "engine";
/// Which port this display has taken, for as long as it runs. The one of the settings may
/// be another program's, or a new one that waits for the next start.
const PORT: &str = "port";

#[derive(Debug, Clone)]
pub struct StateFolder(PathBuf);

impl StateFolder {
    pub fn open(path: &Path) -> anyhow::Result<Self> {
        folder_maker()
            .create(path)
            .with_context(|| format!("could not make {}", path.display()))?;
        Ok(Self(path.to_owned()))
    }

    /// Makes the key on first use.
    pub fn api_key(&self) -> anyhow::Result<String> {
        if let Some(bytes) = self.read(API_KEY)?
            && let Ok(key) = String::from_utf8(bytes)
            && key.trim().len() >= 16
        {
            return Ok(key.trim().to_owned());
        }
        // The characters of a typed code: easy to read out and to copy by hand.
        let alphabet = *b"23456789ACDEFGHJKMNPQRTVWXY";
        let mut rng = Rng::system();
        let key: String = (0..24).map(|_| char::from(rng.pick(&alphabet))).collect();
        let key = key
            .as_bytes()
            .chunks(6)
            .map(|part| String::from_utf8_lossy(part))
            .collect::<Vec<_>>()
            .join("-");
        self.write(API_KEY, format!("{key}\n").as_bytes())?;
        Ok(key)
    }

    pub fn identity(&self) -> anyhow::Result<Option<Vec<u8>>> {
        self.read(IDENTITY)
    }

    pub fn save_identity(&self, bytes: &[u8]) -> anyhow::Result<()> {
        self.write(IDENTITY, bytes)
    }

    pub fn engine(&self) -> anyhow::Result<Option<Vec<u8>>> {
        self.read(ENGINE)
    }

    pub fn save_engine(&self, bytes: &[u8]) -> anyhow::Result<()> {
        self.write(ENGINE, bytes)
    }

    pub fn save_port(&self, port: u16) -> anyhow::Result<()> {
        self.write(PORT, format!("{port}\n").as_bytes())
    }

    /// Once the display no longer listens there. Another one may have come since that keeps
    /// its things here too.
    pub fn forget_port(&self, port: u16) {
        if Self::port_of(&self.0) == Some(port) {
            let _ = std::fs::remove_file(self.0.join(PORT));
        }
    }

    /// The port of the display that keeps its things in this folder, while it runs.
    pub fn port_of(path: &Path) -> Option<u16> {
        let port = std::fs::read_to_string(path.join(PORT)).ok()?;
        port.trim().parse().ok()
    }

    /// Where something else keeps what it has to remember. It makes that folder itself.
    pub fn folder(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }

    fn read(&self, name: &str) -> anyhow::Result<Option<Vec<u8>>> {
        let path = self.0.join(name);
        match std::fs::read(&path) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error).with_context(|| format!("could not read {}", path.display())),
        }
    }

    /// Whole or not at all, even if the power goes: this holds the count of wrong codes.
    fn write(&self, name: &str, bytes: &[u8]) -> anyhow::Result<()> {
        let path = self.0.join(name);
        let temporary = self.0.join(format!("{name}.new"));
        let write = || -> std::io::Result<()> {
            let mut file = file_maker().open(&temporary)?;
            file.write_all(bytes)?;
            file.sync_all()?;
            std::fs::rename(&temporary, &path)
        };
        write().with_context(|| format!("could not write {}", path.display()))
    }
}

/// On Windows, a folder in the profile of a person is closed to the others anyway.
fn folder_maker() -> std::fs::DirBuilder {
    let mut maker = std::fs::DirBuilder::new();
    maker.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut maker, 0o700);
    maker
}

fn file_maker() -> std::fs::OpenOptions {
    let mut maker = std::fs::OpenOptions::new();
    maker.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut maker, 0o600);
    maker
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_one_key() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("a/b");
        let key = StateFolder::open(&path).unwrap().api_key().unwrap();
        assert_eq!(key.len(), 27);
        assert_eq!(StateFolder::open(&path).unwrap().api_key().unwrap(), key);
    }

    #[cfg(unix)]
    #[test]
    fn only_the_owner_can_read_it() {
        use std::os::unix::fs::PermissionsExt;
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("a/b");
        StateFolder::open(&path).unwrap().api_key().unwrap();
        let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!((mode(&path), mode(&path.join(API_KEY))), (0o700, 0o600));
    }

    #[test]
    fn what_is_saved_comes_back() {
        let folder = tempfile::tempdir().unwrap();
        let state = StateFolder::open(folder.path()).unwrap();
        assert_eq!(state.engine().unwrap(), None);
        state.save_engine(&[1, 2, 3]).unwrap();
        state.save_engine(&[4]).unwrap();
        assert_eq!(state.engine().unwrap(), Some(vec![4]));
    }
}
