//! No display at all. Used by tests, and to check a machine over SSH.

use std::io::Write;
use std::sync::mpsc::channel;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use gst::prelude::*;

use super::{Layering, Order, StageEvent, StageOptions, Started};
use crate::media::VideoOutput;

/// Set to a path, every decoded picture is written there as it would have
/// reached the display: a line of JSON, then 640 by 360 grey pixels.
const FRAMES_TO: &str = "CONTRAIL_FRAMES_TO";
const WIDTH: i32 = 640;
const HEIGHT: i32 = 360;

pub(super) fn run(options: StageOptions) -> anyhow::Result<()> {
    let (orders, inbox) = channel::<Order>();
    let frames = std::env::var_os(FRAMES_TO)
        .map(std::fs::File::create)
        .transpose()?;
    let output = Arc::new(HeadlessOutput {
        frames: frames.map(|file| Arc::new(Mutex::new(file))),
    });
    let orders = Mutex::new(orders);
    let control = Arc::new(move |order| {
        if let Ok(orders) = orders.lock() {
            let _ = orders.send(order);
        }
    });
    let StageOptions { ready, events, .. } = options;
    ready(Started {
        control,
        output,
        layering: Layering::VideoBelowUi,
        size: (1920, 1080),
        other_pages: true,
    });
    // There is no page here to say what it shows, so it always shows what it should.
    while let Ok(order) = inbox.recv() {
        match order {
            Order::Overlay(overlay) => {
                let _ = events.send(StageEvent::Shown(overlay.phase.wants()));
            }
            Order::Quit => break,
            _ => {}
        }
    }
    Ok(())
}

struct HeadlessOutput {
    frames: Option<Arc<Mutex<std::fs::File>>>,
}

impl VideoOutput for HeadlessOutput {
    fn sink(&self) -> anyhow::Result<gst::Element> {
        let Some(frames) = self.frames.clone() else {
            return Ok(gst::ElementFactory::make("fakesink")
                .property("sync", true)
                .build()?);
        };
        let arrived = Arc::new(Mutex::new(std::collections::VecDeque::new()));
        let bin = gst::parse::bin_from_description(
            &format!(
                "identity name=arrival silent=true ! videoconvertscale add-borders=false \
                 ! video/x-raw,format=GRAY8,width={WIDTH},height={HEIGHT} ! appsink name=out max-buffers=4"
            ),
            true,
        )?;
        let size = Arc::new(Mutex::new((0, 0)));
        let entry = bin
            .by_name("arrival")
            .and_then(|e| e.static_pad("sink"))
            .ok_or_else(|| anyhow::anyhow!("no pad"))?;
        // The time is taken when the decoder hands the picture over, before scaling it for the test.
        let (times, dimensions) = (arrived.clone(), size.clone());
        entry.add_probe(
            gst::PadProbeType::BUFFER | gst::PadProbeType::EVENT_DOWNSTREAM,
            move |_, info| {
                match &info.data {
                    Some(gst::PadProbeData::Buffer(_)) => {
                        let now = SystemTime::now()
                            .duration_since(UNIX_EPOCH)
                            .unwrap_or_default();
                        if let Ok(mut times) = times.lock() {
                            times.push_back(now.as_micros() as u64);
                        }
                    }
                    Some(gst::PadProbeData::Event(event)) => {
                        if let gst::EventView::Caps(caps) = event.view()
                            && let Ok(video) = gst_video::VideoInfo::from_caps(caps.caps())
                            && let Ok(mut size) = dimensions.lock()
                        {
                            *size = (video.width(), video.height());
                        }
                    }
                    _ => {}
                }
                gst::PadProbeReturn::Ok
            },
        );

        let sink = bin
            .by_name("out")
            .and_downcast::<gst_app::AppSink>()
            .ok_or_else(|| anyhow::anyhow!("no appsink"))?;
        sink.set_property("sync", false);
        let write = move |sink: &gst_app::AppSink| {
            let sample = sink.pull_sample().map_err(|_| gst::FlowError::Eos)?;
            let at = arrived
                .lock()
                .ok()
                .and_then(|mut times| times.pop_front())
                .unwrap_or_default();
            let (width, height) = size.lock().map(|size| *size).unwrap_or_default();
            let buffer = sample.buffer().ok_or(gst::FlowError::Error)?;
            let map = buffer.map_readable().map_err(|_| gst::FlowError::Error)?;
            let mut file = frames.lock().map_err(|_| gst::FlowError::Error)?;
            let head = format!(
                "{{\"at\":{at},\"width\":{width},\"height\":{height},\"bytes\":{}}}\n",
                map.len()
            );
            file.write_all(head.as_bytes())
                .and_then(|()| file.write_all(&map))
                .map_err(|_| gst::FlowError::Error)?;
            Ok(gst::FlowSuccess::Ok)
        };
        sink.set_callbacks(
            gst_app::AppSinkCallbacks::builder()
                .new_sample(write)
                .build(),
        );
        Ok(bin.upcast())
    }
}
