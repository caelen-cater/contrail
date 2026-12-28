//! The stages: a window on Linux or Windows, and the whole of a small computer.

#[cfg(all(feature = "desktop", target_os = "linux"))]
mod desktop;
#[cfg(all(feature = "kiosk", target_os = "linux"))]
mod kiosk;
#[cfg(all(feature = "desktop", target_os = "linux"))]
mod sandbox;
#[cfg(windows)]
mod windows;

pub use contrail_display::stage::*;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Desktop,
    /// Full screen on a small computer that runs nothing else.
    Kiosk,
    Headless,
}

/// To be called before anything else. May start the program again.
pub fn prepare(kind: Kind) -> anyhow::Result<()> {
    match kind {
        #[cfg(all(feature = "desktop", target_os = "linux"))]
        Kind::Desktop => sandbox::prepare(),
        _ => Ok(()),
    }
}

/// Runs the display on this thread until it is told to quit.
pub fn run(kind: Kind, options: StageOptions) -> anyhow::Result<()> {
    match kind {
        #[cfg(windows)]
        Kind::Desktop => windows::run(options),
        #[cfg(all(feature = "desktop", target_os = "linux"))]
        Kind::Desktop => desktop::run(options),
        #[cfg(all(feature = "kiosk", target_os = "linux"))]
        Kind::Kiosk => kiosk::run(options),
        Kind::Headless => headless::run(options),
        #[allow(unreachable_patterns)]
        Kind::Desktop => {
            anyhow::bail!("this build has no desktop window. Build it with the `desktop` feature")
        }
        #[allow(unreachable_patterns)]
        Kind::Kiosk => {
            anyhow::bail!("this build has no kiosk. Build it on Linux with the `kiosk` feature")
        }
    }
}
