//! Pretends to be an AirPlay device, as far as a sender can tell from its messages.
//!
//! It is written from the same open sources as the sender (see interop/README.md) and from
//! what those say that devices do. It fetches what it is asked to play and reads how long
//! it is, and then only counts the seconds: nothing is decoded and nothing is shown. So it
//! proves that a sender speaks as it should, and not that a real device plays the film.
#![forbid(unsafe_code)]

use std::{
    io,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::Duration,
};

use contrail_cast_standin::film::{self, Film};
use mdns_sd::{ServiceDaemon, ServiceInfo};
use plist::{Dictionary, Value};
use tokio::{
    net::{TcpListener, TcpStream, UdpSocket},
    sync::mpsc,
    task::JoinHandle,
    time::{Instant, sleep, timeout},
};

mod pairing;
mod screen;
mod wire;

use pairing::{Identity, Stage, key};
pub use screen::Picture;
use wire::{Key, Message, Reader, Writer, read_list, write_list};

/// Whom it lets in.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Door {
    /// It is too old to ask.
    Open,
    /// Everybody on the network.
    Everybody,
    /// Everybody who has typed the code that it shows, once.
    Code(String),
    /// Everybody who knows this.
    Password(String),
}

/// What kind of device it pretends to be.
#[derive(Clone, Debug)]
pub struct Options {
    /// 0 for any free one.
    pub port: u16,
    pub door: Door,
    /// Whether it takes films by commands, as Apple TVs do since tvOS 18 and televisions
    /// always did. If not, it only knows `/play`.
    pub has_queue: bool,
    /// Whether what it announces says that a code is needed.
    pub says_so: bool,
    pub model: String,
    /// It announces its name and its address, and nothing about itself.
    pub is_terse: bool,
    /// It cannot reach the sender, as when that has a firewall.
    pub is_shut_out: bool,
}

impl Default for Options {
    fn default() -> Self {
        Self {
            port: 0,
            door: Door::Everybody,
            has_queue: true,
            says_so: true,
            model: "AppleTV14,1".to_owned(),
            is_terse: false,
            is_shut_out: false,
        }
    }
}

/// A device that is running, until it is dropped.
pub struct StandIn {
    /// Where it listens, on every interface.
    pub address: SocketAddr,
    announced: Option<(ServiceDaemon, String)>,
    device: Shared,
    listener: JoinHandle<()>,
}

type Shared = Arc<Mutex<Device>>;

struct Device {
    options: Options,
    id: String,
    identity: Identity,
    /// The connection that it shows its code for.
    showing: Option<u32>,
    decibels: f64,
    heard: Vec<(String, Dictionary)>,
    is_silent: bool,
    /// The connection that has the session, and how to say something on its other one.
    session: Option<(u32, mpsc::UnboundedSender<Dictionary>)>,
    next: u32,
    queue: Vec<Item>,
    pictures: Vec<Picture>,
    sounds: usize,
    lines: Vec<(u32, tokio::task::AbortHandle)>,
}

struct Item {
    uuid: String,
    url: String,
    rate: f64,
    position: f64,
    since: Instant,
    film: Option<Result<Film, u64>>,
    /// Somebody at the device has put an end to it.
    is_stopped: bool,
}

impl Item {
    fn length(&self) -> Option<f64> {
        match self.film {
            Some(Ok(Film::Lasts(seconds))) => Some(seconds),
            _ => None,
        }
    }

    fn position(&self) -> f64 {
        let gone = match self.film {
            Some(Ok(_)) => self.since.elapsed().as_secs_f64() * self.rate,
            _ => 0.0,
        };
        let position = self.position + gone;
        self.length().map_or(position, |end| position.min(end))
    }

    fn go(&mut self, position: f64, rate: f64) {
        (self.position, self.rate, self.since) = (position, rate, Instant::now());
    }

    fn state(&self) -> &'static str {
        let is_at_end = self.length().is_some_and(|end| self.position() >= end);
        match self.film {
            _ if self.is_stopped => "stopped",
            None => "loading",
            Some(Err(_)) => "stopped",
            Some(Ok(_)) if self.rate == 0.0 || is_at_end => "paused",
            Some(Ok(_)) => "playing",
        }
    }
}

fn lock(device: &Shared) -> MutexGuard<'_, Device> {
    device.lock().unwrap_or_else(PoisonError::into_inner)
}

fn list<const N: usize>(entries: [(&str, Value); N]) -> Dictionary {
    let entries = entries.into_iter();
    entries
        .map(|(name, value)| (name.to_owned(), value))
        .collect()
}

fn time(seconds: f64) -> Value {
    Value::Dictionary(list([
        ("value", Value::from((seconds * 90_000.0) as i64)),
        ("timescale", Value::from(90_000_i64)),
        ("flags", Value::from(1_i64)),
        ("epoch", Value::from(0_i64)),
    ]))
}

fn seconds(time: Option<&Value>) -> Option<f64> {
    let time = time?.as_dictionary()?;
    let part = |name| time.get(name)?.as_signed_integer().map(|part| part as f64);
    (part("flags")? as i64 & 1 == 1).then_some(part("value")? / part("timescale")?)
}

impl StandIn {
    /// Starts one on this machine.
    pub async fn start(options: Options) -> io::Result<Self> {
        let listener = TcpListener::bind((Ipv4Addr::UNSPECIFIED, options.port)).await?;
        let address = listener.local_addr()?;
        let [high, low] = address.port().to_be_bytes();
        let device = Arc::new(Mutex::new(Device {
            options,
            id: format!("02:11:22:33:{high:02X}:{low:02X}"),
            identity: Identity::new(),
            showing: None,
            decibels: -10.0,
            heard: Vec::new(),
            is_silent: false,
            session: None,
            next: 1,
            queue: Vec::new(),
            pictures: Vec::new(),
            sounds: 0,
            lines: Vec::new(),
        }));
        let shared = device.clone();
        let listener = tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let device = shared.clone();
                let mut state = lock(&shared);
                let number = state.next;
                state.next += 1;
                let line = tokio::spawn(async move {
                    let _ = serve(&device, number, stream).await;
                    // A film ends with its sender.
                    let mut device = lock(&device);
                    device.showing.take_if(|its| *its == number);
                    if device.session.take_if(|(its, _)| *its == number).is_some() {
                        device.queue.clear();
                    }
                });
                state.lines.push((number, line.abort_handle()));
            }
        });
        Ok(Self {
            address,
            announced: None,
            device,
            listener,
        })
    }

    /// Lets others on the network find it.
    pub fn announce(&mut self, name: &str) -> Result<(), mdns_sd::Error> {
        let mut record = lock(&self.device).record();
        if lock(&self.device).options.is_terse {
            record.clear();
        }
        let host = format!("standin-{}.local.", self.address.port());
        let service = ServiceInfo::new(
            "_airplay._tcp.local.",
            name,
            &host,
            "",
            self.address.port(),
            &record[..],
        )?
        .enable_addr_auto();
        let daemon = ServiceDaemon::new()?;
        let full = service.get_fullname().to_owned();
        daemon.register(service)?;
        self.announced = Some((daemon, full));
        Ok(())
    }

    /// The code on its screen.
    pub fn code(&self) -> Option<String> {
        let device = lock(&self.device);
        match &device.options.door {
            Door::Code(code) if device.showing.is_some() => Some(code.clone()),
            _ => None,
        }
    }

    /// Everything it was asked, by name. A command has its own name in front of what came
    /// with it, and anything else its method and path.
    pub fn heard(&self) -> Vec<(String, Dictionary)> {
        lock(&self.device).heard.clone()
    }

    /// What it plays.
    pub fn plays(&self) -> Option<String> {
        let device = lock(&self.device);
        let item = device.queue.first()?;
        (item.state() == "playing").then(|| item.url.clone())
    }

    /// What came of a live screen, decrypted and not decoded.
    pub fn pictures(&self) -> Vec<Picture> {
        lock(&self.device).pictures.clone()
    }

    /// How many packets of sound came with it.
    pub fn sounds(&self) -> usize {
        lock(&self.device).sounds
    }

    pub fn volume(&self) -> f64 {
        lock(&self.device).decibels
    }

    /// Like the button on its own remote control. It still has the session.
    pub fn stop_film(&self) {
        let mut device = lock(&self.device);
        if let Some(item) = device.queue.first_mut() {
            let position = item.position();
            item.go(position, 0.0);
            item.is_stopped = true;
        }
        device.say_state();
    }

    /// Like another sender that takes over: the first one is thrown out.
    pub fn throw_out(&self) {
        let mut device = lock(&self.device);
        device.session = None;
        device.queue.clear();
        for (_, line) in device.lines.drain(..) {
            line.abort();
        }
    }

    /// Like a device that has been unplugged, or is back.
    pub fn is_silent(&self, is_silent: bool) {
        lock(&self.device).is_silent = is_silent;
    }

    /// Like somebody who has cleared its list of paired computers.
    pub fn forget_guests(&self) {
        lock(&self.device).identity.known.clear();
    }

    /// Like after a reset: it is another device now, at the same place.
    pub fn forget_everybody(&self) {
        lock(&self.device).identity = Identity::new();
    }
}

impl Drop for StandIn {
    fn drop(&mut self) {
        self.listener.abort();
        self.throw_out();
        if let Some((daemon, name)) = self.announced.take() {
            let _ = daemon.unregister(&name);
            let _ = daemon.shutdown();
        }
    }
}

impl Device {
    /// What it announces about itself.
    fn record(&self) -> Vec<(&'static str, String)> {
        let (features, key) = (self.features(), self.identity.public());
        let (low, high) = (features & 0xffff_ffff, features >> 32);
        vec![
            ("deviceid", self.id.clone()),
            ("features", format!("0x{low:X},0x{high:X}")),
            ("flags", format!("0x{:x}", self.flags())),
            ("model", self.options.model.clone()),
            ("srcvers", "980.77.2".to_owned()),
            ("pk", key.iter().map(|byte| format!("{byte:02x}")).collect()),
            ("acl", "0".to_owned()),
        ]
    }

    fn features(&self) -> u64 {
        // As real ones have it: what a television of another maker says, with video in
        // the first way where it is known.
        match (&self.options.door, self.options.has_queue) {
            (Door::Open, _) => 0x0000_0000_5a7f_fff7,
            (_, true) => 0x3c17_7fde_4a7f_dfd5,
            (_, false) => 0x0001_0040_4a7f_dfd5,
        }
    }

    fn flags(&self) -> u32 {
        let door = match self.options.door {
            _ if !self.options.says_so => 0,
            Door::Open | Door::Everybody => 0,
            Door::Code(_) => 0x200,
            Door::Password(_) => 0x80,
        };
        let session = if self.session.is_some() { 0x20000 } else { 0 };
        0x44 | door | session
    }

    fn info(&self) -> Dictionary {
        let display = list([
            ("widthPixels", 1280_i64.into()),
            ("heightPixels", 720_i64.into()),
            ("widthPixelsMax", 3840_i64.into()),
            ("heightPixelsMax", 2160_i64.into()),
            ("maxFPS", 60_i64.into()),
        ]);
        let sound = list([("screenStream", 0x144_0800_i64.into())]);
        list([
            ("displays", Value::Array(vec![Value::Dictionary(display)])),
            ("supportedFormats", Value::Dictionary(sound)),
            ("deviceID", self.id.as_str().into()),
            ("features", Value::from(self.features() as i64)),
            ("statusFlags", Value::from(u64::from(self.flags()))),
            ("model", self.options.model.as_str().into()),
            ("name", "Living room".into()),
            ("pk", Value::Data(self.identity.public().to_vec())),
            ("sourceVersion", "980.77.2".into()),
            ("initialVolume", self.decibels.into()),
        ])
    }

    fn say(&self, what: Dictionary) {
        if let Some((_, session)) = &self.session {
            let _ = session.send(what);
        }
    }

    fn say_state(&self) {
        let Some(item) = self.queue.first() else {
            return;
        };
        let state = item.state();
        let mut params = list([("playbackState", state.into())]);
        if state == "playing" {
            params.insert("position".into(), time(item.position()));
        }
        self.say(list([
            ("type", "playbackState".into()),
            ("name", state.into()),
            ("params", Value::Dictionary(params)),
        ]));
    }

    /// As it answers `playbackInfo`.
    fn queue_info(&self) -> Dictionary {
        let Some(item) = self.queue.first() else {
            return list([("playbackState", "stopped".into())]);
        };
        let uuid = list([("uuid", item.uuid.as_str().into())]);
        let mut info = list([
            ("item", Value::Dictionary(uuid)),
            ("playbackState", item.state().into()),
            ("readyToPlay", matches!(item.film, Some(Ok(_))).into()),
            ("rate", item.rate.into()),
        ]);
        if let Some(Err(code)) = item.film {
            info.insert("error".into(), Value::Dictionary(error(code)));
        }
        if let Some(Ok(_)) = item.film {
            info.insert("position".into(), time(item.position()));
        }
        if let Some(length) = item.length() {
            info.insert("duration".into(), time(length));
        }
        info
    }

    /// As it answers `/playback-info`.
    fn playback_info(&self) -> Dictionary {
        let Some(item) = self.queue.first().filter(|item| !item.is_stopped) else {
            return Dictionary::new();
        };
        let mut info = Dictionary::new();
        if let Some(Err(code)) = item.film {
            info.insert("error".into(), Value::Dictionary(error(code)));
        }
        if let Some(length) = item.length() {
            info.insert("duration".into(), length.into());
            info.insert("position".into(), item.position().into());
            let rate = if item.state() == "playing" { 1.0 } else { 0.0 };
            info.insert("rate".into(), rate.into());
            info.insert("readyToPlay".into(), true.into());
        }
        info
    }

    fn put(device: &Shared, uuid: String, url: String, position: f64) {
        let item = Item {
            uuid: uuid.clone(),
            url: url.clone(),
            rate: 0.0,
            position,
            since: Instant::now(),
            film: None,
            is_stopped: false,
        };
        lock(device).queue.push(item);
        let device = device.clone();
        tokio::spawn(async move {
            let kind = if url
                .split('?')
                .next()
                .is_some_and(|url| url.ends_with(".m3u8"))
            {
                "application/vnd.apple.mpegurl"
            } else {
                "video/mp4"
            };
            let is_shut_out = lock(&device).options.is_shut_out;
            let film = if is_shut_out {
                Err(film::NETWORK)
            } else {
                film::fetch(&url, kind).await
            };
            let mut device = lock(&device);
            if let Some(item) = device.queue.iter_mut().find(|item| item.uuid == uuid) {
                item.film = Some(film);
                item.since = Instant::now();
            }
            device.say_state();
        });
    }

    fn command(shared: &Shared, command: &Dictionary) -> u16 {
        let text = |list: &Dictionary, name: &str| {
            let text = list.get(name).and_then(Value::as_string);
            text.map(str::to_owned)
        };
        let item = command.get("item").and_then(Value::as_dictionary);
        let uuid = item.and_then(|item| text(item, "uuid"));
        match text(command, "type").unwrap_or_default().as_str() {
            "insertPlayQueueItem" => {
                let url = item.and_then(|item| text(item, "Content-Location"));
                let start = item.and_then(|item| seconds(item.get("Start-Position")));
                let (Some(uuid), Some(url)) = (uuid, url) else {
                    return 400;
                };
                Self::put(shared, uuid, url, start.unwrap_or(0.0));
            }
            "removePlayQueueItem" => {
                lock(shared)
                    .queue
                    .retain(|item| Some(&item.uuid) != uuid.as_ref());
            }
            "setRate" => {
                let rate = command.get("rate").and_then(Value::as_real);
                let mut device = lock(shared);
                if let (Some(item), Some(rate)) = (device.queue.first_mut(), rate) {
                    let position = item.position();
                    item.go(position, rate);
                }
                device.say_state();
            }
            "seek" => {
                let mut device = lock(shared);
                let item = device.queue.first_mut();
                let item = item.filter(|item| Some(&item.uuid) == uuid.as_ref());
                let (Some(item), Some(to)) = (item, seconds(command.get("time"))) else {
                    return 400;
                };
                let rate = item.rate;
                item.go(to, rate);
            }
            "playbackInfo" => {
                let device = lock(shared);
                let number = command.get("messageID").cloned();
                device.say(list([
                    ("type", "playbackInfo".into()),
                    ("kind", "response".into()),
                    ("messageID", number.unwrap_or(0_i64.into())),
                    ("info", Value::Dictionary(device.queue_info())),
                ]));
            }
            "setProperty" => {}
            _ => return 400,
        }
        200
    }
}

/// As Apple's players would put it.
fn error(code: u64) -> Dictionary {
    let (code, domain) = match code {
        104 => (-11828_i64, "AVFoundationErrorDomain"),
        _ => (-1100, "NSURLErrorDomain"),
    };
    list([("code", code.into()), ("domain", domain.into())])
}

struct Reply {
    status: u16,
    kind: &'static str,
    body: Vec<u8>,
    secret: Option<Vec<u8>>,
}

fn reply(status: u16) -> Reply {
    Reply {
        status,
        kind: "application/x-apple-binary-plist",
        body: Vec::new(),
        secret: None,
    }
}

fn reply_with(body: Dictionary) -> Reply {
    Reply {
        body: write_list(body),
        ..reply(200)
    }
}

async fn serve(device: &Shared, number: u32, stream: TcpStream) -> io::Result<()> {
    let (here, sender) = (stream.local_addr()?.ip(), stream.peer_addr()?.ip());
    let (from, to) = stream.into_split();
    let (mut reader, mut writer) = (Reader::new(from, None), Writer::new(to, None));
    let mut line = Line {
        device: device.clone(),
        number,
        here,
        sender,
        stage: Stage::Nothing,
        secret: None,
        id: String::new(),
    };
    loop {
        let request = reader.read().await?;
        if lock(device).is_silent {
            // It hears nothing more, and does not hang up either.
            std::future::pending::<()>().await;
        }
        let reply = line.answer(&request).await;
        let number = request.headers.get("cseq").map_or("0", String::as_str);
        let status = format!("{} {} -", request.word(2), reply.status);
        let headers = [("CSeq", number), ("Content-Type", reply.kind)];
        writer.write(&status, &headers, &reply.body).await?;
        if let Some(secret) = reply.secret {
            let key = |name| Key::new(key(&secret, "Control-Salt", name));
            reader.encrypt(key("Control-Write-Encryption-Key"));
            writer.encrypt(key("Control-Read-Encryption-Key"));
            line.secret = Some(secret);
        }
    }
}

struct Line {
    device: Shared,
    number: u32,
    here: IpAddr,
    sender: IpAddr,
    stage: Stage,
    secret: Option<Vec<u8>>,
    /// Of the session.
    id: String,
}

impl Line {
    async fn answer(&mut self, request: &Message) -> Reply {
        let (method, path) = (request.word(0), request.word(1));
        let bare = path.split('?').next().unwrap_or(path);
        let is_command = bare == "/command";
        let mut told = request.list();
        if is_command {
            let params = told.get("params").and_then(Value::as_dictionary);
            let data = params.and_then(|params| params.get("data")?.as_data());
            told = data.map(read_list).unwrap_or_default();
        }
        let name = match told.get("type").and_then(Value::as_string) {
            Some(name) if is_command => name.to_owned(),
            _ if bare.starts_with("rtsp://") => method.to_owned(),
            _ => format!("{method} {path}"),
        };
        if !["playbackInfo", "GET /playback-info", "POST /feedback"].contains(&name.as_str()) {
            lock(&self.device).heard.push((name, told.clone()));
        }

        let door = lock(&self.device).options.door.clone();
        let is_first = matches!(
            bare,
            "/info" | "/pair-setup" | "/pair-verify" | "/pair-pin-start"
        );
        if self.secret.is_none() && door != Door::Open && !is_first {
            return reply(470);
        }
        match (method, bare) {
            ("GET", "/info") => reply_with(lock(&self.device).info()),
            ("POST", "/pair-pin-start") if door == Door::Open => reply(404),
            ("POST", "/pair-pin-start") => {
                let shows = matches!(door, Door::Code(_));
                lock(&self.device).showing = shows.then_some(self.number);
                reply(200)
            }
            ("POST", "/pair-setup") => {
                let codes = match &door {
                    Door::Open => return reply(404),
                    Door::Everybody => (None, Some("3939")),
                    Door::Password(password) => (Some(password.as_str()), None),
                    Door::Code(code) => {
                        let is_shown = lock(&self.device).showing == Some(self.number);
                        (is_shown.then_some(code.as_str()), None)
                    }
                };
                let mut device = lock(&self.device);
                let answer = device.identity.setup(&mut self.stage, &request.body, codes);
                paired(answer)
            }
            ("POST", "/pair-verify") => {
                let device = lock(&self.device);
                paired(device.identity.verify(&mut self.stage, &request.body))
            }
            ("SETUP", _) if told.contains_key("streams") => self.stream(&told).await,
            ("SETUP", _) => self.session(&told).await,
            ("RECORD", _) => {
                let device = lock(&self.device);
                let info = Value::Dictionary(device.info());
                device.say(list([("type", "updateInfo".into()), ("value", info)]));
                reply(200)
            }
            ("GET_PARAMETER", _) => Reply {
                kind: "text/parameters",
                body: format!("volume: {:.6}\r\n", lock(&self.device).decibels).into(),
                ..reply(200)
            },
            ("TEARDOWN", _) => {
                let mut device = lock(&self.device);
                device.session = None;
                device.queue.clear();
                reply(200)
            }
            ("SET_PARAMETER", _) => {
                let text = String::from_utf8_lossy(&request.body);
                let level = text.trim().strip_prefix("volume: ");
                match level.and_then(|level| level.parse().ok()) {
                    Some(level) => {
                        lock(&self.device).decibels = level;
                        reply(200)
                    }
                    None => reply(400),
                }
            }
            ("POST", "/feedback") => reply_with(Dictionary::new()),
            ("POST", "/command") => {
                let has = |name: &str, value: &str| {
                    request
                        .headers
                        .get(name)
                        .is_some_and(|found| found == value)
                };
                if !has("x-apple-streamid", "7") || !has("x-apple-session-id", &self.id) {
                    return reply(400);
                }
                reply(Device::command(&self.device, &told))
            }
            _ if lock(&self.device).options.has_queue => match bare {
                "/stop" => {
                    lock(&self.device).queue.clear();
                    reply(200)
                }
                _ => reply(404),
            },
            _ => self.older(method, path, &told),
        }
    }

    /// What it understood before there was a queue.
    fn older(&self, method: &str, path: &str, told: &Dictionary) -> Reply {
        let (bare, value) = path.split_once('?').unwrap_or((path, ""));
        let value = value
            .split_once('=')
            .and_then(|(_, value)| value.parse().ok());
        match (method, bare, value) {
            ("POST", "/play", _) => {
                let text = |name: &str| told.get(name).and_then(Value::as_string);
                let (Some(uuid), Some(url)) = (text("uuid"), text("Content-Location")) else {
                    return reply(400);
                };
                let start = told.get("Start-Position-Seconds").and_then(Value::as_real);
                lock(&self.device).queue.clear();
                Device::put(&self.device, uuid.into(), url.into(), start.unwrap_or(0.0));
                reply(200)
            }
            ("POST", "/rate" | "/scrub", Some(value)) => {
                let mut device = lock(&self.device);
                if let Some(item) = device.queue.first_mut() {
                    let (position, rate) = match bare {
                        "/rate" => (item.position(), value),
                        _ => (value, item.rate),
                    };
                    item.go(position, rate);
                }
                reply(200)
            }
            ("POST", "/stop", _) => {
                lock(&self.device).queue.clear();
                reply(200)
            }
            ("GET", "/playback-info", _) => reply_with(lock(&self.device).playback_info()),
            _ => reply(404),
        }
    }

    async fn session(&mut self, told: &Dictionary) -> Reply {
        let port = told.get("timingPort").and_then(Value::as_unsigned_integer);
        let id = told.get("sessionUUID").and_then(Value::as_string);
        let (Some(port), Some(id)) = (port, id) else {
            return reply(400);
        };
        id.clone_into(&mut self.id);
        if !self.has_clock(port as u16).await {
            return reply(500);
        }
        let Ok(listener) = TcpListener::bind((self.here, 0)).await else {
            return reply(500);
        };
        let port = listener.local_addr().map_or(0, |address| address.port());
        let (say, said) = mpsc::unbounded_channel();
        lock(&self.device).session = Some((self.number, say));
        let keys = self.secret.as_ref().map(|secret| {
            let key = |name| Key::new(key(secret, "Events-Salt", name));
            (
                key("Events-Read-Encryption-Key"),
                key("Events-Write-Encryption-Key"),
            )
        });
        tokio::spawn(events(listener, keys, said));
        reply_with(list([
            ("eventPort", Value::from(u64::from(port))),
            ("timingPort", Value::from(0_i64)),
        ]))
    }

    /// Real ones ask three times, and go on only then.
    async fn has_clock(&self, port: u16) -> bool {
        if lock(&self.device).options.is_shut_out {
            return false;
        }
        let Ok(socket) = UdpSocket::bind((self.here, 0)).await else {
            return false;
        };
        for number in 0..3 {
            let mut question = [0; 32];
            question[..4].copy_from_slice(&[0x80, 0xd2, 0, 7]);
            question[31] = number;
            let _ = socket.send_to(&question, (self.sender, port)).await;
            let mut answer = [0; 64];
            let answered = timeout(Duration::from_secs(2), socket.recv(&mut answer)).await;
            let is_answer = matches!(answered, Ok(Ok(32)))
                && answer[1] == 0xd3
                && answer[8..16] == question[24..32]
                && answer[24..32] != [0; 8];
            if !is_answer {
                return false;
            }
        }
        true
    }

    async fn stream(&self, told: &Dictionary) -> Reply {
        let streams = told.get("streams").and_then(Value::as_array);
        let Some(stream) = streams.and_then(|streams| streams.first()?.as_dictionary()) else {
            return reply(400);
        };
        let answer = match stream.get("type").and_then(Value::as_unsigned_integer) {
            Some(130) if lock(&self.device).options.has_queue => {
                Some(list([("streamID", 7_i64.into())]))
            }
            Some(96) => screen::sound(&self.device, self.here, stream).await,
            Some(110) => {
                let secret = self.secret.as_deref();
                screen::pictures(&self.device, self.here, secret, stream).await
            }
            _ => None,
        };
        let (Some(mut answer), Some(kind)) = (answer, stream.get("type")) else {
            return reply(400);
        };
        answer.insert("type".into(), kind.clone());
        let streams = Value::Array(vec![Value::Dictionary(answer)]);
        reply_with(list([("streams", streams)]))
    }
}

fn paired(answer: Option<pairing::Answer>) -> Reply {
    match answer {
        Some(answer) => Reply {
            kind: "application/octet-stream",
            body: answer.body,
            secret: answer.secret,
            ..reply(200)
        },
        None => reply(470),
    }
}

/// Tells the sender things for as long as there is a session, and wants an answer to each.
async fn events(
    listener: TcpListener,
    keys: Option<(Key, Key)>,
    mut said: mpsc::UnboundedReceiver<Dictionary>,
) -> io::Result<()> {
    // Some are slow to listen.
    sleep(Duration::from_millis(50)).await;
    let (stream, _) = listener.accept().await?;
    let (from, to) = stream.into_split();
    let (read, write) = keys.unzip();
    let (mut reader, mut writer) = (Reader::new(from, read), Writer::new(to, write));
    let mut number = 0;
    while let Some(what) = said.recv().await {
        number += 1;
        // What the player says is a list within a list, and what the device says is not.
        let body = if what.contains_key("value") {
            what
        } else {
            let data = list([("data", Value::Data(write_list(what)))]);
            list([("params", Value::Dictionary(data))])
        };
        let body = write_list(body);
        let cseq = number.to_string();
        let headers = [
            ("CSeq", cseq.as_str()),
            ("Content-Type", "application/x-apple-binary-plist"),
        ];
        writer
            .write("POST /command RTSP/1.0", &headers, &body)
            .await?;
        let answer = timeout(Duration::from_secs(5), reader.read()).await??;
        if answer.word(1) != "200" || answer.headers.get("cseq") != Some(&cseq) {
            return Err(io::Error::other("the sender did not answer that"));
        }
    }
    Ok(())
}
