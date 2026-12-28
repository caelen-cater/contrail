//! Where a person's settings and keys go, and whether we are in a sandbox: for the display
//! and for the app that starts it.

use std::path::PathBuf;

/// Settings, which people may read and edit.
pub fn settings() -> Option<PathBuf> {
    #[cfg(windows)]
    return named("APPDATA");
    #[cfg(not(windows))]
    named("XDG_CONFIG_HOME", ".config")
}

/// Keys and what has to survive a restart. It stays on this computer.
pub fn state() -> Option<PathBuf> {
    #[cfg(windows)]
    return named("LOCALAPPDATA");
    #[cfg(not(windows))]
    named("XDG_STATE_HOME", ".local/state")
}

/// Whether this program runs in Flatpak's sandbox, where it reaches the desktop through
/// portals only.
pub fn in_flatpak() -> bool {
    std::path::Path::new("/.flatpak-info").exists()
}

#[cfg(windows)]
fn named(variable: &str) -> Option<PathBuf> {
    absolute(variable).map(|folder| folder.join("Contrail"))
}

#[cfg(not(windows))]
fn named(variable: &str, in_home: &str) -> Option<PathBuf> {
    let folder = absolute(variable).or_else(|| Some(absolute("HOME")?.join(in_home)))?;
    Some(folder.join("contrail"))
}

fn absolute(variable: &str) -> Option<PathBuf> {
    std::env::var_os(variable)
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
}
