//! Pretends to be a Google Cast device, as far as a sender can tell from its messages.
//!
//! It is written from the same open sources as the sender (see interop/README.md) and from
//! what those say that devices do. It fetches what it is asked to play and reads how long
//! it is, and then only counts the seconds: nothing is decoded and nothing is shown. So it
//! proves that a sender speaks as it should, and not that a real device plays the film.
#![forbid(unsafe_code)]

use std::{
    collections::{BTreeMap, BTreeSet},
    io,
    net::SocketAddr,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::Duration,
};

use mdns_sd::{ServiceDaemon, ServiceInfo};
use rcgen::{CertificateParams, KeyPair};
use serde_json::{Value, json};
use tokio::{
    io::split,
    net::{TcpListener, TcpStream},
    sync::mpsc,
    task::JoinHandle,
    time::{Instant, sleep},
};
use tokio_rustls::{TlsAcceptor, rustls};

pub mod film;
mod wire;

use film::Film;
use wire::Message;

const PLATFORM: &str = "receiver-0";
/// What the ends of the wire call themselves when they ask for a sign of life.
const WIRE: &str = "Tr@n$p0rt-0";
const PLAYER: &str = "CC1AD845";
const CONNECTION: &str = "urn:x-cast:com.google.cast.tp.connection";
const HEARTBEAT: &str = "urn:x-cast:com.google.cast.tp.heartbeat";
const RECEIVER: &str = "urn:x-cast:com.google.cast.receiver";
const MEDIA: &str = "urn:x-cast:com.google.cast.media";

/// What kind of device it pretends to be.
#[derive(Clone, Debug)]
pub struct Options {
    /// 0 for any free one.
    pub port: u16,
    /// Like a television that keeps its volume to itself.
    pub fixed_volume: bool,
    /// Asks for permission before it starts an app, and gives it after this time.
    pub asks_for: Option<Duration>,
    /// Asks "are you there" this often.
    pub heartbeat: Duration,
    /// It cannot reach the sender, as when that has a firewall.
    pub is_shut_out: bool,
}

impl Default for Options {
    fn default() -> Self {
        Self {
            port: 0,
            fixed_volume: false,
            asks_for: None,
            heartbeat: Duration::from_secs(5),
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
    level: f64,
    muted: bool,
    app: Option<App>,
    lines: BTreeMap<u32, Line>,
    next: u32,
    heard: Vec<(String, Value)>,
    is_silent: bool,
    is_away: bool,
}

struct Line {
    out: mpsc::UnboundedSender<Message>,
    /// Which sender has a virtual connection to what.
    joined: BTreeSet<(String, String)>,
    /// How many signs of life it owes.
    missed: u32,
}

struct App {
    id: String,
    name: String,
    session: String,
    status: String,
    has_media: bool,
    film: Option<Playing>,
}

struct Playing {
    id: u32,
    media: Value,
    state: &'static str,
    idle_reason: Option<&'static str>,
    position: f64,
    since: Instant,
    length: Option<f64>,
}

impl Playing {
    fn position(&self) -> f64 {
        if self.state == "PLAYING" {
            self.position + self.since.elapsed().as_secs_f64()
        } else {
            self.position
        }
    }

    fn go(&mut self, state: &'static str) {
        self.position = self.position();
        self.since = Instant::now();
        self.state = state;
    }
}

fn lock(device: &Shared) -> MutexGuard<'_, Device> {
    device.lock().unwrap_or_else(PoisonError::into_inner)
}

impl StandIn {
    /// Starts one on this machine.
    pub async fn start(options: Options) -> io::Result<Self> {
        let listener = TcpListener::bind(("0.0.0.0", options.port)).await?;
        let address = listener.local_addr()?;
        let acceptor = TlsAcceptor::from(Arc::new(tls()));
        let device = Arc::new(Mutex::new(Device {
            options,
            level: 0.5,
            muted: false,
            app: None,
            lines: BTreeMap::new(),
            next: 1,
            heard: Vec::new(),
            is_silent: false,
            is_away: false,
        }));
        let shared = device.clone();
        let listener = tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                if !lock(&shared).is_away {
                    tokio::spawn(serve(shared.clone(), acceptor.clone(), stream));
                }
            }
        });
        Ok(Self {
            address,
            announced: None,
            device,
            listener,
        })
    }

    /// Lets it be found on the network, under this name.
    pub fn announce(&mut self, name: &str) -> Result<(), mdns_sd::Error> {
        let port = self.address.port();
        let id = format!("pretend{port:05}");
        // Video and sound, as `ca` of a real device says it.
        let txt = [
            ("id", id.as_str()),
            ("fn", name),
            ("md", "Stand-in"),
            ("ca", "5"),
            ("ve", "05"),
        ];
        let service = "_googlecast._tcp.local.";
        let service = ServiceInfo::new(service, &id, &format!("{id}.local."), "", port, &txt[..])?;
        let service = service.enable_addr_auto();
        let full_name = service.get_fullname().to_owned();
        let daemon = ServiceDaemon::new()?;
        daemon.register(service)?;
        self.announced = Some((daemon, full_name));
        Ok(())
    }

    /// Everything that senders have said so far: the last part of the namespace, and the
    /// message.
    pub fn heard(&self) -> Vec<(String, Value)> {
        lock(&self.device).heard.clone()
    }

    /// Someone presses the home button on the remote control.
    pub fn go_home(&self) {
        let mut device = lock(&self.device);
        device.app = None;
        device.tell_status(None);
    }

    /// Someone opens an app on the device itself.
    pub fn open(&self, name: &str) {
        let mut device = lock(&self.device);
        let session = device.name_a_session();
        device.app = Some(App {
            id: "233637DE".to_owned(),
            name: name.to_owned(),
            session,
            status: "A film on the television".to_owned(),
            has_media: true,
            film: None,
        });
        device.tell_status(None);
    }

    /// All connections break. While it is `away`, it takes no new ones.
    pub fn drop_connections(&self, away: bool) {
        let mut device = lock(&self.device);
        device.is_away = away;
        device.lines.clear();
    }

    /// It stays connected, and says nothing more.
    pub fn fall_silent(&self) {
        lock(&self.device).is_silent = true;
    }

    /// What it is showing, for people.
    pub fn showing(&self) -> String {
        let device = lock(&self.device);
        match &device.app {
            None => "home screen".to_owned(),
            Some(app) => match &app.film {
                None => app.name.clone(),
                Some(film) => format!(
                    "{}: {} at {:.1} s",
                    film.media["contentId"].as_str().unwrap_or("nothing"),
                    film.state.to_lowercase(),
                    film.position()
                ),
            },
        }
    }
}

impl Drop for StandIn {
    fn drop(&mut self) {
        // Says goodbye, so that it leaves the lists at once.
        if let Some((daemon, name)) = &self.announced
            && let Ok(done) = daemon.unregister(name)
        {
            let _ = done.recv_timeout(Duration::from_millis(500));
            let _ = daemon.shutdown();
        }
        self.listener.abort();
        lock(&self.device).lines.clear();
    }
}

// For the reason in `net/tls.rs` of the core.
#[allow(deprecated)]
fn tls() -> rustls::ServerConfig {
    let key = KeyPair::generate().expect("a key can be made");
    let certificate = CertificateParams::new(vec!["pretend".to_owned()])
        .and_then(|params| params.self_signed(&key))
        .expect("a certificate can be made");
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    rustls::ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .expect("ring has what TLS needs")
        .with_no_client_auth()
        .with_single_cert(
            vec![certificate.der().clone()],
            rustls::pki_types::PrivatePkcs8KeyDer::from(key.serialize_der()).into(),
        )
        .expect("the key fits the certificate")
}

async fn serve(device: Shared, acceptor: TlsAcceptor, stream: TcpStream) {
    let Ok(stream) = acceptor.accept(stream).await else {
        return;
    };
    let (mut from, mut to) = split(stream);
    let (out, mut writes) = mpsc::unbounded_channel();
    let (number, heartbeat) = {
        let mut device = lock(&device);
        device.next += 1;
        let number = device.next;
        let joined = BTreeSet::new();
        let line = Line {
            out,
            joined,
            missed: 0,
        };
        device.lines.insert(number, line);
        (number, device.options.heartbeat)
    };
    let reading = async {
        while let Ok(message) = wire::read(&mut from).await {
            hear(&device, number, message);
        }
    };
    let writing = async {
        while let Some(message) = writes.recv().await {
            if wire::write(&mut to, &message).await.is_err() {
                return;
            }
        }
    };
    let beating = async {
        loop {
            sleep(heartbeat).await;
            let mut device = lock(&device);
            let ping = json!({ "type": "PING" });
            device.say(number, WIRE, WIRE, HEARTBEAT, ping);
            match device.lines.get_mut(&number) {
                Some(line) if line.missed < 2 => line.missed += 1,
                _ => return,
            }
        }
    };
    tokio::select! {
        () = reading => {}
        () = writing => {}
        () = beating => {}
    }
    lock(&device).lines.remove(&number);
}

fn hear(shared: &Shared, line: u32, message: Message) {
    let body: Value = serde_json::from_str(&message.text).unwrap_or(Value::Null);
    let mut device = lock(shared);
    if device.is_silent {
        return;
    }
    let short = message.namespace.rsplit('.').next().unwrap_or_default();
    device.heard.push((short.to_owned(), body.clone()));
    let kind = body["type"].as_str().unwrap_or_default().to_owned();
    let (from, to) = (message.from.as_str(), message.to.as_str());

    match (message.namespace.as_str(), kind.as_str()) {
        (CONNECTION, "CONNECT") => {
            let exists = to == PLATFORM || device.is_app(to);
            if let Some(line) = device.lines.get_mut(&line).filter(|_| exists) {
                line.joined.insert((from.to_owned(), to.to_owned()));
            }
            return;
        }
        (CONNECTION, "CLOSE") => {
            if let Some(line) = device.lines.get_mut(&line) {
                line.joined.remove(&(from.to_owned(), to.to_owned()));
            }
            return;
        }
        (HEARTBEAT, "PING") => {
            return device.say(line, to, from, HEARTBEAT, json!({ "type": "PONG" }));
        }
        (HEARTBEAT, _) => {
            if let Some(line) = device.lines.get_mut(&line).filter(|_| to == WIRE) {
                line.missed = 0;
            }
            return;
        }
        _ => {}
    }

    // Whoever is not connected is not heard, only told so.
    let has_joined = device
        .lines
        .get(&line)
        .is_some_and(|line| line.joined.contains(&(from.to_owned(), to.to_owned())));
    if !has_joined {
        return device.say(line, to, from, CONNECTION, json!({ "type": "CLOSE" }));
    }
    let asker = Asker {
        line,
        from: from.to_owned(),
        request: body["requestId"].clone(),
    };
    match message.namespace.as_str() {
        RECEIVER if to == PLATFORM => device.platform(shared, asker, &kind, &body),
        MEDIA if device.is_app(to) => device.player(shared, asker, &kind, &body),
        _ => {}
    }
}

/// Who wants to know, and the number of the question.
struct Asker {
    line: u32,
    from: String,
    request: Value,
}

impl Device {
    fn is_app(&self, name: &str) -> bool {
        self.app.as_ref().is_some_and(|app| app.session == name)
    }

    fn name_a_session(&mut self) -> String {
        self.next += 1;
        format!("0000-pretend-{}", self.next)
    }

    fn say(&self, line: u32, from: &str, to: &str, namespace: &str, body: Value) {
        if let Some(line) = self.lines.get(&line).filter(|_| !self.is_silent) {
            let _ = line.out.send(Message {
                from: from.to_owned(),
                to: to.to_owned(),
                namespace: namespace.to_owned(),
                text: body.to_string(),
            });
        }
    }

    /// To everyone who is connected to `from`.
    fn tell_all(&self, from: &str, namespace: &str, body: &Value) {
        for (number, line) in &self.lines {
            if line.joined.iter().any(|(_, to)| to == from) {
                self.say(*number, from, "*", namespace, body.clone());
            }
        }
    }

    fn status(&self) -> Value {
        let mut status = json!({
            "isActiveInput": true,
            "isStandBy": false,
            "volume": {
                "controlType": if self.options.fixed_volume { "fixed" } else { "attenuation" },
                "level": self.level,
                "muted": self.muted,
                "stepInterval": 0.05,
            },
        });
        let app = match &self.app {
            Some(app) => json!({
                "appId": app.id,
                "appType": "WEB",
                "displayName": app.name,
                "isIdleScreen": false,
                "namespaces": if app.has_media { json!([{ "name": MEDIA }]) } else { json!([]) },
                "sessionId": app.session,
                "statusText": app.status,
                "transportId": app.session,
            }),
            None => json!({
                "appId": "E8C28D3C",
                "displayName": "Backdrop",
                "isIdleScreen": true,
                "namespaces": [],
                "sessionId": "idle",
                "statusText": "",
                "transportId": "idle",
            }),
        };
        status["applications"] = json!([app]);
        status
    }

    /// Answers one, and tells the others.
    fn tell_status(&self, asker: Option<&Asker>) {
        let mut body = json!({
            "type": "RECEIVER_STATUS",
            "requestId": 0,
            "status": self.status(),
        });
        self.tell_all(PLATFORM, RECEIVER, &body);
        if let Some(asker) = asker {
            body["requestId"] = asker.request.clone();
            self.say(asker.line, PLATFORM, &asker.from, RECEIVER, body);
        }
    }

    fn platform(&mut self, shared: &Shared, asker: Asker, kind: &str, body: &Value) {
        match kind {
            "GET_STATUS" => {
                let body = json!({
                    "type": "RECEIVER_STATUS",
                    "requestId": asker.request,
                    "status": self.status(),
                });
                self.say(asker.line, PLATFORM, &asker.from, RECEIVER, body);
            }
            "SET_VOLUME" => {
                let volume = &body["volume"];
                // Only one of them, as devices do.
                if let Some(level) = volume["level"].as_f64() {
                    self.level = level;
                } else if let Some(muted) = volume["muted"].as_bool() {
                    self.muted = muted;
                }
                self.tell_status(Some(&asker));
            }
            "LAUNCH" if body["appId"] == PLAYER => {
                let shared = shared.clone();
                let asks_for = self.options.asks_for;
                let answer = |status: &str| {
                    json!({
                        "type": "LAUNCH_STATUS",
                        "launchRequestId": asker.request,
                        "status": status,
                    })
                };
                if asks_for.is_some() {
                    let wait = answer("USER_PENDING_AUTHORIZATION");
                    self.say(asker.line, PLATFORM, &asker.from, RECEIVER, wait);
                }
                let allowed = answer("USER_ALLOWED");
                tokio::spawn(async move {
                    sleep(asks_for.unwrap_or(Duration::from_millis(50))).await;
                    let mut device = lock(&shared);
                    if asks_for.is_some() {
                        device.say(asker.line, PLATFORM, &asker.from, RECEIVER, allowed);
                    }
                    let session = device.name_a_session();
                    device.app = Some(App {
                        id: PLAYER.to_owned(),
                        name: "Default Media Receiver".to_owned(),
                        session,
                        status: "Default Media Receiver".to_owned(),
                        has_media: true,
                        film: None,
                    });
                    device.tell_status(Some(&asker));
                });
            }
            "LAUNCH" => {
                let body = json!({
                    "type": "LAUNCH_ERROR",
                    "requestId": asker.request,
                    "reason": "NOT_FOUND",
                });
                self.say(asker.line, PLATFORM, &asker.from, RECEIVER, body);
            }
            "STOP"
                if body["sessionId"]
                    .as_str()
                    .is_some_and(|name| self.is_app(name)) =>
            {
                self.app = None;
                self.tell_status(Some(&asker));
            }
            _ => {
                let body = json!({
                    "type": "INVALID_REQUEST",
                    "requestId": asker.request,
                    "reason": "INVALID_COMMAND",
                });
                self.say(asker.line, PLATFORM, &asker.from, RECEIVER, body);
            }
        }
    }

    fn film(&mut self) -> Option<&mut Playing> {
        self.app.as_mut()?.film.as_mut()
    }

    fn media_status(&self) -> Value {
        let film = self.app.as_ref().and_then(|app| app.film.as_ref());
        let Some(film) = film.filter(|film| film.idle_reason != Some("told")) else {
            return json!([]);
        };
        let mut status = json!({
            "mediaSessionId": film.id,
            "playbackRate": 1,
            "playerState": film.state,
            "currentTime": film.position(),
            "supportedMediaCommands": 12303,
            "volume": { "level": 1, "muted": false },
        });
        if let Some(reason) = film.idle_reason {
            status["idleReason"] = reason.into();
        } else {
            status["media"] = film.media.clone();
        }
        if film.state == "LOADING" {
            status["playerState"] = "IDLE".into();
            status["extendedStatus"] = json!({
                "playerState": "LOADING",
                "media": film.media,
                "mediaSessionId": film.id,
            });
        }
        json!([status])
    }

    fn tell_media(&mut self, asker: Option<&Asker>) {
        let Some(session) = self.app.as_ref().map(|app| app.session.clone()) else {
            return;
        };
        let mut body = json!({
            "type": "MEDIA_STATUS",
            "requestId": 0,
            "status": self.media_status(),
        });
        self.tell_all(&session, MEDIA, &body);
        if let Some(asker) = asker {
            body["requestId"] = asker.request.clone();
            self.say(asker.line, &session, &asker.from, MEDIA, body);
        }
        // A film that is over is in one status, and in none after that.
        if let Some(film) = self.film()
            && film.idle_reason.is_some()
        {
            film.idle_reason = Some("told");
        }
    }

    fn player(&mut self, shared: &Shared, asker: Asker, kind: &str, body: &Value) {
        let session = self.app.as_ref().map(|app| app.session.clone());
        let session = session.unwrap_or_default();
        if kind == "GET_STATUS" {
            let body = json!({
                "type": "MEDIA_STATUS",
                "requestId": asker.request,
                "status": self.media_status(),
            });
            return self.say(asker.line, &session, &asker.from, MEDIA, body);
        }
        if kind == "LOAD" {
            return self.load(shared, asker, body);
        }
        let id = body["mediaSessionId"].as_u64();
        let film = self.film().filter(|film| {
            film.idle_reason.is_none() && film.state != "LOADING" && Some(film.id.into()) == id
        });
        let Some(film) = film else {
            let body = json!({
                "type": "INVALID_PLAYER_STATE",
                "requestId": asker.request,
            });
            return self.say(asker.line, &session, &asker.from, MEDIA, body);
        };
        match kind {
            "PLAY" => film.go("PLAYING"),
            "PAUSE" => film.go("PAUSED"),
            "SEEK" => {
                film.go(film.state);
                film.position = body["currentTime"].as_f64().unwrap_or(0.0);
            }
            "STOP" => {
                film.go("IDLE");
                film.idle_reason = Some("CANCELLED");
            }
            _ => {
                let body = json!({
                    "type": "INVALID_REQUEST",
                    "requestId": asker.request,
                    "reason": "INVALID_COMMAND",
                });
                return self.say(asker.line, &session, &asker.from, MEDIA, body);
            }
        }
        self.tell_media(Some(&asker));
        self.wait_for_the_end(shared);
    }

    fn load(&mut self, shared: &Shared, asker: Asker, body: &Value) {
        if let Some(film) = self.film()
            && film.idle_reason.is_none()
        {
            film.go("IDLE");
            film.idle_reason = Some("INTERRUPTED");
            self.tell_media(None);
        }
        self.next += 1;
        let id = self.next;
        let media = body["media"].clone();
        let film = Playing {
            id,
            media: media.clone(),
            state: "LOADING",
            idle_reason: None,
            position: body["currentTime"].as_f64().unwrap_or(0.0),
            since: Instant::now(),
            length: None,
        };
        let Some(app) = &mut self.app else { return };
        app.film = Some(film);
        self.tell_media(None);

        let shared = shared.clone();
        tokio::spawn(async move {
            let text = |name: &str| media[name].as_str().unwrap_or_default().to_owned();
            let is_shut_out = lock(&shared).options.is_shut_out;
            let found = if is_shut_out {
                Err(film::NETWORK)
            } else {
                film::fetch(&text("contentId"), &text("contentType")).await
            };
            let mut device = lock(&shared);
            let Some(session) = device.app.as_ref().map(|app| app.session.clone()) else {
                return;
            };
            let Some(film) = device.film().filter(|film| film.id == id) else {
                let body = json!({ "type": "LOAD_CANCELLED", "requestId": asker.request });
                return device.say(asker.line, &session, &asker.from, MEDIA, body);
            };
            match found {
                Ok(found) => {
                    if let Film::Lasts(seconds) = found {
                        film.media["duration"] = seconds.into();
                        film.length = Some(seconds);
                    }
                    film.go("PLAYING");
                    device.tell_media(Some(&asker));
                    device.wait_for_the_end(&shared);
                }
                Err(code) => {
                    film.state = "IDLE";
                    film.idle_reason = Some("ERROR");
                    let error = json!({ "type": "ERROR", "detailedErrorCode": code, "itemId": 1 });
                    device.tell_all(&session, MEDIA, &error);
                    device.tell_media(None);
                    let body = json!({ "type": "LOAD_FAILED", "requestId": asker.request });
                    device.say(asker.line, &session, &asker.from, MEDIA, body);
                }
            }
        });
    }

    fn wait_for_the_end(&mut self, shared: &Shared) {
        let Some(film) = self.film().filter(|film| film.state == "PLAYING") else {
            return;
        };
        let Some(length) = film.length else { return };
        let (id, left) = (film.id, (length - film.position()).max(0.0));
        let shared = shared.clone();
        tokio::spawn(async move {
            sleep(Duration::from_secs_f64(left)).await;
            let mut device = lock(&shared);
            let film = device
                .film()
                .filter(|film| film.id == id && film.state == "PLAYING");
            // It may have been wound back in the meantime.
            if let Some(film) = film.filter(|film| film.position() + 0.01 >= length) {
                film.position = length;
                film.state = "IDLE";
                film.idle_reason = Some("FINISHED");
                device.tell_media(None);
            }
        });
    }
}
