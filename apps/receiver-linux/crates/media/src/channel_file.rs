//! Files on the sender, read over a data channel (PROTOCOL.md, section 13) and
//! offered to the player as an HTTP address with range requests on loopback.
//!
//! The address is good for the whole cast. A sender makes a new connection when the old
//! one breaks or when its password for the TURN server runs out, and the player must not
//! notice: what was asked for on the old channel is asked for again on the new one.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::sync::mpsc::{Receiver, RecvTimeoutError, SyncSender, sync_channel};
use std::sync::{Arc, Condvar, Mutex, Weak};
use std::time::{Duration, Instant};

use contrail_core::cbor::Map;
use contrail_core::rng::Rng;

const READ_LENGTH: u64 = 1024 * 1024;
const MAX_OPEN_READS: usize = 4;
const HEADER: usize = 5;
const PATIENCE: Duration = Duration::from_secs(20);
/// How long it may be quiet before the sender is asked whether it is still there.
const QUIET: Duration = Duration::from_secs(2);
/// How long an answer may take before the sender counts as gone.
const SILENCE: Duration = Duration::from_secs(4);

/// Sends one binary message to the peer.
pub(super) type Send = Box<dyn Fn(&[u8]) + std::marker::Send + Sync>;

pub(super) struct ChannelFiles {
    shared: Arc<Shared>,
    port: u16,
    secret: String,
}

/// The channel of one connection. The newest one counts, and older ones are not heard any
/// more.
#[derive(Clone)]
pub(super) struct Channel {
    shared: Weak<Shared>,
    number: u64,
}

struct Shared {
    state: Mutex<State>,
    changed: Condvar,
}

#[derive(Default)]
struct State {
    /// The number of the channel that counts.
    channel: u64,
    /// Nothing while that is not open yet, or not any more.
    send: Option<Arc<Send>>,
    /// Whether it was open and is closed.
    shut: bool,
    /// Whether the cast is over.
    closed: bool,
    next_read: u32,
    reads: HashMap<u32, SyncSender<Chunk>>,
    files: HashMap<u64, File>,
    /// The file that was offered last, and its size.
    last: Option<(u64, u64)>,
    /// Since when nothing has come, or since when an answer is owed.
    quiet_since: Option<Instant>,
    /// Whether something has come since the last look.
    heard: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Sign {
    Here,
    Gone,
    /// Nothing has come, and nothing had to.
    None,
}

#[derive(Clone)]
struct File {
    size: u64,
    mime: String,
}

enum Chunk {
    Data(Vec<u8>),
    End,
    Failed(String),
}

impl ChannelFiles {
    pub(super) fn start() -> anyhow::Result<Self> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        let port = listener.local_addr()?.port();
        let shared = Arc::new(Shared {
            state: Mutex::default(),
            changed: Condvar::new(),
        });
        let secret: String = Rng::system()
            .bytes::<16>()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();

        let weak = Arc::downgrade(&shared);
        let expected = secret.clone();
        std::thread::Builder::new()
            .name("channel-files".into())
            .spawn(move || accept(&listener, &weak, &expected))?;
        Ok(Self {
            shared,
            port,
            secret,
        })
    }

    /// The channel of the next connection, which files come over from now on.
    pub(super) fn channel(&self) -> Channel {
        let mut state = self.shared.lock();
        state.channel += 1;
        state.forget_channel();
        state.shut = false;
        let number = state.channel;
        drop(state);
        self.shared.changed.notify_all();
        Channel {
            shared: Arc::downgrade(&self.shared),
            number,
        }
    }

    /// Makes a file available and returns its address.
    pub(super) fn serve(&self, id: u64, name: &str, size: u64, mime: Option<&str>) -> String {
        let file = File {
            size,
            mime: mime.unwrap_or("application/octet-stream").to_owned(),
        };
        let mut state = self.shared.lock();
        state.files.insert(id, file);
        state.last = Some((id, size));
        drop(state);
        // The player looks at the extension when the type does not help.
        let extension: String = name
            .rsplit_once('.')
            .map_or("", |(_, e)| e)
            .chars()
            .filter(char::is_ascii_alphanumeric)
            .take(8)
            .collect();
        format!(
            "http://127.0.0.1:{}/{}/{id}.{}",
            self.port,
            self.secret,
            if extension.is_empty() {
                "bin"
            } else {
                &extension
            }
        )
    }
}

impl Channel {
    /// Does something to the files, if this is still the channel that they come over, and
    /// tells whoever waits.
    fn change<T>(&self, change: impl FnOnce(&mut State) -> T) -> Option<T> {
        let shared = self.shared.upgrade()?;
        let mut state = shared.lock();
        if state.channel != self.number {
            return None;
        }
        let changed = change(&mut state);
        drop(state);
        shared.changed.notify_all();
        Some(changed)
    }

    pub(super) fn opened(&self, send: Send) {
        self.change(|state| {
            state.send = Some(Arc::new(send));
            state.quiet_since = Some(Instant::now());
        });
    }

    pub(super) fn closed(&self) {
        self.change(|state| {
            state.forget_channel();
            state.shut = true;
        });
    }

    /// Tells `connected` when the sender does not answer any more, and when it does again.
    pub(super) fn watch(&self, connected: impl Fn(bool) + std::marker::Send + 'static) {
        let channel = self.clone();
        let watch = move || {
            let mut here = true;
            while let Some(shared) = channel.shared.upgrade() {
                let state = shared.lock();
                if state.closed || state.channel != channel.number {
                    return;
                }
                drop(state);
                let sign = shared.look(Instant::now());
                drop(shared);
                if sign != Sign::None && here != (sign == Sign::Here) {
                    here = !here;
                    connected(here);
                }
                std::thread::sleep(Duration::from_millis(500));
            }
        };
        let _ = std::thread::Builder::new()
            .name("channel-watch".into())
            .spawn(watch);
    }

    /// A message from the sender: read id, kind, data.
    pub(super) fn message(&self, bytes: &[u8]) {
        let Some((header, data)) = bytes.split_at_checked(HEADER) else {
            return;
        };
        let id = u32::from_be_bytes([header[0], header[1], header[2], header[3]]);
        let chunk = match header[4] {
            0 => Chunk::Data(data.to_vec()),
            1 => Chunk::End,
            2 => Chunk::Failed(String::from_utf8_lossy(data).into_owned()),
            _ => return,
        };
        let reader = self.change(|state| {
            state.quiet_since = Some(Instant::now());
            state.heard = true;
            if matches!(chunk, Chunk::Data(_)) {
                state.reads.get(&id).cloned()
            } else {
                state.reads.remove(&id)
            }
        });
        if let Some(reader) = reader.flatten() {
            // The queue holds a whole read, so this never waits for a slow player.
            let _ = reader.try_send(chunk);
        }
    }
}

impl Drop for ChannelFiles {
    fn drop(&mut self) {
        let mut state = self.shared.lock();
        state.closed = true;
        state.forget_channel();
        drop(state);
        self.shared.changed.notify_all();
        // Wakes the accept loop, which then finds that the files are gone.
        let _ = TcpStream::connect((Ipv4Addr::LOCALHOST, self.port));
    }
}

impl Shared {
    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Asks for part of a file. Waits for the channel to open and for a free slot.
    fn read(&self, file: u64, offset: u64, length: u64) -> Option<(u32, Receiver<Chunk>)> {
        let (mut state, _) = self
            .changed
            .wait_timeout_while(self.lock(), PATIENCE, |s| {
                !s.closed && (s.send.is_none() || s.reads.len() >= MAX_OPEN_READS)
            })
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if state.closed || state.reads.len() >= MAX_OPEN_READS {
            return None;
        }
        let send = state.send.clone()?;
        // Small messages are allowed, but nobody sends a read in pieces of under 1 KB.
        let (sender, receiver) = sync_channel((length / 1024) as usize + 8);
        let id = state.ask(sender, Instant::now());
        drop(state);
        send(&request("read", id, Some((file, offset, length))));
        Some((id, receiver))
    }

    /// Whether the sender is there. A channel on which nobody has asked for anything is quiet: a
    /// photo has long been fetched, and a film that is paused needs no more. So a quiet sender
    /// is asked for the byte after the end of the file, which it can answer without reading.
    fn look(&self, now: Instant) -> Sign {
        let mut state = self.lock();
        if state.shut {
            return Sign::Gone;
        }
        if std::mem::take(&mut state.heard) {
            return Sign::Here;
        }
        let quiet = state
            .quiet_since
            .map_or(Duration::ZERO, |since| now.saturating_duration_since(since));
        if !state.reads.is_empty() {
            return if quiet > SILENCE {
                Sign::Gone
            } else {
                Sign::None
            };
        }
        if quiet > QUIET
            && let Some(send) = state.send.clone()
        {
            let (file, size) = state.last.unwrap_or_default();
            let id = state.ask(sync_channel(1).0, now);
            drop(state);
            send(&request("read", id, Some((file, size, 1))));
        }
        Sign::None
    }

    fn cancel(&self, id: u32) {
        let mut state = self.lock();
        let was_open = state.reads.remove(&id).is_some();
        let send = state.send.clone();
        drop(state);
        self.changed.notify_all();
        if was_open && let Some(send) = send {
            send(&request("cancel", id, None));
        }
    }
}

impl State {
    /// Whoever waits for an answer on it finds that there will be none.
    fn forget_channel(&mut self) {
        self.send = None;
        self.reads.clear();
        self.quiet_since = None;
        self.heard = false;
    }

    /// A new read, whose answer goes to `reader`.
    fn ask(&mut self, reader: SyncSender<Chunk>, now: Instant) -> u32 {
        if self.reads.is_empty() {
            self.quiet_since = Some(now);
        }
        let id = self.next_read;
        self.next_read = self.next_read.wrapping_add(1);
        self.reads.insert(id, reader);
        id
    }
}

fn request(op: &str, id: u32, part: Option<(u64, u64, u64)>) -> Vec<u8> {
    let request = Map::new().with("op", op).with("id", u64::from(id));
    match part {
        Some((file, offset, length)) => request
            .with("file", file)
            .with("off", offset)
            .with("len", length)
            .encode(),
        None => request.encode(),
    }
}

fn accept(listener: &TcpListener, shared: &Weak<Shared>, secret: &str) {
    for stream in listener.incoming() {
        let Some(shared) = shared.upgrade() else {
            return;
        };
        if shared.lock().closed {
            return;
        }
        let Ok(stream) = stream else { continue };
        let secret = secret.to_owned();
        let _ = std::thread::Builder::new()
            .name("channel-file".into())
            .spawn(move || {
                if let Err(error) = serve(stream, &shared, &secret) {
                    tracing::debug!(%error, "the player closed a file early");
                }
            });
    }
}

struct Request {
    head_only: bool,
    file: Option<u64>,
    range: Option<(u64, Option<u64>)>,
}

fn serve(mut stream: TcpStream, shared: &Shared, secret: &str) -> std::io::Result<()> {
    stream.set_nodelay(true)?;
    let mut reader = BufReader::new(stream.try_clone()?);
    while let Some(request) = read_request(&mut reader, secret)? {
        let file = request
            .file
            .and_then(|id| Some((id, shared.lock().files.get(&id)?.clone())));
        let Some((id, file)) = file else {
            stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n")?;
            continue;
        };
        let (start, end) = match request.range {
            Some((start, end)) => (
                start,
                end.unwrap_or(u64::MAX).min(file.size.saturating_sub(1)) + 1,
            ),
            None => (0, file.size),
        };
        if request.range.is_some() && start >= file.size {
            write!(
                stream,
                "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{}\r\nContent-Length: 0\r\n\r\n",
                file.size
            )?;
            continue;
        }
        let status = if request.range.is_some() {
            format!(
                "206 Partial Content\r\nContent-Range: bytes {start}-{}/{}",
                end - 1,
                file.size
            )
        } else {
            "200 OK".to_owned()
        };
        write!(
            stream,
            "HTTP/1.1 {status}\r\nContent-Type: {}\r\nContent-Length: {}\r\nAccept-Ranges: bytes\r\n\r\n",
            file.mime,
            end - start
        )?;
        if !request.head_only {
            copy(&mut stream, shared, id, start, end)?;
        }
    }
    Ok(())
}

fn read_request(reader: &mut impl BufRead, secret: &str) -> std::io::Result<Option<Request>> {
    let mut line = String::new();
    if reader.read_line(&mut line)? == 0 {
        return Ok(None);
    }
    let mut words = line.split(' ');
    let head_only = words.next() == Some("HEAD");
    let file = words.next().and_then(|path| {
        let (given, name) = path.strip_prefix('/')?.split_once('/')?;
        (given == secret)
            .then(|| name.split('.').next()?.parse().ok())
            .flatten()
    });
    let mut range = None;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line)? == 0 {
            return Ok(None);
        }
        let line = line.trim_end();
        if line.is_empty() {
            return Ok(Some(Request {
                head_only,
                file,
                range,
            }));
        }
        if let Some((name, value)) = line.split_once(':')
            && name.eq_ignore_ascii_case("range")
        {
            range = parse_range(value.trim());
        }
    }
}

fn parse_range(value: &str) -> Option<(u64, Option<u64>)> {
    let (start, end) = value.strip_prefix("bytes=")?.split_once('-')?;
    let end = if end.is_empty() {
        None
    } else {
        Some(end.parse().ok()?)
    };
    let start = start.parse().ok()?;
    end.is_none_or(|end| end >= start).then_some((start, end))
}

/// Part of a file that has been asked for: where the rest of it begins, and how long that is.
struct Part {
    id: u32,
    chunks: Receiver<Chunk>,
    offset: u64,
    left: u64,
}

/// Streams a range, always with the next part already asked for.
fn copy(
    stream: &mut TcpStream,
    shared: &Shared,
    file: u64,
    start: u64,
    end: u64,
) -> std::io::Result<()> {
    let ask = |offset: u64, left: u64| {
        let read = shared.read(file, offset, left);
        let (id, chunks) =
            read.ok_or_else(|| std::io::Error::other("the sender stopped answering"))?;
        Ok::<_, std::io::Error>(Part {
            id,
            chunks,
            offset,
            left,
        })
    };
    let mut offset = start;
    let mut ask_next = || {
        let length = (end - offset).min(READ_LENGTH);
        offset += length;
        (length > 0)
            .then(|| ask(offset - length, length))
            .transpose()
    };
    let mut current = ask_next()?;
    while let Some(mut part) = current {
        let next = ask_next();
        let result = loop {
            match drain(stream, &mut part) {
                Ok(true) => break Ok(()),
                // There may be another connection already, or in a moment.
                Ok(false) => match ask(part.offset, part.left) {
                    Ok(rest) => part = rest,
                    Err(error) => break Err(error),
                },
                Err(error) => break Err(error),
            }
        };
        if let Err(error) = result {
            shared.cancel(part.id);
            if let Ok(Some(next)) = next {
                shared.cancel(next.id);
            }
            return Err(error);
        }
        current = next?;
    }
    Ok(())
}

/// Passes on what comes. False when the channel went before all of it was there.
fn drain(stream: &mut TcpStream, part: &mut Part) -> std::io::Result<bool> {
    let failed = |why: &str| Err(std::io::Error::other(why));
    loop {
        match part.chunks.recv_timeout(PATIENCE) {
            Ok(Chunk::Data(data)) => {
                let length = data.len() as u64;
                if length > part.left {
                    return failed("more data than asked for");
                }
                stream.write_all(&data)?;
                part.offset += length;
                part.left -= length;
            }
            Ok(Chunk::End) if part.left == 0 => return Ok(true),
            Ok(Chunk::End) => return failed("the file ended early"),
            Ok(Chunk::Failed(reason)) => return failed(&reason),
            Err(RecvTimeoutError::Disconnected) => return Ok(part.left == 0),
            Err(RecvTimeoutError::Timeout) => return failed("the sender stopped answering"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    /// A sender with one file, answering reads in 16 KB messages.
    fn sender(files: &ChannelFiles, content: Vec<u8>) -> Channel {
        sender_up_to(files, content, u64::MAX)
    }

    /// One that has not got round to answering what is asked of it from `limit` on.
    fn sender_up_to(files: &ChannelFiles, content: Vec<u8>, limit: u64) -> Channel {
        let channel = files.channel();
        let to = channel.clone();
        channel.opened(Box::new(move |bytes| {
            let request = Map::decode(bytes).unwrap();
            let get = |key: &str| request.opt_uint(key).unwrap();
            let id = get("id").unwrap() as u32;
            let (Some(offset), Some(length)) = (get("off"), get("len")) else {
                return;
            };
            if offset >= limit {
                return;
            }
            let end = content.len().min((offset + length) as usize);
            let part = content[offset as usize..end].to_vec();
            let to = to.clone();
            std::thread::spawn(move || {
                let message =
                    |kind: u8, data: &[u8]| [&id.to_be_bytes()[..], &[kind], data].concat();
                for data in part.chunks(16_384 - HEADER) {
                    to.message(&message(0, data));
                }
                to.message(&message(1, &[]));
            });
        }));
        channel
    }

    fn get(url: &str, range: Option<&str>) -> (String, Vec<u8>) {
        let rest = url.strip_prefix("http://").unwrap();
        let (host, path) = rest.split_once('/').unwrap();
        let mut stream = TcpStream::connect(host).unwrap();
        let range = range.map(|r| format!("Range: {r}\r\n")).unwrap_or_default();
        write!(stream, "GET /{path} HTTP/1.1\r\nHost: x\r\n{range}\r\n").unwrap();
        stream.shutdown(std::net::Shutdown::Write).unwrap();
        let mut answer = Vec::new();
        stream.read_to_end(&mut answer).unwrap();
        let split = answer.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
        (
            String::from_utf8(answer[..split].to_vec()).unwrap(),
            answer[split + 4..].to_vec(),
        )
    }

    #[test]
    fn serves_whole_files_and_ranges() {
        let content: Vec<u8> = (0..3_500_000u32).map(|i| (i * 7 % 251) as u8).collect();
        let files = ChannelFiles::start().unwrap();
        sender(&files, content.clone());
        let url = files.serve(
            1,
            "Holiday film.MP4",
            content.len() as u64,
            Some("video/mp4"),
        );
        assert!(url.ends_with("/1.MP4"));

        let (head, body) = get(&url, None);
        assert!(head.starts_with("HTTP/1.1 200 OK") && head.contains("Content-Type: video/mp4"));
        assert_eq!(body, content);

        let (head, body) = get(&url, Some("bytes=1048570-1048585"));
        assert!(
            head.contains("Content-Range: bytes 1048570-1048585/3500000"),
            "{head}"
        );
        assert_eq!(body, content[1_048_570..=1_048_585]);

        let (head, body) = get(&url, Some("bytes=3499990-"));
        assert!(head.starts_with("HTTP/1.1 206"));
        assert_eq!(body, content[3_499_990..]);

        assert!(
            get(&url, Some("bytes=3500000-"))
                .0
                .starts_with("HTTP/1.1 416")
        );
    }

    #[test]
    fn needs_the_secret_and_a_known_file() {
        let files = ChannelFiles::start().unwrap();
        sender(&files, vec![1, 2, 3]);
        let url = files.serve(1, "a.png", 3, None);
        assert!(
            get(&url.replace(&files.secret, "guess"), None)
                .0
                .starts_with("HTTP/1.1 404")
        );
        assert!(
            get(&url.replace("/1.png", "/2.png"), None)
                .0
                .starts_with("HTTP/1.1 404")
        );
    }

    #[test]
    fn a_sender_that_answers_is_here_however_little_is_asked_of_it() {
        let files = ChannelFiles::start().unwrap();
        sender(&files, vec![1, 2, 3]);
        get(&files.serve(1, "photo.jpg", 3, None), None);
        let mut now = Instant::now();
        let mut heard = 0;
        for _ in 0..40 {
            now += Duration::from_secs(3);
            let sign = files.shared.look(now);
            assert_ne!(sign, Sign::Gone);
            heard += u32::from(sign == Sign::Here);
            // The answer comes from a thread of its own.
            while !files.shared.lock().reads.is_empty() {
                std::thread::sleep(Duration::from_millis(1));
            }
        }
        assert!(heard >= 19, "only {heard} answers in two minutes");
    }

    #[test]
    fn a_sender_that_does_not_answer_is_gone_until_it_does() {
        let files = ChannelFiles::start().unwrap();
        let start = Instant::now();
        let at = |ms: u64| start + Duration::from_millis(ms);
        // The channel is not open yet, and others look after that.
        assert_eq!(files.shared.look(at(60_000)), Sign::None);

        let asked = Arc::new(Mutex::new(Vec::new()));
        let requests = asked.clone();
        let channel = files.channel();
        channel.opened(Box::new(move |bytes| {
            requests.lock().unwrap().push(Map::decode(bytes).unwrap());
        }));
        files.serve(7, "photo.jpg", 3, None);
        assert_eq!(files.shared.look(at(1000)), Sign::None);
        assert!(asked.lock().unwrap().is_empty(), "asked too soon");
        assert_eq!(files.shared.look(at(3000)), Sign::None);
        assert_eq!(files.shared.look(at(6500)), Sign::None);
        assert_eq!(files.shared.look(at(7500)), Sign::Gone);
        let question = asked.lock().unwrap().clone();
        let number = |key: &str| question[0].uint(key).unwrap();
        assert_eq!(question.len(), 1, "one question is enough");
        assert_eq!((number("file"), number("off"), number("len")), (7, 3, 1));

        channel.message(&[0, 0, 0, 0, 1]);
        assert_eq!(files.shared.look(at(8000)), Sign::Here);
        channel.closed();
        assert_eq!(files.shared.look(at(8500)), Sign::Gone);
    }

    #[test]
    fn the_end_of_the_cast_ends_a_download() {
        let files = ChannelFiles::start().unwrap();
        files.channel().opened(Box::new(|_| {}));
        let url = files.serve(1, "a.mp4", 10, None);
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(100));
            drop(files);
        });
        assert_eq!(get(&url, None).1, Vec::<u8>::new());
    }

    #[test]
    fn a_download_goes_on_over_the_next_channel_at_the_same_address() {
        let content: Vec<u8> = (0..3_500_000u32).map(|i| (i * 7 % 251) as u8).collect();
        let files = ChannelFiles::start().unwrap();
        // The first one answers a part of the first read, and then says nothing more.
        let first = files.channel();
        let (to, start) = (first.clone(), content[..5000].to_vec());
        first.opened(Box::new(move |bytes| {
            if Map::decode(bytes).unwrap().uint("off").unwrap() == 0 {
                let message = [&[0, 0, 0, 0, 0], &start[..]].concat();
                to.message(&message);
            }
        }));
        let url = files.serve(1, "film.mp4", content.len() as u64, None);
        let (done, downloaded) = sync_channel(1);
        std::thread::spawn(move || done.send(get(&url, None).1));
        std::thread::sleep(Duration::from_millis(200));
        first.closed();
        std::thread::sleep(Duration::from_millis(200));
        sender(&files, content.clone());
        // Nobody hears the old one any more, whatever becomes of it.
        first.message(&[0, 0, 0, 2, 2]);
        first.closed();
        let body = downloaded.recv_timeout(Duration::from_secs(10)).unwrap();
        assert!(body == content, "{} of {}", body.len(), content.len());

        // Another one that takes over while the last still works, and owes the end of the film.
        let second = sender_up_to(&files, content.clone(), 2 * READ_LENGTH);
        let (done, downloaded) = sync_channel(1);
        let url = files.serve(1, "film.mp4", content.len() as u64, None);
        std::thread::spawn(move || done.send(get(&url, None).1));
        let third = sender(&files, content.clone());
        second.closed();
        let body = downloaded.recv_timeout(Duration::from_secs(10)).unwrap();
        assert!(body == content, "{} of {}", body.len(), content.len());
        assert_eq!(files.shared.look(Instant::now()), Sign::Here);
        third.closed();
        assert_eq!(files.shared.look(Instant::now()), Sign::Gone);
    }
}
