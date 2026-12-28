//! WebKit keeps web pages in a sandbox made with user namespaces. Some systems do not
//! allow those, Ubuntu 24.04 among them, and WebKit then takes the whole program down.
//! Our own screens can do without. Pages from elsewhere cannot.

use std::os::unix::process::CommandExt;
use std::process::{Command, Stdio};

const OFF: &str = "WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS";

/// Starts the program again without the sandbox when the system does not allow it.
/// WebKit only reads that from the environment. Call it before anything else.
pub fn prepare() -> anyhow::Result<()> {
    // Flatpak has a sandbox of its own for each page, and WebKit uses that.
    if !is_on() || crate::folders::in_flatpak() || starts() {
        return Ok(());
    }
    tracing::warn!(
        "this system does not let web pages be kept apart, so only Contrail's own screens can be shown. packaging/apparmor changes that"
    );
    Err(Command::new(std::env::current_exe()?)
        .args(std::env::args_os().skip(1))
        .env(OFF, "1")
        .exec()
        .into())
}

pub fn is_on() -> bool {
    std::env::var_os(OFF).is_none()
}

fn starts() -> bool {
    Command::new("bwrap")
        .args(["--unshare-user", "--ro-bind", "/", "/", "true"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}
