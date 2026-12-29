//! Which way up a photograph is. Phones store it the way their sensor lies and write into
//! the file how to turn it. Whether an element of GStreamer passes that on depends on which
//! ones it picks for the file, so it is read here, as the file goes by.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use gst::prelude::*;

/// What comes before the picture in a photograph. A small copy of it is in there as well.
const LONGEST_HEAD: usize = 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Found {
    /// Not enough of the file has come.
    NotYet,
    /// The number that EXIF has for it, from 1 to 8. 1 is upright.
    Orientation(u16),
    /// This is no JPEG, and other files are left to GStreamer.
    Nothing,
}

/// Turns the pictures in `turn`, a `videoflip`, by what is in the file that comes out of
/// `file`.
pub(super) fn by_the_file(file: &gst::Pad, turn: &gst::Element) {
    let known = Arc::new(AtomicBool::new(false));
    if let Some(pictures) = turn.static_pad("sink") {
        // Whoever comes after this would turn it once more.
        let known = known.clone();
        pictures.add_probe(gst::PadProbeType::EVENT_DOWNSTREAM, move |_, info| {
            let says_it_too = info.event().is_some_and(|event| match event.view() {
                gst::EventView::Tag(tags) => {
                    tags.tag().index::<gst::tags::ImageOrientation>(0).is_some()
                }
                _ => false,
            });
            if says_it_too && known.load(Ordering::Relaxed) {
                gst::PadProbeReturn::Drop
            } else {
                gst::PadProbeReturn::Ok
            }
        });
    }

    let (turn, head) = (turn.downgrade(), Mutex::new(Vec::new()));
    file.add_probe(gst::PadProbeType::BUFFER, move |_, info| {
        let (Some(buffer), Ok(mut head)) = (info.buffer(), head.lock()) else {
            return gst::PadProbeReturn::Ok;
        };
        if let Ok(data) = buffer.map_readable() {
            head.extend_from_slice(&data);
        }
        let orientation = match read(&head) {
            Found::NotYet if head.len() < LONGEST_HEAD => return gst::PadProbeReturn::Ok,
            Found::NotYet => 1,
            Found::Orientation(number) => number,
            Found::Nothing => return gst::PadProbeReturn::Remove,
        };
        known.store(true, Ordering::Relaxed);
        if let Some(turn) = turn.upgrade() {
            turn.set_property_from_str("video-direction", direction(orientation));
        }
        gst::PadProbeReturn::Remove
    });
}

/// What `videoflip` calls it.
fn direction(orientation: u16) -> &'static str {
    match orientation {
        2 => "horiz",
        3 => "180",
        4 => "vert",
        5 => "ul-lr",
        6 => "90r",
        7 => "ur-ll",
        8 => "90l",
        _ => "identity",
    }
}

/// Looks through the parts of a JPEG up to its picture.
fn read(file: &[u8]) -> Found {
    match file.get(..2) {
        None => return Found::NotYet,
        Some(start) if start != [0xff, 0xd8] => return Found::Nothing,
        Some(_) => {}
    }
    let mut at = 2;
    loop {
        let Some(&[mark, kind, high, low]) = file.get(at..at + 4) else {
            return Found::NotYet;
        };
        if mark != 0xff {
            return Found::Orientation(1);
        }
        // Any number of these may stand before a part.
        if kind == 0xff {
            at += 1;
            continue;
        }
        // The picture begins, or the file ends.
        if matches!(kind, 0xda | 0xd9) {
            return Found::Orientation(1);
        }
        let length = usize::from(u16::from_be_bytes([high, low]));
        let Some(part) = file.get(at + 4..at + 2 + length.max(2)) else {
            return Found::NotYet;
        };
        if kind == 0xe1
            && let Some(exif) = part.strip_prefix(b"Exif\0\0")
        {
            return Found::Orientation(in_exif(exif).unwrap_or(1));
        }
        at += 2 + length.max(2);
    }
}

fn in_exif(exif: &[u8]) -> Option<u16> {
    let little = match exif.get(..4)? {
        b"II*\0" => true,
        b"MM\0*" => false,
        _ => return None,
    };
    let short = |at: usize| {
        let bytes = [*exif.get(at)?, *exif.get(at + 1)?];
        Some(if little {
            u16::from_le_bytes(bytes)
        } else {
            u16::from_be_bytes(bytes)
        })
    };
    let (first, second) = (usize::from(short(4)?), usize::from(short(6)?));
    let list = if little {
        first | second << 16
    } else {
        first << 16 | second
    };
    let entries = usize::from(short(list)?);
    let entry = (0..entries)
        .map(|entry| list + 2 + entry * 12)
        .find(|&entry| short(entry) == Some(0x0112))?;
    short(entry + 8).filter(|number| (1..=8).contains(number))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::playback::Playback;
    use crate::{LoadRequest, Reporter, Source, VideoOutput, Volume};
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::time::{Duration, Instant};

    const WIDTH: i32 = 96;
    const HEIGHT: i32 = 64;

    /// The part of a JPEG that says how to turn it, as a phone writes it.
    fn exif(orientation: u16, little: bool) -> Vec<u8> {
        let short = |number: u16| {
            if little {
                number.to_le_bytes()
            } else {
                number.to_be_bytes()
            }
        };
        let long = |number: u32| {
            if little {
                number.to_le_bytes()
            } else {
                number.to_be_bytes()
            }
        };
        let mut tiff = if little {
            b"II*\0".to_vec()
        } else {
            b"MM\0*".to_vec()
        };
        tiff.extend(long(8));
        tiff.extend(short(2));
        // Something else first: the width of the picture.
        for (tag, number) in [(0x0100, 96), (0x0112, orientation)] {
            tiff.extend(short(tag));
            tiff.extend(short(3));
            tiff.extend(long(1));
            tiff.extend(short(number));
            tiff.extend([0, 0]);
        }
        tiff.extend(long(0));
        let mut part = vec![0xff, 0xe1];
        part.extend((tiff.len() as u16 + 8).to_be_bytes());
        part.extend(b"Exif\0\0");
        part.extend(tiff);
        part
    }

    /// A photograph with red at the top left, green at the top right, blue at the bottom left
    /// and white at the bottom right, as its file has them.
    fn photo(orientation: Option<(u16, bool)>) -> Vec<u8> {
        let pipeline = gst::parse::launch(&format!(
            "appsrc name=in format=time num-buffers=1 ! video/x-raw,format=RGB,width={WIDTH},height={HEIGHT},framerate=1/1 \
             ! videoconvert ! jpegenc quality=95 ! fakesink name=out signal-handoffs=true sync=false"
        ))
        .unwrap()
        .downcast::<gst::Pipeline>()
        .unwrap();
        let mut pixels = Vec::new();
        for y in 0..HEIGHT {
            for x in 0..WIDTH {
                pixels.extend(match (x < WIDTH / 2, y < HEIGHT / 2) {
                    (true, true) => [255u8, 0, 0],
                    (false, true) => [0, 255, 0],
                    (true, false) => [0, 0, 255],
                    (false, false) => [255, 255, 255],
                });
            }
        }
        let (sender, receiver) = std::sync::mpsc::channel();
        let out = pipeline.by_name("out").unwrap();
        out.connect("handoff", false, move |values| {
            let buffer = values[1].get::<gst::Buffer>().unwrap();
            let _ = sender.send(buffer.map_readable().unwrap().to_vec());
            None
        });
        pipeline.set_state(gst::State::Playing).unwrap();
        let source = pipeline.by_name("in").unwrap();
        let buffer = gst::Buffer::from_slice(pixels);
        let _ = source.emit_by_name::<gst::FlowReturn>("push-buffer", &[&buffer]);
        let plain = receiver.recv_timeout(Duration::from_secs(10)).unwrap();
        pipeline.set_state(gst::State::Null).unwrap();
        let mut file = plain[..2].to_vec();
        if let Some((orientation, little)) = orientation {
            file.extend(exif(orientation, little));
        }
        file.extend(&plain[2..]);
        file
    }

    type Shown = Arc<Mutex<Option<(i32, i32, Vec<u8>)>>>;

    /// A display that keeps the last picture.
    struct Glass(Shown);

    impl VideoOutput for Glass {
        fn sink(&self) -> anyhow::Result<gst::Element> {
            let bin = gst::parse::bin_from_description(
                "videoconvert ! video/x-raw,format=RGB ! fakesink name=out signal-handoffs=true",
                true,
            )?;
            for signal in ["handoff", "preroll-handoff"] {
                let shown = self.0.clone();
                bin.by_name("out")
                    .unwrap()
                    .connect(signal, false, move |values| {
                        let buffer = values[1].get::<gst::Buffer>().unwrap();
                        let pad = values[2].get::<gst::Pad>().unwrap();
                        let caps = pad.current_caps().unwrap();
                        let size = |key| caps.structure(0).unwrap().get::<i32>(key).unwrap();
                        let pixels = buffer.map_readable().unwrap().to_vec();
                        *shown.lock().unwrap() = Some((size("width"), size("height"), pixels));
                        None
                    });
            }
            Ok(bin.upcast())
        }
    }

    /// Plays a file from a web server and says what is in the four corners of the display.
    fn corners(file: Vec<u8>) -> String {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let uri = format!("http://{}/photo.jpg", server.local_addr().unwrap());
        std::thread::spawn(move || {
            for stream in server.incoming() {
                let mut stream = stream.unwrap();
                let _ = stream.read(&mut [0; 4096]);
                let head = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: image/jpeg\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    file.len()
                );
                let _ = stream
                    .write_all(head.as_bytes())
                    .and_then(|()| stream.write_all(&file));
            }
        });
        let shown = Shown::default();
        let (sender, _events) = tokio::sync::mpsc::unbounded_channel();
        let request = LoadRequest {
            source: Source::Url(uri.clone()),
            start_at: 0,
            paused: false,
            still: true,
        };
        let volume = Volume {
            level: 0,
            muted: true,
        };
        let glass = Glass(shown.clone());
        let playback =
            Playback::start(&uri, &request, volume, &glass, Reporter { run: 1, sender }).unwrap();
        let started = Instant::now();
        while shown.lock().unwrap().is_none() && started.elapsed() < Duration::from_secs(10) {
            std::thread::sleep(Duration::from_millis(20));
        }
        drop(playback);
        let (width, height, pixels) = shown.lock().unwrap().take().expect("no picture came");
        let stride = (width * 3 + 3) / 4 * 4;
        let at = |x: i32, y: i32| {
            let start = (y * stride + x * 3) as usize;
            match [0, 1, 2].map(|part| pixels[start + part] > 128) {
                [true, true, true] => 'W',
                [true, false, false] => 'R',
                [false, true, false] => 'G',
                [false, false, true] => 'B',
                _ => '?',
            }
        };
        let (right, below) = (width * 3 / 4, height * 3 / 4);
        let (left, above) = (width / 4, height / 4);
        [
            at(left, above),
            at(right, above),
            at(left, below),
            at(right, below),
        ]
        .iter()
        .collect()
    }

    #[test]
    fn a_photo_is_upright_however_the_phone_was_held() {
        crate::init().unwrap();
        // Top left, top right, bottom left, bottom right, as EXIF has the eight.
        let wanted = [
            "RGBW", "GRWB", "WBGR", "BWRG", "RBGW", "BRWG", "WGBR", "GWRB",
        ];
        for (number, wanted) in (1..).zip(wanted) {
            assert_eq!(
                corners(photo(Some((number, true)))),
                wanted,
                "orientation {number}"
            );
        }
        assert_eq!(
            corners(photo(Some((6, false)))),
            "BRWG",
            "written the other way round"
        );
        assert_eq!(corners(photo(None)), "RGBW", "a file that says nothing");
    }

    #[test]
    fn a_file_is_read_as_it_comes_and_never_beyond_its_end() {
        let start = [&[0xff, 0xd8][..], &[0xff, 0xe0, 0, 4, 1, 2]].concat();
        let file = [&start[..], &exif(6, true)].concat();
        for end in 0..file.len() {
            assert_eq!(read(&file[..end]), Found::NotYet, "after {end} bytes");
        }
        assert_eq!(read(&file), Found::Orientation(6));
        assert_eq!(read(b"\x89PNG"), Found::Nothing);
        // The picture comes, and nothing was said before it.
        let plain = [&start[..], &[0xff, 0xda, 0, 8]].concat();
        assert_eq!(read(&plain), Found::Orientation(1));
        assert_eq!(
            read(&[&start[..], &exif(9, true)].concat()),
            Found::Orientation(1)
        );
        // Lengths that lie.
        for lie in [
            &b"Exif\0\0II*\0\xff\xff\xff\xff"[..],
            b"Exif\0\0MM\0*\0\0\0\x08\xff\xff",
        ] {
            let mut part = vec![0xff, 0xe1];
            part.extend((lie.len() as u16 + 2).to_be_bytes());
            part.extend(lie);
            assert_eq!(read(&[&start[..], &part].concat()), Found::Orientation(1));
        }
        assert_eq!(
            read(&[0xff, 0xd8, 0xff, 0xe1, 0, 0, 0, 0, 0, 0]),
            Found::Orientation(1)
        );
    }
}
