//! What this computer plays, for the display to play it too.

use gst::prelude::*;

/// The sound server's name for "whatever comes out of the usual speakers".
#[cfg(target_os = "linux")]
const SPEAKERS: &str = "@DEFAULT_MONITOR@";

/// `None` on a computer that plays no sound. Then the picture goes alone.
#[cfg(target_os = "linux")]
pub(super) fn source() -> Option<gst::Element> {
    let make = || {
        gst::ElementFactory::make("pulsesrc")
            .property("device", SPEAKERS)
            .property("client-name", "Contrail")
            // In microseconds. The usual fifth of a second would put it behind the picture.
            .property("buffer-time", 40_000i64)
            .property("latency-time", 10_000i64)
            .property("provide-clock", false)
            .build()
    };
    let trial = make().ok()?;
    let works = trial.set_state(gst::State::Ready).is_ok();
    let _ = trial.set_state(gst::State::Null);
    if !works {
        tracing::info!("there is no sound to share");
        return None;
    }
    make().ok()
}

#[cfg(not(target_os = "linux"))]
pub(super) fn source() -> Option<gst::Element> {
    None
}
