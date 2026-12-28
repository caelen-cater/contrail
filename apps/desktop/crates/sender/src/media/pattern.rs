//! A picture that says when it was drawn, so that a test can tell how late the display is.
//! The same as `e2e/pages/pattern.html`: the time in milliseconds as 24 black and white
//! blocks, 8 more to check them, and a bar that moves. `e2e/src/frames.ts` reads it.

use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::Context;
use gst::prelude::*;

use super::{chain, filter};
use crate::capture::PATTERN;

const WIDTH: usize = 1280;
const HEIGHT: usize = 720;
const GREY: u8 = 126;
const BLACK: u8 = 16;
const WHITE: u8 = 235;

/// With this in `CONTRAIL_SHARE_PATTERN` it is a full desktop: small shapes everywhere, of
/// which a picture that stands on its own takes hundreds of packets. For a second there are
/// many of them, and for the next one there is none, as when somebody scrolls and reads.
const FULL: &str = "full";

pub(super) fn element(fps: u32) -> anyhow::Result<gst::Element> {
    if std::env::var(PATTERN).is_ok_and(|value| value == FULL) {
        return full();
    }
    let source = gst::ElementFactory::make("videotestsrc")
        .property("is-live", true)
        .property("do-timestamp", true)
        .property_from_str("pattern", "black")
        .build()?;
    let size = filter(&format!(
        "video/x-raw,format=I420,width={WIDTH},height={HEIGHT},framerate={fps}/1"
    ))?;
    let out = size.static_pad("src").context("no pad")?;
    let mut count = 0;
    let draw = std::sync::Mutex::new(move |luma: &mut [u8]| {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default();
        paint(luma, now.as_millis() as u32 & 0xff_ffff, count);
        count += 1;
    });
    out.add_probe(gst::PadProbeType::BUFFER, move |_, info| {
        if let Some(gst::PadProbeData::Buffer(buffer)) = &mut info.data
            && let Ok(mut picture) = buffer.make_mut().map_writable()
            && let Some(luma) = picture.get_mut(..WIDTH * HEIGHT)
            && let Ok(mut draw) = draw.lock()
        {
            draw(luma);
        }
        gst::PadProbeReturn::Ok
    });
    chain(gst::Bin::new(), &[source, size])
}

fn full() -> anyhow::Result<gst::Element> {
    const WIDTH: usize = 1920;
    const HEIGHT: usize = 1080;
    let source = gst::ElementFactory::make("videotestsrc")
        .property("is-live", true)
        .property("do-timestamp", true)
        .property_from_str("pattern", "black")
        .build()?;
    let size = filter(&format!(
        "video/x-raw,format=I420,width={WIDTH},height={HEIGHT},framerate=30/1"
    ))?;
    let out = size.static_pad("src").context("no pad")?;
    let count = std::sync::atomic::AtomicU64::new(0);
    out.add_probe(gst::PadProbeType::BUFFER, move |_, info| {
        let count = count.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        if count / 30 % 2 == 1 {
            return gst::PadProbeReturn::Drop;
        }
        if let Some(gst::PadProbeData::Buffer(buffer)) = &mut info.data
            && let Ok(mut picture) = buffer.make_mut().map_writable()
            && let Some(luma) = picture.get_mut(..WIDTH * HEIGHT)
        {
            for (at, tone) in luma.iter_mut().enumerate() {
                // The same mess every time, in squares of two pixels by two.
                let square = (at % WIDTH / 2 + at / WIDTH / 2 * WIDTH) as u32;
                let mess = square.wrapping_mul(2_654_435_761).rotate_left(13);
                *tone = 90 + (mess.wrapping_mul(3_266_489_917) >> 26) as u8;
            }
        }
        gst::PadProbeReturn::Ok
    });
    chain(gst::Bin::new(), &[source, size])
}

fn paint(luma: &mut [u8], time: u32, count: usize) {
    luma.fill(GREY);
    let mut fill = |x: usize, y: usize, width: usize, height: usize, tone: u8| {
        for row in y..y + height {
            let start = row * WIDTH + x;
            let end = (start + width).min((row + 1) * WIDTH);
            luma[start..end].fill(tone);
        }
    };
    let check = (0..24).fold(0, |check, bit| check ^ (time >> bit & 1) << (bit % 8));
    for block in 0..32 {
        let on = if block < 24 {
            time >> block & 1
        } else {
            check >> (block - 24) & 1
        };
        let (column, row) = (block as usize % 16, block as usize / 16);
        let tone = if on == 1 { WHITE } else { BLACK };
        fill(80 + column * 70, 80 + row * 90, 70, 90, tone);
    }
    fill(count * 8 % WIDTH, 420, 60, 240, WHITE);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_time_can_be_read_back() {
        let mut luma = vec![0; WIDTH * HEIGHT];
        let time = 0x5a_31f7;
        paint(&mut luma, time, 7);
        let bit = |block: usize| {
            let x = 80 + (block % 16) * 70 + 35;
            let y = 80 + (block / 16) * 90 + 45;
            u32::from(luma[y * WIDTH + x] > 128)
        };
        assert_eq!((0..24).fold(0, |read, at| read | bit(at) << at), time);
    }
}
