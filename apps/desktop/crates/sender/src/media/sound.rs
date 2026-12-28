//! What this computer plays, for the display to play it too.

use gst::prelude::*;

/// `None` on a computer that plays no sound. Then the picture goes alone.
pub(super) fn source() -> Option<gst::Element> {
    let trial = make().ok()?;
    let works = trial.set_state(gst::State::Ready).is_ok();
    let _ = trial.set_state(gst::State::Null);
    if !works {
        tracing::info!("there is no sound to share");
        return None;
    }
    make().ok()
}

#[cfg(target_os = "linux")]
fn make() -> Result<gst::Element, gst::glib::BoolError> {
    gst::ElementFactory::make("pulsesrc")
        // The sound server's name for "whatever comes out of the usual speakers".
        .property("device", "@DEFAULT_MONITOR@")
        .property("client-name", "Contrail")
        // In microseconds. The usual fifth of a second would put it behind the picture.
        .property("buffer-time", 40_000i64)
        .property("latency-time", 10_000i64)
        .property("provide-clock", false)
        .build()
}

#[cfg(windows)]
fn make() -> Result<gst::Element, gst::glib::BoolError> {
    gst::ElementFactory::make("wasapi2src")
        .property("loopback", true)
        .property("low-latency", true)
        .property("provide-clock", false)
        .build()
}
