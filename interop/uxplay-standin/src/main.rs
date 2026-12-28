//! Pretends to be UxPlay, for the tests of the receiver: it takes the options that the
//! receiver gives, as UxPlay's own help describes them, and puts pictures where UxPlay
//! would. It was written from watching the real program from outside, and speaks no
//! AirPlay at all.
//!
//! In place of a phone, whoever connects to its port (`-p`) casts: one picture at once, as
//! from a phone whose screen stands still, and another whenever a byte comes. The byte is
//! how bright the picture is. A cast ends when its connection does, and `!` in place of a
//! picture makes the whole program fall over.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, TcpListener};

use anyhow::{Context, bail};
use gst::prelude::*;

const WIDTH: usize = 320;
const HEIGHT: usize = 180;

fn main() -> anyhow::Result<()> {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    if arguments.iter().any(|argument| argument == "-v") {
        let version = std::env::var("UXPLAY_STANDIN_VERSION").unwrap_or("1.68".into());
        println!("UxPlay version {version}; for help, use option \"-h\"");
        return Ok(());
    }
    let (mut show, mut port) = (None, 0);
    let mut words = arguments.iter();
    while let Some(option) = words.next() {
        let mut value = || {
            words
                .next()
                .with_context(|| format!("{option} needs a value"))
        };
        match option.as_str() {
            "-vs" => show = Some(value()?),
            "-p" => port = value()?.parse()?,
            "-n" | "-s" | "-vsync" | "-pin" | "-key" | "-reg" => {
                value()?;
            }
            "-nh" => {}
            other => bail!("unknown option {other}, exiting"),
        }
    }
    let show = show.context("there is nowhere to put the pictures")?;
    // What it was told, for the test to read.
    if let Some(file) = std::env::var_os("UXPLAY_STANDIN_LOG") {
        let mut file = std::fs::File::options()
            .create(true)
            .append(true)
            .open(file)?;
        writeln!(file, "{}", arguments.join(" "))?;
    }

    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port))
        .context("*** ERROR: failed to initialize server socket(s)")?;
    gst::init()?;
    // The real one says nothing about the pictures before there are any, and neither does
    // this. It turns them into another format in the same way, too.
    let pipeline = gst::parse::launch(&format!(
        "appsrc name=phone is-live=true do-timestamp=true format=time ! videoconvert \
         ! {show} name=display sync=false async=false"
    ))?;
    pipeline.set_state(gst::State::Playing)?;
    let phone = pipeline
        .downcast_ref::<gst::Bin>()
        .and_then(|bin| bin.by_name("phone"))
        .context("no phone")?;
    let caps = gst::Caps::builder("video/x-raw")
        .field("format", "GRAY8")
        .field("width", WIDTH as i32)
        .field("height", HEIGHT as i32)
        .field("framerate", gst::Fraction::new(0, 1))
        .build();
    println!("UxPlay 1.68: a stand-in. Initialized server socket(s)");

    for connection in listener.incoming() {
        let connection = connection?;
        phone.set_property("caps", &caps);
        println!("connection request from somebody's phone");
        let mut bytes = BufReader::new(connection);
        send(&phone, 128);
        loop {
            // A connection that breaks is one that has ended.
            match bytes.fill_buf().map(|bytes| bytes.first().copied()) {
                Ok(Some(b'!')) => bail!("the pretend phone brought it down"),
                Ok(Some(brightness)) => {
                    send(&phone, brightness);
                    let _ = bytes.read(&mut [0]);
                }
                Ok(None) | Err(_) => break,
            }
        }
        println!("raop_rtp_mirror->running is no longer true");
    }
    Ok(())
}

fn send(phone: &gst::Element, brightness: u8) {
    let picture = gst::Buffer::from_mut_slice(vec![brightness; WIDTH * HEIGHT]);
    let _ = phone.emit_by_name::<gst::FlowReturn>("push-buffer", &[&picture]);
}
