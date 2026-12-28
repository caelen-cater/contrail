//! The stages of a Linux computer.

#[cfg(feature = "desktop")]
mod desktop;
#[cfg(feature = "kiosk")]
mod kiosk;
#[cfg(feature = "desktop")]
mod sandbox;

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
        #[cfg(feature = "desktop")]
        Kind::Desktop => sandbox::prepare(),
        _ => Ok(()),
    }
}

/// Runs the display on this thread until it is told to quit.
pub fn run(kind: Kind, options: StageOptions) -> anyhow::Result<()> {
    match kind {
        #[cfg(feature = "desktop")]
        Kind::Desktop => desktop::run(options),
        #[cfg(not(feature = "desktop"))]
        Kind::Desktop => {
            anyhow::bail!("this build has no desktop window. Build it with the `desktop` feature")
        }
        #[cfg(feature = "kiosk")]
        Kind::Kiosk => kiosk::run(options),
        #[cfg(not(feature = "kiosk"))]
        Kind::Kiosk => anyhow::bail!("this build has no kiosk. Build it with the `kiosk` feature"),
        Kind::Headless => headless::run(options),
    }
}
