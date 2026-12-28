//! What is shared: a screen, a window or a part of a screen, and how GStreamer gets at it.

use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use anyhow::Context;
use gst::prelude::*;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Surface {
    Screen,
    Window,
    Region,
}

/// In pixels of the picture, from its upper left corner.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Area {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

#[derive(Clone)]
pub enum Source {
    #[cfg(target_os = "linux")]
    Portal(Arc<crate::capture::portal::Stream>),
    #[cfg(target_os = "linux")]
    X11(crate::capture::x11::Target),
    #[cfg(windows)]
    Windows(crate::capture::windows::Target),
    /// A picture that is drawn here, for tests.
    Pattern,
}

#[derive(Clone)]
pub struct Shot {
    pub source: Source,
    pub surface: Surface,
    /// What a window calls itself.
    pub title: Option<String>,
    pub crop: Option<Area>,
}

/// A shot that is ready to be used once.
pub struct Feed {
    shot: Shot,
    /// PipeWire's connection. It cannot be used for a second pipeline after the first.
    #[cfg(target_os = "linux")]
    remote: Option<std::os::fd::OwnedFd>,
}

impl Shot {
    pub fn pattern() -> Self {
        Self {
            source: Source::Pattern,
            surface: Surface::Screen,
            title: None,
            crop: None,
        }
    }

    pub async fn open(&self) -> anyhow::Result<Feed> {
        #[cfg(target_os = "linux")]
        let remote = match &self.source {
            Source::Portal(stream) => Some(stream.remote().await?),
            _ => None,
        };
        Ok(Feed {
            shot: self.clone(),
            #[cfg(target_os = "linux")]
            remote,
        })
    }
}

impl Feed {
    /// Calls `ended` when there is nothing to take pictures of any more, where the source
    /// does not say so itself. It may call it after `stopped` as well.
    pub(super) fn watch(&self, stopped: &Arc<AtomicBool>, ended: impl Fn() + Send + 'static) {
        #[cfg(target_os = "linux")]
        if let Source::X11(crate::capture::x11::Target::Window(window)) = self.shot.source {
            crate::capture::x11::watch(window, stopped.clone(), ended);
        }
        #[cfg(windows)]
        if let Source::Windows(crate::capture::windows::Target::Window(window)) = self.shot.source {
            crate::capture::windows::watch(window, stopped.clone(), ended);
        }
    }

    pub(super) fn surface(&self) -> Surface {
        self.shot.surface
    }

    /// One element, or a bin around several, that gives raw pictures as they come.
    pub(super) fn element(&self, fps: u32) -> anyhow::Result<gst::Element> {
        let source = match &self.shot.source {
            #[cfg(target_os = "linux")]
            Source::Portal(stream) => {
                stream.element(self.remote.as_ref().context("no way to the picture")?)?
            }
            #[cfg(target_os = "linux")]
            Source::X11(target) => target.element(fps)?,
            #[cfg(windows)]
            Source::Windows(target) => target.element(fps)?,
            Source::Pattern => super::pattern::element(fps)?,
        };
        let Some(area) = self.shot.crop else {
            return Ok(source);
        };
        let crop = gst::ElementFactory::make("videocrop").build()?;
        keep_area(&crop, area)?;
        chain(gst::Bin::new(), &[source, crop])
    }

    /// The picture as it is now, as a PNG. Takes a moment, so it is not for a task that
    /// others wait for.
    pub fn picture(&self) -> anyhow::Result<Vec<u8>> {
        let pipeline = gst::Pipeline::new();
        let source = self.element(10)?;
        let convert = gst::ElementFactory::make("videoconvert").build()?;
        let code = gst::ElementFactory::make("pngenc")
            .property("compression-level", 1u32)
            .property("snapshot", true)
            .build()?;
        let sink = gst_app::AppSink::builder().sync(false).build();
        let elements = [&source, &convert, &code, sink.upcast_ref()];
        pipeline.add_many(elements)?;
        gst::Element::link_many(elements)?;
        let taken = (|| {
            pipeline.set_state(gst::State::Playing)?;
            let sample = sink
                .try_pull_sample(gst::ClockTime::from_seconds(5))
                .context("no picture came")?;
            let buffer = sample.buffer().context("an empty picture came")?;
            Ok(buffer.map_readable()?.to_vec())
        })();
        let _ = pipeline.set_state(gst::State::Null);
        taken
    }
}

/// Elements in a row, as one element with the last one's source pad.
pub(crate) fn chain(bin: gst::Bin, elements: &[gst::Element]) -> anyhow::Result<gst::Element> {
    bin.add_many(elements)?;
    gst::Element::link_many(elements)?;
    let pad = elements
        .last()
        .and_then(|last| last.static_pad("src"))
        .context("nothing to give")?;
    bin.add_pad(&gst::GhostPad::with_target(&pad)?)?;
    Ok(bin.upcast())
}

/// `videocrop` is told what to take off, and that changes with the size of the picture.
fn keep_area(crop: &gst::Element, area: Area) -> anyhow::Result<()> {
    let pad = crop.static_pad("sink").context("no pad")?;
    let element = crop.downgrade();
    pad.add_probe(gst::PadProbeType::EVENT_DOWNSTREAM, move |_, info| {
        if let Some(gst::PadProbeData::Event(event)) = &info.data
            && let gst::EventView::Caps(caps) = event.view()
            && let Ok(video) = gst_video::VideoInfo::from_caps(caps.caps())
            && let Some(crop) = element.upgrade()
        {
            let [left, top, right, bottom] = margins(area, video.width(), video.height());
            crop.set_property("left", left);
            crop.set_property("top", top);
            crop.set_property("right", right);
            crop.set_property("bottom", bottom);
        }
        gst::PadProbeReturn::Ok
    });
    Ok(())
}

/// How much to take off each side. Never everything.
fn margins(area: Area, width: u32, height: u32) -> [i32; 4] {
    let one = |from: u32, length: u32, whole: u32| {
        let from = from.min(whole.saturating_sub(2));
        let length = length.clamp(2, whole.saturating_sub(from).max(2));
        (from as i32, whole.saturating_sub(from + length) as i32)
    };
    let (left, right) = one(area.x, area.width, width);
    let (top, bottom) = one(area.y, area.height, height);
    [left, top, right, bottom]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_area_leaves_the_rest_out() {
        let area = |x, y, width, height| Area {
            x,
            y,
            width,
            height,
        };
        assert_eq!(
            margins(area(100, 50, 640, 360), 1920, 1080),
            [100, 50, 1180, 670]
        );
        // The screen got smaller in the meantime.
        assert_eq!(margins(area(1000, 0, 900, 500), 1280, 400), [1000, 0, 0, 0]);
        assert_eq!(margins(area(5000, 0, 10, 10), 1280, 720)[0], 1278);
    }

    #[tokio::test]
    async fn a_picture_of_a_part_has_the_size_of_the_part() {
        gst::init().unwrap();
        let mut shot = Shot::pattern();
        shot.crop = Some(Area {
            x: 200,
            y: 100,
            width: 320,
            height: 240,
        });
        let png = shot.open().await.unwrap().picture().unwrap();
        assert_eq!(&png[1..4], b"PNG");
        let size = |at: usize| u32::from_be_bytes(png[at..at + 4].try_into().unwrap());
        assert_eq!((size(16), size(20)), (320, 240));
    }
}
