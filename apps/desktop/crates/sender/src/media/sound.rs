//! What this computer plays, for the display to play it too.
//!
//! It comes out of a pipeline of its own. Speakers come and go, somebody pulls out their
//! headphones, a sound server starts again: none of that may take the picture along.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use anyhow::Context;
use gst::prelude::*;

const RAW: &str = "audio/x-raw,format=S16LE,rate=48000,channels=2,layout=interleaved";
/// 30 milliseconds of that. What waited longer, for the connection to come up, is old.
const FRESH: u64 = 48 * 2 * 2 * 30;
const LOOK_EVERY: Duration = Duration::from_millis(200);
const TRY_AGAIN_AFTER: Duration = Duration::from_secs(1);

/// The sound until `stopped`, whatever happens to the speakers. `None` on a computer that
/// plays none. Then the picture goes alone.
pub(super) fn source(stopped: &Arc<AtomicBool>) -> anyhow::Result<Option<gst::Element>> {
    if !works() {
        tracing::info!("there is no sound to share");
        return Ok(None);
    }
    let out = queue()?;
    let (into, stopped) = (out.downgrade(), stopped.clone());
    std::thread::Builder::new()
        .name("sound".into())
        .spawn(move || {
            while !stopped.load(Ordering::Relaxed) {
                if let Err(error) = listen(&into, &stopped) {
                    tracing::info!(error = %format!("{error:#}"), "the sound has stopped, trying again");
                    std::thread::sleep(TRY_AGAIN_AFTER);
                }
            }
        })?;
    Ok(Some(out.upcast()))
}

fn queue() -> anyhow::Result<gst_app::AppSrc> {
    Ok(gst_app::AppSrc::builder()
        .caps(&RAW.parse::<gst::Caps>()?)
        .is_live(true)
        .do_timestamp(true)
        .format(gst::Format::Time)
        .max_bytes(FRESH)
        .leaky_type(gst_app::AppLeakyType::Downstream)
        .build())
}

fn works() -> bool {
    let Ok(trial) = make() else { return false };
    let works = trial.set_state(gst::State::Ready).is_ok();
    let _ = trial.set_state(gst::State::Null);
    works
}

/// Passes the sound on until it breaks off, or nobody wants it any more.
fn listen(into: &gst::glib::WeakRef<gst_app::AppSrc>, stopped: &AtomicBool) -> anyhow::Result<()> {
    let pipeline = gst::Pipeline::new();
    let source = make()?;
    let make = |name: &str| gst::ElementFactory::make(name).build();
    let (convert, resample) = (make("audioconvert")?, make("audioresample")?);
    let into = into.clone();
    let pass_on = move |sink: &gst_app::AppSink| {
        let sample = sink.pull_sample().map_err(|_| gst::FlowError::Eos)?;
        let out = into.upgrade().ok_or(gst::FlowError::Eos)?;
        let mut sound = sample.buffer_owned().ok_or(gst::FlowError::Error)?;
        // It is said to be from now. The two pipelines do not have the same time.
        let about = sound.make_mut();
        about.set_pts(None);
        about.set_dts(None);
        let _ = out.push_buffer(sound);
        Ok(gst::FlowSuccess::Ok)
    };
    let sink = gst_app::AppSink::builder()
        .caps(&RAW.parse::<gst::Caps>()?)
        .sync(false)
        .callbacks(
            gst_app::AppSinkCallbacks::builder()
                .new_sample(pass_on)
                .build(),
        )
        .build();
    let chain = [&source, &convert, &resample, sink.upcast_ref()];
    pipeline.add_many(chain)?;
    gst::Element::link_many(chain)?;
    let bus = pipeline.bus().context("no bus")?;
    let ended = (|| {
        pipeline.set_state(gst::State::Playing)?;
        while !stopped.load(Ordering::Relaxed) {
            let message = bus.timed_pop_filtered(
                gst::ClockTime::from_mseconds(LOOK_EVERY.as_millis() as u64),
                &[gst::MessageType::Error, gst::MessageType::Eos],
            );
            if let Some(message) = message {
                match message.view() {
                    gst::MessageView::Error(error) => anyhow::bail!("{}", error.error()),
                    _ => anyhow::bail!("it came to an end"),
                }
            }
        }
        Ok(())
    })();
    let _ = pipeline.set_state(gst::State::Null);
    ended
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_waits_for_the_connection_does_not_pile_up() {
        gst::init().unwrap();
        let out = queue().unwrap();
        // It gives nothing in this state, as when nobody takes it.
        out.set_state(gst::State::Paused).unwrap();
        for _ in 0..100 {
            let mut sound = gst::Buffer::with_size(480 * 4).unwrap();
            let about = sound.make_mut();
            about.set_duration(gst::ClockTime::from_mseconds(10));
            out.push_buffer(sound).unwrap();
        }
        let waiting = out.current_level_buffers();
        out.set_state(gst::State::Null).unwrap();
        assert!((2..=5).contains(&waiting), "{waiting} are waiting");
    }
}
