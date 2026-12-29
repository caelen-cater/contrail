//! Pictures of another program on this computer, which come through a socket
//! (GStreamer's `unixfdsink` and `unixfdsrc`) and are decoded already.

use std::path::Path;

use anyhow::Context;
use gst::prelude::*;

use super::mirror::show_at_once;
use super::{MediaEvent, Reporter, VideoOutput};

pub(super) struct Beside {
    pipeline: gst::Pipeline,
}

impl Beside {
    /// The socket has to be there. The pictures may take as long as they like: a phone
    /// whose screen stands still sends one and no more, so nothing here may miss it.
    pub(super) fn start(
        socket: &Path,
        output: &dyn VideoOutput,
        report: Reporter,
    ) -> anyhow::Result<Self> {
        let source = gst::ElementFactory::make("unixfdsrc")
            .property("socket-path", socket.to_str().context("an odd path")?)
            .build()?;
        // The display has the last word on speed. What it has no time for is old.
        let queue = gst::ElementFactory::make("queue")
            .property("max-size-buffers", 2u32)
            .property("max-size-bytes", 0u32)
            .property("max-size-time", 0u64)
            .property_from_str("leaky", "downstream")
            .build()?;
        let sink = output.sink()?;
        show_at_once(&sink);
        let pipeline = gst::Pipeline::new();
        pipeline.add_many([&source, &queue, &sink])?;
        gst::Element::link_many([&source, &queue, &sink])?;

        let pad = source.static_pad("src").context("no pad")?;
        // Before the other program has a picture, the format of its pictures is a word that
        // no element knows.
        pad.add_probe(gst::PadProbeType::EVENT_DOWNSTREAM, |_, info| {
            let is_real = info.event().is_none_or(|event| match event.view() {
                gst::EventView::Caps(caps) => caps
                    .caps()
                    .structure(0)
                    .is_some_and(|format| format.name() != "NULL"),
                _ => true,
            });
            if is_real {
                gst::PadProbeReturn::Ok
            } else {
                gst::PadProbeReturn::Handled
            }
        });
        let first = report.clone();
        let pad = sink.static_pad("sink").context("no pad")?;
        pad.add_probe(gst::PadProbeType::BUFFER, move |_, _| {
            first.send(MediaEvent::FirstFrame);
            gst::PadProbeReturn::Remove
        });
        if let Some(bus) = pipeline.bus() {
            bus.set_sync_handler(move |_, message| {
                match message.view() {
                    gst::MessageView::Eos(_) => report.send(MediaEvent::Ended),
                    gst::MessageView::Error(error) => {
                        tracing::debug!(error = %error.error(), "the pictures of the other program end");
                        report.send(MediaEvent::Ended);
                    }
                    _ => {}
                }
                gst::BusSyncReply::Drop
            });
        }
        let started = pipeline.set_state(gst::State::Playing);
        // From here on the pipeline has to be stopped, whatever happens.
        let beside = Self { pipeline };
        started.context("the pictures of the other program do not start")?;
        Ok(beside)
    }
}

impl Drop for Beside {
    fn drop(&mut self) {
        let _ = self.pipeline.set_state(gst::State::Null);
    }
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;
    use std::time::Duration;

    struct Nowhere;

    impl VideoOutput for Nowhere {
        fn sink(&self) -> anyhow::Result<gst::Element> {
            Ok(gst::ElementFactory::make("fakesink").build()?)
        }
    }

    /// The other program starts to send long after it was there, and ends in its own way.
    #[test]
    fn the_first_picture_and_the_end_are_noticed() {
        crate::init().unwrap();
        let folder = tempfile::tempdir().unwrap();
        let socket = folder.path().join("video");
        let other = gst::parse::launch(&format!(
            "appsrc name=pictures format=time ! videoconvert ! video/x-raw,format=I420 ! unixfdsink sync=false async=false socket-path=\"{}\"",
            socket.display()
        ))
        .unwrap()
        .downcast::<gst::Pipeline>()
        .unwrap();
        other.set_state(gst::State::Playing).unwrap();
        while !socket.exists() {
            std::thread::sleep(Duration::from_millis(10));
        }

        let (sender, mut events) = tokio::sync::mpsc::unbounded_channel();
        let report = Reporter { run: 1, sender };
        let beside = Beside::start(&socket, &Nowhere, report).unwrap();
        std::thread::sleep(Duration::from_millis(300));
        assert!(events.try_recv().is_err(), "there is nothing to see yet");

        let source = other.by_name("pictures").unwrap();
        let caps = gst::Caps::builder("video/x-raw")
            .field("format", "GRAY8")
            .field("width", 64)
            .field("height", 64)
            .field("framerate", gst::Fraction::new(30, 1))
            .build();
        source.set_property("caps", caps);
        let mut picture = gst::Buffer::with_size(64 * 64).unwrap();
        picture
            .get_mut()
            .unwrap()
            .set_pts(gst::ClockTime::from_mseconds(1));
        let _ = source.emit_by_name::<gst::FlowReturn>("push-buffer", &[&picture]);
        assert_eq!(
            events.blocking_recv().unwrap().event,
            MediaEvent::FirstFrame
        );
        let _ = source.emit_by_name::<gst::FlowReturn>("end-of-stream", &[]);
        assert_eq!(events.blocking_recv().unwrap().event, MediaEvent::Ended);
        drop(beside);
        other.set_state(gst::State::Null).unwrap();
    }
}
