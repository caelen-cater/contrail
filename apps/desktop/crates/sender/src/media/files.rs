//! Files that the display reads over a data channel (PROTOCOL.md, section 13).

use std::collections::{HashMap, HashSet, VecDeque};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError, Weak};
use std::time::Duration;

use anyhow::Context;
use contrail_core::cbor::Map;
use gst::glib;
use gst::prelude::*;
use gst_webrtc::{WebRTCDataChannel, WebRTCDataChannelState};

use super::{MediaEvent, Reporter};

const LABEL: &str = "contrail.file.1";
/// One message, header included.
const MESSAGE: usize = 16_384;
const HEADER: usize = 5;
/// The most that may wait in the channel.
const BUFFER: u64 = 1024 * 1024;
const LONGEST_READ: u64 = 4 * 1024 * 1024;
const MOST_READS: usize = 4;

/// What the display may read. It outlives a connection that has to be made again.
#[derive(Default)]
pub struct Files(Mutex<HashMap<u64, PathBuf>>);

impl Files {
    pub fn offer(&self, id: u64, path: &Path) {
        self.lock().insert(id, path.to_owned());
    }

    fn open(&self, id: u64) -> Option<PathBuf> {
        self.lock().get(&id).cloned()
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<u64, PathBuf>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

struct Wanted {
    id: u32,
    file: File,
    at: u64,
    end: u64,
}

#[derive(Default)]
struct Queue {
    reads: VecDeque<Wanted>,
    /// The one that a message is being made for.
    now: Option<u32>,
    cancelled: HashSet<u32>,
    closed: bool,
    /// Whether this display looks now and then whether we are still there. It does that by
    /// asking for what comes after the end of the file.
    looks_after_us: bool,
}

#[derive(Default)]
struct Shared {
    queue: Mutex<Queue>,
    changed: Condvar,
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, Queue> {
        self.queue.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn wait<'a>(&self, queue: MutexGuard<'a, Queue>) -> MutexGuard<'a, Queue> {
        let limit = Duration::from_millis(100);
        match self.changed.wait_timeout(queue, limit) {
            Ok((queue, _)) => queue,
            Err(poisoned) => poisoned.into_inner().0,
        }
    }
}

/// What the display has asked for on one channel.
pub(super) struct Reads {
    shared: Arc<Shared>,
    channel: glib::WeakRef<WebRTCDataChannel>,
}

impl Reads {
    /// Whether the display would be saying something if it were there. It is silent for as long
    /// as a photo or a film that is paused is on, unless it is one of those that look after us.
    pub(super) fn is_due(&self) -> bool {
        let queue = self.shared.lock();
        let waits = |channel: WebRTCDataChannel| channel.property::<u64>("buffered-amount") > 0;
        queue.looks_after_us || !queue.reads.is_empty() || self.channel.upgrade().is_some_and(waits)
    }
}

pub(super) fn channel(
    webrtc: &gst::Element,
    files: Arc<Files>,
    report: &Reporter,
) -> anyhow::Result<(WebRTCDataChannel, Reads)> {
    let options = gst::Structure::builder("options")
        .field("ordered", true)
        .build();
    let channel = webrtc
        .emit_by_name::<Option<WebRTCDataChannel>>("create-data-channel", &[&LABEL, &options])
        .context("webrtcbin makes no data channel")?;
    channel.set_property("buffered-amount-low-threshold", BUFFER / 2);

    let shared = Arc::new(Shared::default());
    let asked = shared.clone();
    let answer = channel.downgrade();
    channel.connect("on-message-data", false, move |values| {
        let bytes = values.get(1)?.get::<Option<glib::Bytes>>().ok()??;
        hear(&bytes, &files, &asked, &answer.upgrade()?);
        None
    });
    let low = shared.clone();
    channel.connect("on-buffered-amount-low", false, move |_| {
        low.changed.notify_all();
        None
    });
    let end = shared.clone();
    channel.connect("on-close", false, move |_| {
        end.lock().closed = true;
        end.changed.notify_all();
        None
    });
    let reads = Reads {
        shared: shared.clone(),
        channel: channel.downgrade(),
    };
    let (out, report, shared) = (channel.downgrade(), report.clone(), Arc::downgrade(&shared));
    std::thread::Builder::new()
        .name("file-reads".into())
        .spawn(move || work(&shared, &out, &report))?;
    Ok((channel, reads))
}

/// `read` or `cancel`, from the display.
fn hear(bytes: &[u8], files: &Files, shared: &Shared, channel: &WebRTCDataChannel) {
    let Ok(request) = Map::decode(bytes) else {
        return;
    };
    let number = |key: &str| request.uint(key).ok();
    let Some(id) = number("id").and_then(|id| u32::try_from(id).ok()) else {
        return;
    };
    match request.text("op") {
        Ok("cancel") => {
            let mut queue = shared.lock();
            if queue.now == Some(id) || queue.reads.iter().any(|read| read.id == id) {
                queue.cancelled.insert(id);
            }
        }
        Ok("read") => {
            let (Some(at), Some(length)) = (number("off"), number("len")) else {
                return;
            };
            let file = number("file").and_then(|file| files.open(file));
            let opened = file.and_then(|path| File::open(path).ok());
            let Some(file) = opened.filter(|_| length <= LONGEST_READ) else {
                return send(channel, id, 2, b"no such file");
            };
            let is_past_the_end = file.metadata().is_ok_and(|about| at >= about.len());
            let mut queue = shared.lock();
            queue.looks_after_us |= is_past_the_end;
            if queue.reads.len() >= MOST_READS {
                drop(queue);
                return send(channel, id, 2, b"too many reads");
            }
            queue.reads.push_back(Wanted {
                id,
                file,
                at,
                end: at.saturating_add(length),
            });
            drop(queue);
            shared.changed.notify_all();
        }
        _ => {}
    }
}

/// Gives each read a message in turn, so that a long one does not hold up a short one.
fn work(shared: &Weak<Shared>, channel: &glib::WeakRef<WebRTCDataChannel>, report: &Reporter) {
    let mut data = vec![0; MESSAGE - HEADER];
    loop {
        // Everything is let go of between two messages, so that a connection can end.
        let (Some(shared), Some(channel)) = (shared.upgrade(), channel.upgrade()) else {
            return;
        };
        let mut queue = shared.lock();
        if queue.closed {
            return;
        }
        let full = channel.property::<u64>("buffered-amount") > BUFFER - MESSAGE as u64;
        if queue.reads.is_empty() || full {
            drop(shared.wait(queue));
            continue;
        }
        queue.now = None;
        let Some(mut read) = queue.reads.pop_front() else {
            continue;
        };
        if queue.cancelled.remove(&read.id) {
            continue;
        }
        queue.now = Some(read.id);
        drop(queue);
        if channel.ready_state() != WebRTCDataChannelState::Open {
            return;
        }
        let length = data.len().min((read.end - read.at) as usize);
        let got = read
            .file
            .seek(SeekFrom::Start(read.at))
            .and_then(|_| read.file.read(&mut data[..length]));
        match got {
            // The end of the read, or of the file.
            Ok(0) => send(&channel, read.id, 1, &[]),
            Ok(length) => {
                send(&channel, read.id, 0, &data[..length]);
                read.at += length as u64;
                shared.lock().reads.push_back(read);
            }
            Err(error) => {
                tracing::warn!(%error, "the file cannot be read any more");
                send(&channel, read.id, 2, b"the file cannot be read any more");
                report.say(MediaEvent::FileGone);
            }
        }
    }
}

fn send(channel: &WebRTCDataChannel, id: u32, kind: u8, data: &[u8]) {
    let mut message = Vec::with_capacity(HEADER + data.len());
    message.extend_from_slice(&id.to_be_bytes());
    message.push(kind);
    message.extend_from_slice(data);
    channel.emit_by_name::<()>("send-data", &[&Some(glib::Bytes::from_owned(message))]);
}
