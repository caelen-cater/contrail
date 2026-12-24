//! Settings. They live in one TOML file that people edit by hand and that the
//! local API writes to, so changes keep the comments and the order of the file.

use std::path::{Path, PathBuf};

use anyhow::Context;
use serde::{Deserialize, Serialize};
use toml_edit::{DocumentMut, Item, Table, value};

pub const DEFAULT_PORT: u16 = 27272;
pub const HOME_SCREENS: [&str; 3] = ["sky", "board", "chart"];

/// Sky takes about 200 MB more than the others, which a small Raspberry Pi does not have.
fn default_screen() -> &'static str {
    const LITTLE: u64 = 1_500_000;
    let memory = std::fs::read_to_string("/proc/meminfo").unwrap_or_default();
    let total = memory.lines().find_map(|line| {
        line.strip_prefix("MemTotal:")?
            .trim()
            .strip_suffix(" kB")?
            .parse::<u64>()
            .ok()
    });
    if total.is_some_and(|kilobytes| kilobytes < LITTLE) {
        "board"
    } else {
        "sky"
    }
}

const TEMPLATE: &str = include_str!("../receiver.example.toml");

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Settings {
    pub name: String,
    /// The home relay: a host such as `contrail.sh`, or a full `http://` address. Empty for none.
    pub relay: String,
    /// Another certificate to trust, for a relay with one of its own making.
    pub relay_ca: Option<PathBuf>,
    pub port: u16,
    pub volume: u8,
    pub home: Home,
    pub policy: Policy,
    pub overlay: Overlay,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Home {
    /// Someone else's page. Empty for one of ours.
    pub url: String,
    pub refresh_sec: u32,
    pub screen: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct Policy {
    pub approval: Approval,
    pub rotate_code: bool,
    pub remember: bool,
    pub approval_method: ApprovalMethod,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Approval {
    Open,
    Onscreen,
    Allowlist,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ApprovalMethod {
    Auto,
    Screen,
    Number,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct Overlay {
    pub qr: bool,
    pub corner: Corner,
    pub size: Size,
    pub during_cast: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Corner {
    TopLeft,
    TopRight,
    BottomLeft,
    BottomRight,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Size {
    Small,
    Medium,
    Large,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            name: machine_name(),
            relay: "contrail.sh".into(),
            relay_ca: None,
            port: DEFAULT_PORT,
            volume: 80,
            home: Home::default(),
            policy: Policy::default(),
            overlay: Overlay::default(),
        }
    }
}

impl Default for Home {
    fn default() -> Self {
        Self {
            url: String::new(),
            refresh_sec: 0,
            screen: default_screen().into(),
        }
    }
}

impl Default for Policy {
    fn default() -> Self {
        Self {
            approval: Approval::Onscreen,
            rotate_code: true,
            remember: true,
            approval_method: ApprovalMethod::Auto,
        }
    }
}

impl Default for Overlay {
    fn default() -> Self {
        Self {
            qr: true,
            corner: Corner::BottomRight,
            size: Size::Medium,
            during_cast: false,
        }
    }
}

fn machine_name() -> String {
    let host = std::fs::read_to_string("/etc/hostname").unwrap_or_default();
    let host = host.trim();
    if host.is_empty() || host == "localhost" {
        "Contrail".into()
    } else {
        host.into()
    }
}

/// The settings file and what is in it.
#[derive(Debug)]
pub struct Store {
    path: PathBuf,
    document: DocumentMut,
    settings: Settings,
}

impl Store {
    /// Reads the file, or starts one with every setting explained.
    pub fn open(path: &Path) -> anyhow::Result<Self> {
        let text = match std::fs::read_to_string(path) {
            Ok(text) => text,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                if let Some(folder) = path.parent() {
                    std::fs::create_dir_all(folder)
                        .with_context(|| format!("could not make {}", folder.display()))?;
                }
                std::fs::write(path, TEMPLATE)
                    .with_context(|| format!("could not write {}", path.display()))?;
                TEMPLATE.to_owned()
            }
            Err(error) => {
                return Err(error).with_context(|| format!("could not read {}", path.display()));
            }
        };
        let document: DocumentMut = text
            .parse()
            .with_context(|| format!("{} is not valid TOML", path.display()))?;
        let settings = parse(&document)
            .with_context(|| format!("{} has a setting that makes no sense", path.display()))?;
        Ok(Self {
            path: path.to_owned(),
            document,
            settings,
        })
    }

    pub fn settings(&self) -> &Settings {
        &self.settings
    }

    /// Changes one setting, such as `home.url`, and writes the file.
    pub fn set(&mut self, changes: &[(&str, toml_edit::Value)]) -> anyhow::Result<()> {
        // Someone may have edited it since, and expects to find that after a restart.
        let on_disk = std::fs::read_to_string(&self.path).ok();
        let mut document = on_disk
            .and_then(|text| text.parse::<DocumentMut>().ok())
            .filter(|document| parse(document).is_ok())
            .unwrap_or_else(|| self.document.clone());
        for (key, new) in changes {
            let (table, key) = match key.split_once('.') {
                Some((table, key)) => {
                    let table = document
                        .entry(table)
                        .or_insert_with(|| Item::Table(Table::new()));
                    (table.as_table_mut().context("not a table")?, key)
                }
                None => (document.as_table_mut(), *key),
            };
            let decor = table
                .get(key)
                .and_then(Item::as_value)
                .map(|old| old.decor().clone());
            table[key] = value(new.clone());
            if let (Some(decor), Some(item)) =
                (decor, table.get_mut(key).and_then(Item::as_value_mut))
            {
                *item.decor_mut() = decor;
            }
        }
        let settings = parse(&document)?;
        let temporary = self.path.with_extension("toml.new");
        std::fs::write(&temporary, document.to_string())?;
        std::fs::rename(&temporary, &self.path)
            .with_context(|| format!("could not write {}", self.path.display()))?;
        self.document = document;
        self.settings = settings;
        Ok(())
    }
}

fn parse(document: &DocumentMut) -> anyhow::Result<Settings> {
    let settings: Settings = toml_edit::de::from_document(document.clone())?;
    anyhow::ensure!(settings.volume <= 100, "volume goes from 0 to 100");
    anyhow::ensure!(
        HOME_SCREENS.contains(&settings.home.screen.as_str()),
        "home.screen is one of {}",
        HOME_SCREENS.join(", ")
    );
    anyhow::ensure!(
        settings.home.url.is_empty() || is_web_address(&settings.home.url),
        "home.url starts with http:// or https://"
    );
    anyhow::ensure!(!settings.name.trim().is_empty(), "name is empty");
    Ok(settings)
}

pub fn is_web_address(url: &str) -> bool {
    let lower = url.get(..8).unwrap_or(url).to_ascii_lowercase();
    (lower.starts_with("http://") || lower.starts_with("https://"))
        && !url.contains(char::is_whitespace)
        && url.len() <= 8192
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file() -> (tempfile::TempDir, PathBuf) {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("sub/receiver.toml");
        (folder, path)
    }

    #[test]
    fn the_example_file_holds_the_defaults() {
        let example: DocumentMut = TEMPLATE.parse().unwrap();
        assert_eq!(parse(&example).unwrap(), Settings::default());
    }

    #[test]
    fn changes_keep_the_comments_and_survive_a_restart() {
        let (_folder, path) = file();
        let mut store = Store::open(&path).unwrap();
        let comments = |text: &str| {
            text.lines()
                .filter(|l| l.trim_start().starts_with('#'))
                .count()
        };
        let before = comments(&std::fs::read_to_string(&path).unwrap());
        store
            .set(&[
                ("home.url", "https://example.org/board".into()),
                ("home.refresh_sec", 60.into()),
                ("policy.approval", "open".into()),
            ])
            .unwrap();

        let text = std::fs::read_to_string(&path).unwrap();
        assert_eq!(comments(&text), before);
        let again = Store::open(&path).unwrap();
        assert_eq!(
            again.settings().home,
            Home {
                url: "https://example.org/board".into(),
                refresh_sec: 60,
                screen: "sky".into()
            }
        );
        assert_eq!(again.settings().policy.approval, Approval::Open);
    }

    #[test]
    fn a_bad_change_leaves_the_file_alone() {
        let (_folder, path) = file();
        let mut store = Store::open(&path).unwrap();
        let before = std::fs::read_to_string(&path).unwrap();
        assert!(
            store
                .set(&[("home.url", "file:///etc/passwd".into())])
                .is_err()
        );
        assert!(store.set(&[("home.screen", "nope".into())]).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), before);
        assert_eq!(store.settings().home.url, "");
    }

    #[test]
    fn a_misspelt_setting_is_an_error_and_not_a_surprise() {
        let (_folder, path) = file();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, "nmae = \"TV\"\n").unwrap();
        assert!(Store::open(&path).is_err());
    }

    #[test]
    fn an_edit_by_hand_survives_a_change_from_elsewhere() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("receiver.toml");
        let mut running = Store::open(&path).unwrap();
        Store::open(&path)
            .unwrap()
            .set(&[("name", "Meeting room".into())])
            .unwrap();
        running.set(&[("volume", 30.into())]).unwrap();
        let after = Store::open(&path).unwrap();
        assert_eq!(after.settings().name, "Meeting room");
        assert_eq!(after.settings().volume, 30);

        // A file that makes no sense is not taken over.
        std::fs::write(&path, "volume = 900\n").unwrap();
        running.set(&[("volume", 40.into())]).unwrap();
        assert_eq!(Store::open(&path).unwrap().settings().name, "Meeting room");
    }
}
