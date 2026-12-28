//! What has to be there the next time: this computer's keys and the displays it knows.

use std::{
    env, fs,
    io::{self, Write},
    path::{Path, PathBuf},
};

use anyhow::{Context, Result};
use contrail_core::{identity::Identity, ids::DeviceId, pairing::Pairing};

pub struct Store(PathBuf);

impl Store {
    /// `folder` in place of the usual one for settings.
    pub fn open(folder: Option<PathBuf>) -> Result<Self> {
        let folder = folder
            .or_else(usual)
            .context("There is no folder for settings. Name one with --state.")?;
        fs::create_dir_all(folder.join("displays"))
            .with_context(|| format!("{} cannot be written to.", folder.display()))?;
        Ok(Self(folder))
    }

    pub fn identity(&self) -> Result<Identity> {
        let path = self.0.join("identity");
        match fs::read(&path) {
            Ok(bytes) => Identity::from_bytes(&bytes)
                .with_context(|| format!("{} is damaged.", path.display())),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                let identity = Identity::generate();
                write_private(&path, &identity.to_bytes())?;
                Ok(identity)
            }
            Err(error) => Err(error).with_context(|| path.display().to_string()),
        }
    }

    pub fn pairings(&self) -> Vec<Pairing> {
        let files = fs::read_dir(self.0.join("displays")).into_iter().flatten();
        files
            .filter_map(|file| Pairing::from_bytes(&fs::read(file.ok()?.path()).ok()?).ok())
            .collect()
    }

    pub fn save(&self, pairing: &Pairing) -> Result<()> {
        write_private(&self.path(&pairing.receiver), &pairing.to_bytes())
    }

    pub fn forget(&self, display: &DeviceId) {
        let _ = fs::remove_file(self.path(display));
    }

    /// What was agreed on with AirPlay devices, which is another kind of thing.
    #[cfg(feature = "airplay")]
    pub fn airplay(&self) -> Vec<contrail_interop_airplay::Pairing> {
        let files = fs::read_dir(self.0.join("airplay")).into_iter().flatten();
        let read = |path| contrail_interop_airplay::Pairing::from_bytes(&fs::read(path).ok()?);
        files.filter_map(|file| read(file.ok()?.path())).collect()
    }

    #[cfg(feature = "airplay")]
    pub fn change_airplay(&self, change: &contrail_interop_airplay::Change) -> Result<()> {
        use contrail_interop_airplay::Change;
        let folder = self.0.join("airplay");
        // They name themselves, so a name is not to be trusted with a path.
        let path = |device: &str| {
            let hex = device.bytes().map(|byte| format!("{byte:02x}"));
            folder.join(hex.collect::<String>())
        };
        match change {
            Change::Save(pairing) => {
                fs::create_dir_all(&folder)?;
                write_private(&path(&pairing.device), &pairing.to_bytes())
            }
            Change::Forget(device) => {
                let _ = fs::remove_file(path(device));
                Ok(())
            }
        }
    }

    fn path(&self, display: &DeviceId) -> PathBuf {
        self.0.join("displays").join(display.as_str())
    }
}

fn usual() -> Option<PathBuf> {
    let from = |name: &str| {
        env::var_os(name)
            .filter(|path| !path.is_empty())
            .map(PathBuf::from)
    };
    let folder = if cfg!(windows) {
        from("APPDATA")?
    } else if cfg!(target_os = "macos") {
        from("HOME")?.join("Library/Application Support")
    } else {
        from("XDG_CONFIG_HOME").or_else(|| Some(from("HOME")?.join(".config")))?
    };
    Some(folder.join("contrail").join("send"))
}

fn write_private(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let write = || options.open(path)?.write_all(bytes);
    write().with_context(|| format!("{} cannot be written.", path.display()))
}
