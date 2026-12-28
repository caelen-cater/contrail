//! The Linux receiver with a pretend UxPlay, over everything that people see of it: the
//! pictures that reach the display, the local API behind the settings page, and another
//! device that wants the display as well.
//!
//!     cargo build -p contrail-receiver
//!     CONTRAIL_RECEIVER=target/debug/contrail-receiver cargo test -p contrail-uxplay-standin
//!
//! `UXPLAY=/usr/bin/uxplay` also starts the real one, where it is installed.
#![allow(clippy::unwrap_used)]

use std::{
    io::Write,
    net::TcpStream,
    path::Path,
    process::Stdio,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU32, Ordering},
    },
    time::Duration,
};

use contrail_core::{
    api::HttpRequest,
    identity::Identity,
    ids::SessionId,
    message::{
        Body, Caps, DeviceKind, ErrorCode, Mode, PlaybackState, Profile, SessionOpen, Status,
    },
    net::{Net, SenderHandle, SenderUpdate, TlsOptions},
    pairing::PairingLink,
    sender::{CommandError, Phase, SenderEvent, SenderLink, Target},
};
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process::{Child, Command},
    sync::mpsc::UnboundedReceiver,
    time::{sleep, timeout},
};

const PATIENCE: Duration = Duration::from_secs(20);

struct Display {
    folder: tempfile::TempDir,
    _process: Child,
    net: Net,
    port: u16,
    phone: u16,
    key: String,
    log: Arc<Mutex<String>>,
}

/// A port that the program can have again and again. One that the system hands out would do
/// once: by the next time, somebody's connection may have been given it. The real UxPlay
/// takes the two after it as well.
fn free_port() -> u16 {
    static NEXT: AtomicU32 = AtomicU32::new(0);
    let start = std::process::id() * 32;
    loop {
        let port = 12_000 + (start + NEXT.fetch_add(4, Ordering::Relaxed)) % 18_000;
        let port = u16::try_from(port).unwrap();
        if std::net::TcpListener::bind(("127.0.0.1", port)).is_ok() {
            return port;
        }
    }
}

impl Display {
    /// A real receiver without a screen. `None` when the test was not told where it is.
    async fn start(airplay: &str, version: &str) -> Option<Self> {
        let standin = env!("CARGO_BIN_EXE_contrail-uxplay-standin");
        Self::start_with(standin, airplay, version).await
    }

    async fn start_with(uxplay: &str, airplay: &str, version: &str) -> Option<Self> {
        let Some(program) = std::env::var_os("CONTRAIL_RECEIVER") else {
            eprintln!("NOT RUN: CONTRAIL_RECEIVER does not name a receiver");
            return None;
        };
        let folder = tempfile::tempdir().unwrap();
        let phone = free_port();
        let config = folder.path().join("receiver.toml");
        let settings = format!(
            "name = \"Kitchen\"\nrelay = \"\"\nport = 0\n\
             [policy]\napproval = \"open\"\n\
             [airplay]\nprogram = \"{uxplay}\"\narguments = [\"-p\", \"{phone}\"]\n{airplay}"
        );
        std::fs::write(&config, settings).unwrap();
        let state = folder.path().join("state");
        let command = |words: &[&str]| {
            let mut command = Command::new(&program);
            command.args(words).arg("--config").arg(&config);
            command.arg("--state").arg(&state).kill_on_drop(true);
            command
        };
        let mut process = command(&["--display", "headless"])
            .env("CONTRAIL_FRAMES_TO", folder.path().join("frames"))
            .env("UXPLAY_STANDIN_LOG", folder.path().join("told"))
            .env("UXPLAY_STANDIN_VERSION", version)
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        // It takes a free port and says which.
        let mut log = BufReader::new(process.stderr.take().unwrap()).lines();
        let port = loop {
            let line = log.next_line().await.unwrap().expect("it starts");
            eprintln!("{line}");
            let address = line.split("http://localhost:").nth(1);
            if let Some(port) = address.and_then(|rest| rest.split(' ').next()) {
                break port.parse().unwrap();
            }
        };
        let logged = Arc::new(Mutex::new(String::new()));
        let so_far = logged.clone();
        tokio::spawn(async move {
            while let Ok(Some(line)) = log.next_line().await {
                eprintln!("{line}");
                *so_far.lock().unwrap() += &line;
            }
        });
        let key = command(&["key"]).output().await.unwrap().stdout;
        Some(Self {
            _process: process,
            net: Net::new(&TlsOptions::default()).unwrap(),
            port,
            phone,
            key: String::from_utf8(key).unwrap().trim().to_owned(),
            log: logged,
            folder,
        })
    }

    async fn api(&self, method: &str, path: &str, body: Option<Value>) -> (u16, Value) {
        let request = HttpRequest {
            id: 0,
            method: method.into(),
            url: format!("http://127.0.0.1:{}/v1/{path}", self.port),
            bearer: Some(self.key.clone()),
            body: body.map(|body| body.to_string()),
        };
        let answer = self.net.http(&request).await;
        let answer = answer.unwrap_or_else(|error| panic!("{method} {path}: {error}"));
        (
            answer.status,
            serde_json::from_slice(&answer.body).unwrap_or_default(),
        )
    }

    async fn status(&self) -> Value {
        self.api("GET", "status", None).await.1
    }

    /// Waits until AirPlay is in this state, as the settings page says it.
    async fn is(&self, state: &str) -> Value {
        let mut last = Value::Null;
        let wait = async {
            loop {
                last = self.status().await;
                if last["airplay"]["state"] == state {
                    return last.clone();
                }
                sleep(Duration::from_millis(20)).await;
            }
        };
        let found = timeout(PATIENCE, wait).await;
        found.unwrap_or_else(|_| panic!("AirPlay is never {state}: {last}"))
    }

    fn phone(&self) -> TcpStream {
        TcpStream::connect(("127.0.0.1", self.phone)).unwrap()
    }

    /// Waits until the program is not running any more.
    async fn is_gone(&self) {
        let wait = async {
            while TcpStream::connect(("127.0.0.1", self.phone)).is_ok() {
                sleep(Duration::from_millis(20)).await;
            }
        };
        timeout(PATIENCE, wait).await.expect("the program ends");
    }

    /// What the last picture on the display looks like: its size, and how bright it is.
    async fn shows(&self, brightness: u8) {
        let path = self.folder.path().join("frames");
        let mut last = None;
        let wait = async {
            loop {
                last = last_picture(&path);
                if last.is_some_and(|(_, _, seen)| seen.abs_diff(brightness) < 6) {
                    return;
                }
                sleep(Duration::from_millis(20)).await;
            }
        };
        let found = timeout(PATIENCE, wait).await;
        found.unwrap_or_else(|_| panic!("the display shows {last:?} and not {brightness}"));
        assert!(matches!(last, Some((320, 180, _))), "{last:?}");
    }

    /// Another device with an app of ours, which has read the QR code.
    async fn sender(&self) -> Sender {
        let link = self.status().await["pairing"]["url"].clone();
        let target = Target::Link(PairingLink::parse(link.as_str().unwrap()).unwrap());
        let profile = Profile {
            name: "Sam's laptop".into(),
            kind: DeviceKind::Desktop,
            app: "test/1".into(),
            caps: Caps::default(),
        };
        let make = |now| SenderLink::new(Identity::generate(), profile, target, now);
        let (handle, updates) = self.net.run_sender(make);
        let mut sender = Sender {
            handle,
            updates,
            status: None,
        };
        sender
            .hears(|event| (*event == SenderEvent::Phase(Phase::Ready)).then_some(()))
            .await;
        sender
    }
}

struct Sender {
    handle: SenderHandle,
    updates: UnboundedReceiver<SenderUpdate>,
    status: Option<Status>,
}

impl Sender {
    async fn hears<T>(&mut self, mut fits: impl FnMut(&SenderEvent) -> Option<T>) -> T {
        let wait = async {
            loop {
                let SenderUpdate::Event(event) = self.updates.recv().await.unwrap() else {
                    continue;
                };
                if let SenderEvent::Status(status) = &event {
                    self.status = Some(status.clone());
                }
                if let Some(found) = fits(&event) {
                    return found;
                }
            }
        };
        timeout(PATIENCE, wait).await.expect("it is told in time")
    }

    /// Whose cast it is that the display shows.
    async fn sees(&mut self, owner: Option<&str>) -> Status {
        let is_it = |status: &Status| {
            status
                .session
                .as_ref()
                .map(|session| session.owner_name.as_str())
                == owner
        };
        match self.status.clone().filter(is_it) {
            Some(status) => status,
            None => {
                self.hears(|event| match event {
                    SenderEvent::Status(status) if is_it(status) => Some(status.clone()),
                    _ => None,
                })
                .await
            }
        }
    }

    async fn asks(&mut self, body: Body) -> Result<Body, CommandError> {
        let id = self.handle.send(body).await.unwrap();
        self.hears(|event| match event {
            SenderEvent::Answer { id: of, result } if *of == id => Some(result.clone()),
            _ => None,
        })
        .await
    }
}

fn last_picture(path: &Path) -> Option<(u64, u64, u8)> {
    let file = std::fs::read(path).ok()?;
    let mut rest = &file[..];
    let mut last = None;
    while let Some(end) = rest.iter().position(|&byte| byte == b'\n') {
        let head: Value = serde_json::from_slice(&rest[..end]).ok()?;
        let bytes = head["bytes"].as_u64()? as usize;
        let Some(picture) = rest.get(end + 1..end + 1 + bytes) else {
            break;
        };
        last = Some((
            head["width"].as_u64()?,
            head["height"].as_u64()?,
            picture[bytes / 2],
        ));
        rest = &rest[end + 1 + bytes..];
    }
    last
}

#[tokio::test(flavor = "multi_thread")]
async fn a_phone_casts_and_the_home_screen_comes_back() {
    let Some(display) = Display::start("enabled = true", "1.68").await else {
        return;
    };
    let status = display.is("ready").await;
    // Nobody has said anything about a code, so it asks for one.
    let code = status["airplay"]["code"].as_str().unwrap().to_owned();
    assert!(code.len() == 4 && code.parse::<u16>().is_ok(), "{code}");
    let told = std::fs::read_to_string(display.folder.path().join("told")).unwrap();
    assert!(told.starts_with("-n Kitchen -nh -vs"), "{told}");
    assert!(told.contains(&format!("-pin {code} -key ")), "{told}");
    assert_eq!(status["showing"], "home");
    let mut sender = display.sender().await;

    let mut phone = display.phone();
    let status = display.is("casting").await;
    assert_eq!(status["showing"], "cast");
    // A screen that stands still is one picture, and it must not get lost.
    display.shows(128).await;
    phone.write_all(&[200]).unwrap();
    display.shows(200).await;
    let status = sender.sees(Some("AirPlay")).await;
    assert_eq!(status.state, PlaybackState::Playing);
    let status = display.status().await;
    assert_eq!(status["cast"]["session"]["owner"]["name"], "AirPlay");

    drop(phone);
    sender.sees(None).await;
    let status = display.is("ready").await;
    assert_eq!(status["showing"], "home");
    // And again, from the start.
    let phone = display.phone();
    display.is("casting").await;
    display.shows(128).await;
    drop(phone);
    display.is("ready").await;
}

/// Nobody sees a cast fade out under a page, so that is over in an instant.
#[tokio::test(flavor = "multi_thread")]
async fn a_cast_that_ends_under_a_page_leaves_room_for_the_next() {
    let Some(display) = Display::start("enabled = true\ncode = \"\"", "1.68").await else {
        return;
    };
    for by_the_phone in [true, false] {
        display.is("ready").await;
        let phone = display.phone();
        display.is("casting").await;
        let page = json!({ "url": "http://127.0.0.1:9/", "durationSec": 600 });
        let (code, status) = display.api("POST", "show", Some(page)).await;
        assert_eq!((code, &status["showing"]), (200, &json!("show")));
        if by_the_phone {
            drop(phone);
        } else {
            display.api("POST", "session/end", None).await;
        }
        let status = display.is("ready").await;
        assert_eq!(status["cast"]["state"], "idle");
    }
    let page = json!({ "url": "http://127.0.0.1:9/", "durationSec": 0 });
    display.api("POST", "show", Some(page)).await;
    let _phone = display.phone();
    display.is("casting").await;
    display.shows(128).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn another_device_may_take_the_display_once_it_has_asked() {
    let Some(display) = Display::start("enabled = true\ncode = \"\"", "1.68").await else {
        return;
    };
    display.is("ready").await;
    let told = std::fs::read_to_string(display.folder.path().join("told")).unwrap();
    assert!(!told.contains("-pin"), "{told}");
    let phone = display.phone();
    display.is("casting").await;
    let mut sender = display.sender().await;
    let theirs = sender.sees(Some("AirPlay")).await.session.unwrap().sid;

    let open = |sid: &str, takeover: Option<SessionId>| {
        Body::SessionOpen(SessionOpen {
            sid: SessionId::parse(sid).unwrap(),
            mode: Mode::Url,
            takeover,
            title: None,
        })
    };
    let refused = sender.asks(open("laptop-01", None)).await.unwrap_err();
    let CommandError::Refused(refusal) = refused else {
        panic!("{refused:?}");
    };
    assert_eq!(
        (refusal.code, refusal.owner.as_deref()),
        (ErrorCode::Busy, Some("AirPlay"))
    );
    assert_eq!(
        sender.asks(open("laptop-01", Some(theirs))).await,
        Ok(Body::Ok)
    );
    sender.sees(Some("Sam's laptop")).await;
    // Nobody can cast to it with AirPlay now, and whoever did is no longer connected.
    display.is("waiting").await;
    display.is_gone().await;
    let mut phone = phone;
    phone
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    assert!(matches!(
        std::io::Read::read(&mut phone, &mut [0]),
        Ok(0) | Err(_)
    ));

    let done = Body::SessionClose {
        sid: SessionId::parse("laptop-01").unwrap(),
        reason: contrail_core::message::CloseReason::Done,
    };
    assert_eq!(sender.asks(done).await, Ok(Body::Ok));
    display.is("ready").await;
    // Everybody who may cast may also end what others cast.
    let _phone = display.phone();
    sender.sees(Some("AirPlay")).await;
    assert_eq!(sender.asks(Body::Stop { sid: None }).await, Ok(Body::Ok));
    sender.sees(None).await;
    display.is("ready").await;
}

#[tokio::test(flavor = "multi_thread")]
async fn it_is_off_until_the_owner_wants_it() {
    let Some(display) = Display::start("", "1.68").await else {
        return;
    };
    sleep(Duration::from_millis(500)).await;
    let status = display.status().await;
    let off = json!({ "enabled": false, "code": null, "state": "off", "problem": null });
    assert_eq!(status["airplay"], off);
    assert!(!display.folder.path().join("told").exists());

    let (code, status) = display
        .api("PUT", "airplay", Some(json!({ "enabled": true })))
        .await;
    assert_eq!((code, &status["airplay"]["enabled"]), (200, &json!(true)));
    display.is("ready").await;
    // The program is not for the settings page to choose.
    let change = json!({ "program": "/bin/sh" });
    let (code, _) = display.api("PUT", "airplay", Some(change)).await;
    assert_eq!(code, 400);
    let change = json!({ "code": "12345" });
    let (code, _) = display.api("PUT", "airplay", Some(change)).await;
    assert_eq!(code, 400);

    let _phone = display.phone();
    display.is("casting").await;
    let (_, status) = display
        .api("PUT", "airplay", Some(json!({ "enabled": false })))
        .await;
    assert_eq!(status["airplay"]["state"], "off");
    let wait = async {
        while display.status().await["showing"] != "home" {
            sleep(Duration::from_millis(20)).await;
        }
    };
    timeout(PATIENCE, wait).await.unwrap();
    display.is_gone().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn what_is_wrong_with_the_program_is_said() {
    let Some(display) = Display::start("enabled = true", "1.46").await else {
        return;
    };
    let status = display.is("failed").await;
    let old = json!({ "kind": "old", "detail": "1.46" });
    assert_eq!(status["airplay"]["problem"], old);
    drop(display);

    let display = Display::start("enabled = true", "1.68").await.unwrap();
    display.is("ready").await;
    let mut phone = display.phone();
    display.is("casting").await;
    // It falls over in the middle of a cast. The next phone finds it as before.
    phone.write_all(b"!").unwrap();
    display.is("ready").await;
    assert_eq!(display.status().await["showing"], "home");
}

/// It falls over after a phone has connected and before there is a picture, so its last
/// words are about that phone.
#[tokio::test(flavor = "multi_thread")]
async fn nobodys_phone_is_named_in_the_log() {
    let folder = tempfile::tempdir().unwrap();
    let program = folder.path().join("uxplay");
    let script = "#!/bin/sh\n\
        if [ \"$1\" = -v ]; then echo 'UxPlay version 1.68'; exit; fi\n\
        echo \"connection request from Anna's iPhone (iPhone14,3) with deviceID = 02:11:22:33:44:55\"\n\
        exit 1\n";
    std::fs::write(&program, script).unwrap();
    let all = std::os::unix::fs::PermissionsExt::from_mode(0o755);
    std::fs::set_permissions(&program, all).unwrap();
    let program = program.display().to_string();
    let Some(display) = Display::start_with(&program, "enabled = true", "").await else {
        return;
    };
    let status = display.is("failed").await;
    let ended = json!({ "kind": "ended", "detail": "" });
    assert_eq!(status["airplay"]["problem"], ended);
    let logged = async {
        while !display.log.lock().unwrap().contains("ended by itself") {
            sleep(Duration::from_millis(20)).await;
        }
    };
    timeout(PATIENCE, logged).await.unwrap();
    let log = display.log.lock().unwrap();
    assert!(!log.contains("Anna") && !log.contains("02:11"), "{log}");
}

/// Only that the real program takes what it is told, in the version that is here. It needs
/// Avahi, and nobody casts to it.
#[tokio::test(flavor = "multi_thread")]
async fn the_real_program_takes_the_same_options() {
    let Ok(uxplay) = std::env::var("UXPLAY") else {
        eprintln!("NOT RUN: UXPLAY does not name an installed UxPlay");
        return;
    };
    let Some(display) = Display::start_with(&uxplay, "enabled = true", "").await else {
        return;
    };
    let status = display.is("ready").await;
    sleep(Duration::from_secs(2)).await;
    let later = display.status().await;
    assert_eq!(later["airplay"], status["airplay"], "it goes on running");
}
