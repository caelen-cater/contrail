//! Pictures as the display needs them: not more of them than it takes, and some even while
//! nothing moves.
//!
//! Desktops give a picture when something has changed, and none otherwise. A display that
//! has lost one, or has only just connected, would then wait for ever. So the last one is
//! given again now and then.

use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use gst::prelude::*;

/// How long there may be nothing new.
const PATIENCE: Duration = Duration::from_millis(250);
const LOOK_EVERY: Duration = Duration::from_millis(40);

struct Last {
    picture: Option<gst::Buffer>,
    /// When one was passed on.
    at: Instant,
    /// The picture came too soon after the one before it, and has not been passed on.
    waiting: bool,
}

impl Last {
    fn pass_on(&mut self, source: &gst_app::AppSrc) -> Result<gst::FlowSuccess, gst::FlowError> {
        let Some(picture) = &self.picture else {
            return Ok(gst::FlowSuccess::Ok);
        };
        // The same memory, with a time of its own.
        let mut again = picture.copy();
        if let Some(again) = again.get_mut() {
            again.set_pts(None);
            again.set_dts(None);
            again.set_duration(None);
        }
        self.at = Instant::now();
        self.waiting = false;
        source.push_buffer(again)
    }
}

/// Pictures go into the first element and come out of the second. The two are in one
/// pipeline, but not linked. At most `fps` come in a second, and that is what they say of
/// themselves: a desktop often does not know, and an encoder goes by it.
pub(super) fn bridge(fps: u32) -> anyhow::Result<(gst::Element, gst::Element)> {
    let out = gst_app::AppSrc::builder()
        .is_live(true)
        .do_timestamp(true)
        .format(gst::Format::Time)
        .max_buffers(1)
        .leaky_type(gst_app::AppLeakyType::Downstream)
        .build();
    let last = Arc::new(Mutex::new(Last {
        picture: None,
        at: Instant::now(),
        waiting: false,
    }));
    // Screens and clocks do not agree to the last microsecond.
    let apart = Duration::from_secs(1) / fps * 4 / 5;

    let (source, kept) = (out.downgrade(), last.clone());
    let take = move |sink: &gst_app::AppSink| {
        let sample = sink.pull_sample().map_err(|_| gst::FlowError::Eos)?;
        let source = source.upgrade().ok_or(gst::FlowError::Flushing)?;
        let picture = sample.buffer_owned().ok_or(gst::FlowError::Error)?;
        if let Some(caps) = sample.caps() {
            let mut caps = caps.to_owned();
            if let Some(about) = caps.make_mut().structure_mut(0) {
                about.set("framerate", gst::Fraction::new(fps as i32, 1));
                about.remove_field("max-framerate");
            }
            if source.caps().as_ref() != Some(&caps) {
                source.set_caps(Some(&caps));
            }
        }
        let mut last = kept.lock().unwrap_or_else(PoisonError::into_inner);
        last.picture = Some(picture);
        if last.at.elapsed() < apart {
            last.waiting = true;
            return Ok(gst::FlowSuccess::Ok);
        }
        last.pass_on(&source)
    };
    let source = out.downgrade();
    let into = gst_app::AppSink::builder()
        // PipeWire connects nothing that does not say what kind of stream it wants.
        .caps(&gst::Caps::new_empty_simple("video/x-raw"))
        .sync(false)
        .max_buffers(1)
        .drop(true)
        .callbacks(
            gst_app::AppSinkCallbacks::builder()
                .new_sample(take)
                .eos(move |_| {
                    if let Some(source) = source.upgrade() {
                        let _ = source.end_of_stream();
                    }
                })
                .build(),
        )
        .build();
    into.set_property("async", false);

    let source = out.downgrade();
    std::thread::Builder::new()
        .name("still".into())
        .spawn(move || {
            loop {
                std::thread::sleep(LOOK_EVERY);
                let Some(source) = source.upgrade() else {
                    return;
                };
                let mut last = last.lock().unwrap_or_else(PoisonError::into_inner);
                let since = last.at.elapsed();
                if since >= PATIENCE || last.waiting && since >= apart {
                    let _ = last.pass_on(&source);
                }
            }
        })?;
    Ok((into.upcast(), out.upcast()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    /// How many pictures come out in this time when so many go in a second.
    fn count(rate: &str, time: Duration) -> u32 {
        gst::init().unwrap();
        let pipeline = gst::Pipeline::new();
        let source = gst::ElementFactory::make("videotestsrc")
            .property("is-live", true)
            .build()
            .unwrap();
        let rate = super::super::filter(&format!("video/x-raw,framerate={rate}")).unwrap();
        let (into, out) = bridge(30).unwrap();
        let count = Arc::new(AtomicU32::new(0));
        let sink = gst::ElementFactory::make("fakesink")
            .property("sync", false)
            .build()
            .unwrap();
        pipeline
            .add_many([&source, &rate, &into, &out, &sink])
            .unwrap();
        gst::Element::link_many([&source, &rate, &into]).unwrap();
        out.link(&sink).unwrap();
        let (seen, last) = (count.clone(), Mutex::new(None));
        sink.static_pad("sink")
            .unwrap()
            .add_probe(gst::PadProbeType::BUFFER, move |_, info| {
                let pts = info.buffer().and_then(|buffer| buffer.pts());
                let before = last.lock().unwrap().replace(pts);
                assert!(pts.is_some() && before.is_none_or(|before| before < pts));
                seen.fetch_add(1, Ordering::Relaxed);
                gst::PadProbeReturn::Ok
            });
        pipeline.set_state(gst::State::Playing).unwrap();
        std::thread::sleep(time);
        pipeline.set_state(gst::State::Null).unwrap();
        count.load(Ordering::Relaxed)
    }

    #[test]
    fn one_picture_becomes_several_a_second() {
        let seen = count("1/10", Duration::from_millis(1600));
        assert!((4..=7).contains(&seen), "{seen} pictures");
    }

    #[test]
    fn a_fast_screen_is_held_back() {
        let seen = count("120/1", Duration::from_secs(1));
        assert!((20..=36).contains(&seen), "{seen} pictures");
    }
}
