//! The program itself, with a Contrail display, a pretend Cast device and a pretend
//! AirPlay device.
//!
//! The first test has the core's receiver in place of a display, and a player that only
//! says what it was told. The second one needs the real display for Linux, ffmpeg, and a
//! network with multicast:
//!
//!     CONTRAIL_RECEIVER=target/debug/contrail-receiver cargo test -p contrail-send
#![allow(clippy::unwrap_used)]

use std::{path::Path, process::Stdio, sync::Arc, sync::Mutex, time::Duration};

use contrail_airplay_standin as airplay;
use contrail_cast_standin::{Options, StandIn};
use contrail_core::{
    address::RelayAddress,
    api::HttpRequest,
    identity::Identity,
    message::{Caps, DeviceKind, MediaSource, Mode, Profile},
    net::{Net, TlsOptions, bind, serve_direct},
    receiver::{PlayerOrder, PlayerState, PlayerUpdate, Prompt, Receiver, ReceiverEvent, Settings},
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines},
    process::{Child, ChildStdin, ChildStdout, Command},
    task::JoinSet,
    time::{sleep, timeout},
};

mod relay;

/// More than the program itself has, so that it can say what is wrong.
const PATIENCE: Duration = Duration::from_secs(60);

/// The program, running.
struct Sender {
    process: Child,
    keys: ChildStdin,
    lines: Lines<BufReader<ChildStdout>>,
    said: String,
}

impl Sender {
    fn start(state: &Path, words: &[&str]) -> Self {
        let mut process = Command::new(env!("CARGO_BIN_EXE_contrail-send"))
            .arg("--state")
            .arg(state)
            .args(words)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        Self {
            keys: process.stdin.take().unwrap(),
            lines: BufReader::new(process.stdout.take().unwrap()).lines(),
            process,
            said: String::new(),
        }
    }

    /// Waits for a line with one of these in it.
    async fn says_one(&mut self, words: &[&str]) -> String {
        let wait = async {
            while let Some(line) = self.lines.next_line().await.unwrap() {
                self.said += &format!("{line}\n");
                if words.iter().any(|words| line.contains(words)) {
                    return line;
                }
            }
            panic!("it never said {words:?}, only:\n{}", self.said);
        };
        let line = timeout(PATIENCE, wait).await;
        line.unwrap_or_else(|_| panic!("it has not said {words:?}, only:\n{}", self.said))
    }

    async fn says(&mut self, words: &str) -> String {
        self.says_one(&[words]).await
    }

    async fn hears(&mut self, words: &str) {
        let line = format!("{words}\n");
        self.keys.write_all(line.as_bytes()).await.unwrap();
    }

    async fn ends(mut self) -> bool {
        drop(self.keys);
        while self.lines.next_line().await.unwrap().is_some() {}
        let ended = timeout(PATIENCE, self.process.wait()).await;
        ended.unwrap().unwrap().success()
    }
}

/// A film for the pretend player: a header that says 60 seconds, and no pictures.
fn film(folder: &Path) -> String {
    let mut film = b"\0\0\0\x6cmvhd\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\x01\0\0\0\x3c".to_vec();
    film.extend([0; 64]);
    let path = folder.join("Holiday.mp4");
    std::fs::write(&path, film).unwrap();
    path.display().to_string()
}

/// Everything that a person does with a film, whatever the display speaks.
async fn watch(state: &Path, film: &str, display: &str) {
    let mut sender = Sender::start(state, &["play", film, "--on", display]);
    sender.says("Playing  Holiday  0:00 of 1:00").await;
    sender.hears("pause").await;
    sender.says("Paused").await;
    sender.hears("seek 0:30").await;
    // A real player goes to the nearest picture that stands by itself.
    sender.says_one(&["0:29 of 1:00", "0:30 of 1:00"]).await;
    sender.hears("play").await;
    sender.says("Playing").await;
    sender.hears("volume 35").await;
    sender.says("volume 35").await;
    sender.hears("dance").await;
    sender.says("pause, play, stop").await;
    sender.hears("stop").await;
    sender.says("Nothing is on").await;
    assert!(sender.ends().await);
}

/// The core's receiver in place of a display, with a player that only says what it was told.
struct Room {
    link: String,
    /// What it was told to load.
    urls: Arc<Mutex<Vec<String>>>,
    /// Every number that it showed, while nobody is in there.
    numbers: Arc<Mutex<Vec<String>>>,
    tasks: JoinSet<()>,
}

impl Room {
    /// It is on this network, or at a relay and nowhere else. Somebody is in there, and
    /// says yes to everybody.
    async fn start(name: &str, relay: Option<&str>) -> Self {
        Self::open(name, relay, false).await
    }

    async fn open(name: &str, relay: Option<&str>, is_empty: bool) -> Self {
        let net = Net::new(&TlsOptions::default()).unwrap();
        let listener = bind(0).await.unwrap();
        let address = format!("127.0.0.1:{}", listener.local_addr().unwrap().port());
        let profile = Profile {
            name: name.into(),
            kind: DeviceKind::Tv,
            app: "test/1".into(),
            caps: Caps {
                modes: vec![Mode::Url],
                volume: true,
                ..Caps::default()
            },
        };
        let settings = Settings {
            addresses: relay.map_or_else(|| vec![address], |_| vec![]),
            relay: relay.map(|relay| RelayAddress::parse(relay).unwrap()),
            ..Settings::default()
        };
        let make =
            |now| Receiver::new(Identity::generate(), profile, settings, None, now, 0).unwrap();
        let (receiver, mut events) = net.run_receiver(make, |_| {});
        let link = receiver.with(|receiver, _| receiver.offer().url).await;
        let urls = Arc::new(Mutex::new(Vec::new()));
        let loaded = urls.clone();
        let numbers = Arc::new(Mutex::new(Vec::new()));
        let showed = numbers.clone();
        let mut tasks = JoinSet::new();
        if relay.is_none() {
            let receiver = receiver.clone();
            tasks.spawn(async { drop(serve_direct(listener, receiver).await) });
        }
        tasks.spawn(async move {
            let mut position = 0;
            while let Some(event) = events.recv().await {
                let order = match event {
                    ReceiverEvent::Player(order) => order,
                    ReceiverEvent::Prompt(Prompt { number, .. }) if is_empty => {
                        showed.lock().unwrap().extend(number);
                        continue;
                    }
                    ReceiverEvent::Prompt(Prompt { id, .. }) => {
                        receiver
                            .with(move |receiver, now| receiver.answer(now, id, true, None))
                            .await;
                        continue;
                    }
                    _ => continue,
                };
                let state = match order {
                    PlayerOrder::Load(load) => {
                        if let MediaSource::Url(url) = load.source {
                            loaded.lock().unwrap().push(url);
                        }
                        PlayerState::Playing
                    }
                    PlayerOrder::Play => PlayerState::Playing,
                    PlayerOrder::Pause => PlayerState::Paused,
                    PlayerOrder::Seek { position: to } => {
                        position = to;
                        PlayerState::Paused
                    }
                    _ => continue,
                };
                let update = PlayerUpdate {
                    position: Some(position),
                    duration: Some(60_000),
                    ..PlayerUpdate::new(state)
                };
                receiver
                    .with(move |receiver, now| receiver.player(now, update))
                    .await;
            }
        });
        Self {
            link: link.unwrap().unwrap(),
            urls,
            numbers,
            tasks,
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_known_display_somewhere_else_and_then_nowhere() {
    let folder = tempfile::tempdir().unwrap();
    let film = film(folder.path());
    let relay = relay::start().await;
    let mut cabin = Room::start("Cabin", Some(&relay)).await;
    let run = |words: &'static [&'static str]| run(folder.path(), words);
    let link = "https://example.org/film.mp4";

    let words = ["play", link, "--on", &cabin.link, "--leave"];
    let (worked, said, errors) = self::run(folder.path(), &words).await;
    assert!(worked && said.contains("plays on Cabin"), "{said}{errors}");
    let (_, said, _) = run(&["list"]).await;
    let line = said.lines().find(|line| line.starts_with("Cabin"));
    assert!(
        line.is_some_and(|line| line.ends_with("not seen on this network")),
        "{said}"
    );

    let words = ["play", &film, "--on", "cabin"];
    let (worked, _, errors) = self::run(folder.path(), &words).await;
    assert!(
        !worked && errors.contains("Cabin is not on this network"),
        "{errors}"
    );
    let (worked, said, _) = run(&["check", "--on", "cabin", "--replace"]).await;
    assert!(worked && said.contains("not tried: the display is not on this network"));
    assert!(said.contains("What was tried worked."), "{said}");

    let mut control = Sender::start(folder.path(), &["control", "--on", "cabin"]);
    control.says("Playing").await;
    cabin.tasks.shutdown().await;
    control.says("Getting it back").await;
    let words = &["play", "https://example.org/film.mp4", "--on", "cabin"];
    let (worked, said, errors) = run(words).await;
    assert!(!worked && said.contains("Looking for cabin"), "{said}");
    assert!(errors.contains("Cabin did not answer"), "{errors}");
}

#[tokio::test(flavor = "multi_thread")]
async fn the_same_words_play_a_film_everywhere() {
    let folder = tempfile::tempdir().unwrap();
    let film = film(folder.path());

    let tv = StandIn::start(Options::default()).await.unwrap();
    let address = format!("127.0.0.1:{}", tv.address.port());
    watch(folder.path(), &film, &address).await;

    // Nothing says that this one speaks something else.
    let tv = airplay::StandIn::start(airplay::Options::default())
        .await
        .unwrap();
    let address = format!("127.0.0.1:{}", tv.address.port());
    watch(folder.path(), &film, &address).await;

    let kitchen = Room::start("Kitchen", None).await;
    watch(folder.path(), &film, &kitchen.link).await;
    let urls = kitchen.urls.lock().unwrap().clone();
    assert!(
        urls.len() == 1 && urls[0].starts_with("http://127.0.0.1:"),
        "{urls:?}"
    );
}

/// Another number than this one.
fn another(number: &str) -> &str {
    if number == "11" { "12" } else { "11" }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_wrong_number_can_be_mended_twice() {
    let folder = tempfile::tempdir().unwrap();
    let film = "https://example.org/film.mp4";
    let hall = Room::open("Hall", None, true).await;
    let mut sender = Sender::start(folder.path(), &["play", film, "--on", &hall.link]);
    sender.says("Type the number").await;
    let number = hall.numbers.lock().unwrap()[0].clone();
    sender.hears(another(&number)).await;
    sender.says("That is not the number. Look at").await;
    sender.hears(&number).await;
    sender.says("Playing").await;
    sender.hears("leave").await;
    assert!(sender.ends().await);

    let cellar = Room::open("Cellar", None, true).await;
    let words = ["play", film, "--on", &cellar.link];
    let mut sender = Sender::start(folder.path(), &words);
    sender.says("Type the number").await;
    let number = cellar.numbers.lock().unwrap()[0].clone();
    for _ in 0..2 {
        sender.hears(another(&number)).await;
        sender.says("That is not the number").await;
    }
    sender.hears(another(&number)).await;
    assert!(!sender.ends().await);
    assert_eq!(*cellar.numbers.lock().unwrap(), [number]);
}

#[tokio::test(flavor = "multi_thread")]
async fn an_airplay_device_wants_its_code_once() {
    let folder = tempfile::tempdir().unwrap();
    let film = film(folder.path());
    let options = airplay::Options {
        door: airplay::Door::Code("0417".into()),
        ..airplay::Options::default()
    };
    let tv = airplay::StandIn::start(options).await.unwrap();
    let address = format!("127.0.0.1:{}", tv.address.port());

    let words = ["play", &film, "--on", &address];
    let mut sender = Sender::start(folder.path(), &words);
    sender.says("shows, and press Enter").await;
    sender.hears(&tv.code().unwrap()).await;
    sender.says("Playing  Holiday").await;
    sender.hears("leave").await;
    sender.says("so it stops now").await;
    assert!(sender.ends().await);
    assert_eq!(tv.plays(), None);
    watch(folder.path(), &film, &address).await;

    let mut sender = Sender::start(folder.path(), &[&words[..], &["--leave"]].concat());
    assert!(!sender.process.wait().await.unwrap().success());
}

/// Everything that a real device would be asked, and nothing about whose it is.
#[tokio::test(flavor = "multi_thread")]
async fn the_check_of_an_airplay_device() {
    let folder = tempfile::tempdir().unwrap();
    let tv = airplay::StandIn::start(airplay::Options::default())
        .await
        .unwrap();
    let address = format!("127.0.0.1:{}", tv.address.port());
    let mut sender = Sender::start(folder.path(), &["check", "--on", &address]);
    let about = sender.says("AirPlay").await;
    assert!(
        about.contains("AppleTV14,1, version 980.77.2, features 0x3c177fde4a7fdfd5"),
        "{about}"
    );
    sender.says("a film starts").await;
    sender.says("a live screen").await;
    sender.says("it lasts").await;
    sender.says("Everything worked.").await;
    assert!(!sender.said.contains("FAILED"), "{}", sender.said);
    assert!(!sender.said.contains("127.0.0.1"), "{}", sender.said);
    assert!(sender.ends().await);
    assert!(tv.pictures().len() > 300 && tv.sounds() > 1000);
}

/// A report from somebody else's network is all there will be to go by.
#[tokio::test(flavor = "multi_thread")]
async fn the_check_says_what_came_before_a_failure() {
    let folder = tempfile::tempdir().unwrap();
    let options = airplay::Options {
        door: airplay::Door::Code("0417".into()),
        ..airplay::Options::default()
    };
    let tv = airplay::StandIn::start(options).await.unwrap();
    let address = format!("127.0.0.1:{}", tv.address.port());
    let mut sender = Sender::start(folder.path(), &["check", "--on", &address]);
    sender.hears("1234").await;
    sender.says("FAILED  it answers").await;
    let before = sender.says("before that").await;
    assert!(
        before.contains("GET /info 200, POST /pair-pin-start 200, POST /pair-setup 200"),
        "{before}"
    );
    assert!(!sender.ends().await);
}

/// Runs it to its end, with nobody at the keyboard: whether it worked, and what it said in
/// both ways.
async fn run(state: &Path, words: &[&str]) -> (bool, String, String) {
    let output = Command::new(env!("CARGO_BIN_EXE_contrail-send"))
        .arg("--state")
        .arg(state)
        .args(words)
        .stdin(Stdio::null())
        .output();
    let output = timeout(PATIENCE, output).await.unwrap().unwrap();
    let text = |bytes| String::from_utf8(bytes).unwrap();
    let (said, errors) = (text(output.stdout), text(output.stderr));
    (output.status.success(), said, errors)
}

/// A device can be reached and cannot reach back, which is nobody's fault but this
/// computer's.
#[tokio::test(flavor = "multi_thread")]
async fn a_firewall_on_this_computer_is_named() {
    let folder = tempfile::tempdir().unwrap();
    let film = film(folder.path());
    let tv = StandIn::start(Options {
        is_shut_out: true,
        ..Options::default()
    });
    let tv = tv.await.unwrap();
    let start = |door| {
        airplay::StandIn::start(airplay::Options {
            is_shut_out: true,
            door,
            ..airplay::Options::default()
        })
    };
    let other = start(airplay::Door::Everybody).await.unwrap();
    let old = start(airplay::Door::Open).await.unwrap();
    for port in [tv.address.port(), other.address.port(), old.address.port()] {
        let address = format!("127.0.0.1:{port}");
        let words = ["play", &film, "--on", &address];
        let (worked, _, errors) = run(folder.path(), &words).await;
        assert!(!worked && errors.contains("firewall"), "{errors}");
        assert!(!errors.contains("address"), "{errors}");
    }
    let address = format!("127.0.0.1:{}", tv.address.port());
    let (worked, said, errors) = run(folder.path(), &["check", "--on", &address]).await;
    assert!(!worked && errors.contains("firewall"), "{errors}");
    assert!(
        said.contains("load_failed, and the display never came"),
        "{said}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn another_device_in_the_place_of_a_known_one() {
    let folder = tempfile::tempdir().unwrap();
    let film = film(folder.path());
    let options = airplay::Options {
        door: airplay::Door::Code("0417".into()),
        ..airplay::Options::default()
    };
    let tv = airplay::StandIn::start(options).await.unwrap();
    let port = tv.address.port();
    let address = format!("127.0.0.1:{port}");
    let words = ["play", &film, "--on", &address];
    let mut sender = Sender::start(folder.path(), &words);
    sender.says("shows, and press Enter").await;
    sender.hears("0417").await;
    sender.says("Playing  Holiday").await;
    sender.hears("leave").await;
    assert!(sender.ends().await);

    drop(tv);
    let options = airplay::Options {
        port,
        ..airplay::Options::default()
    };
    // The place is free a moment later.
    let mut other = airplay::StandIn::start(options.clone()).await;
    for _ in 0..50 {
        if other.is_err() {
            sleep(Duration::from_millis(100)).await;
            other = airplay::StandIn::start(options.clone()).await;
        }
    }
    let other = other.unwrap();
    for _ in 0..2 {
        let mut sender = Sender::start(folder.path(), &words);
        sender.says("cannot prove that it is the device").await;
        sender.says("shows, and press Enter").await;
    }
    assert_eq!(other.plays(), None);
    for expected in ["is a new device", "nothing to forget"] {
        let (worked, said, _) = run(folder.path(), &["forget", "--on", &address]).await;
        assert!(worked && said.contains(expected), "{said}");
    }
    watch(folder.path(), &film, &address).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn what_cannot_be_played_is_said_and_not_shown() {
    let folder = tempfile::tempdir().unwrap();
    let tv = StandIn::start(Options::default()).await.unwrap();
    let address = format!("127.0.0.1:{}", tv.address.port());
    let run = async |words: &[&str]| {
        let (worked, _, words) = run(folder.path(), words).await;
        (worked, words)
    };
    let text = folder.path().join("letter.mp4");
    std::fs::write(&text, "Dear reader,").unwrap();
    let text = text.display().to_string();
    let missing = "http://127.0.0.1:9/film.mp4";
    let (worked, words) = run(&["play", missing, "--on", &address]).await;
    assert!(!worked && words.contains("could not open that"), "{words}");
    // Before anybody is asked for a code, or looked for.
    let (worked, words) = run(&["play", "/nowhere.mp4", "--on", "nobody"]).await;
    assert!(!worked && words.contains("not a file"), "{words}");
    let (worked, words) = run(&["play", &text, "--on", &address]).await;
    assert!(!worked && words.contains("MP4 videos"), "{words}");
    let (worked, words) = run(&["play", missing, "--on", "127.0.0.1:9"]).await;
    assert!(!worked && words.contains("did not answer"), "{words}");
    let mut control = Sender::start(folder.path(), &["control", "--on", &address]);
    control.says("Nothing is on").await;
    control.hears("pause").await;
    control.says(&format!("Nothing is on {address}.")).await;
    sleep(Duration::from_millis(100)).await;
    assert_eq!(tv.showing(), "home screen");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_real_display_and_pretend_ones_in_one_list() {
    let Some(program) = std::env::var_os("CONTRAIL_RECEIVER") else {
        eprintln!("NOT RUN: CONTRAIL_RECEIVER does not name a receiver");
        return;
    };
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("Holiday.mp4");
    let made = Command::new("ffmpeg")
        .args(["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=640x360"])
        .args(["-f", "lavfi", "-i", "sine", "-t", "60", "-c:v", "libx264"])
        .args([
            "-preset",
            "ultrafast",
            "-g",
            "25",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
        ])
        .arg(&path)
        .status()
        .await;
    assert!(made.unwrap().success(), "ffmpeg makes a film");
    let film = path.display().to_string();

    let mut tv = StandIn::start(Options::default()).await.unwrap();
    tv.announce("Living room").unwrap();
    let mut other = airplay::StandIn::start(airplay::Options::default())
        .await
        .unwrap();
    other.announce("Studio").unwrap();
    // It has to be asked what it is.
    let mut terse = airplay::StandIn::start(airplay::Options {
        is_terse: true,
        ..airplay::Options::default()
    })
    .await
    .unwrap();
    terse.announce("Attic").unwrap();
    let listener = std::net::TcpListener::bind("0.0.0.0:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    drop(listener);
    // The way through a relay is there sooner than the news of who is on this network, and
    // a file cannot take it.
    let relay = relay::start().await;
    let config = folder.path().join("receiver.toml");
    let settings = format!("name = \"Kitchen\"\nrelay = \"{relay}\"\n");
    std::fs::write(&config, format!("port = {port}\n{settings}")).unwrap();
    let arguments = |command: &mut Command| {
        command.arg("--config").arg(&config);
        command.arg("--state").arg(folder.path().join("receiver"));
    };
    let mut receiver = Command::new(&program);
    arguments(&mut receiver);
    let receiver = receiver
        .args(["--display", "headless"])
        .kill_on_drop(true)
        .spawn();
    let _receiver = receiver.unwrap();
    sleep(Duration::from_secs(3)).await;
    let mut key = Command::new(&program);
    arguments(&mut key);
    let key = key.arg("key").output().await.unwrap().stdout;
    let net = Net::new(&TlsOptions::default()).unwrap();
    let ask = HttpRequest {
        id: 0,
        method: "GET".into(),
        url: format!("http://127.0.0.1:{port}/v1/status"),
        bearer: Some(String::from_utf8(key).unwrap().trim().to_owned()),
        body: None,
    };
    // What a person would read on the display.
    let read = async |name: &str| {
        let status = net.http(&ask).await.unwrap().body;
        let status = String::from_utf8_lossy(&status).into_owned();
        let rest = status.split(&format!("\"{name}\":\"")).nth(1);
        let rest = rest.unwrap_or_else(|| panic!("no {name} in {status}"));
        rest.split('"').next().unwrap().to_owned()
    };

    let state = folder.path().join("sender");
    let mut list = Sender::start(&state, &["list"]);
    let attic = list.says("Attic").await;
    assert!(
        attic.contains("AirPlay") && attic.contains("live pictures"),
        "{attic}"
    );
    let first = list.says("Kitchen").await;
    assert!(
        first.contains("Contrail") && first.contains("needs its code"),
        "{first}"
    );
    let second = list.says("Living room").await;
    assert!(second.contains("Google Cast"), "{second}");

    let third = list.says("Studio").await;
    assert!(third.contains("AirPlay"), "{third}");

    watch(&state, &film, "living").await;
    watch(&state, &film, "studio").await;
    let (worked, said, errors) = run(&state, &["play", &film, "--on", "kitchen"]).await;
    assert!(
        !worked && errors.contains("Add it with --code."),
        "{errors}"
    );
    assert!(said.contains("Type the code Kitchen shows:"), "{said}");
    // The code and the number once, and never again.
    let words = ["play", &film, "--on", "kitchen", "--code"];
    let code = read("code").await;
    let mut sender = Sender::start(&state, &[&words[..], &[&code]].concat());
    sender.says("Type the number Kitchen shows").await;
    sender.hears(&read("number").await).await;
    sender.says("Playing  Holiday").await;
    sender.hears("leave").await;
    assert!(sender.ends().await);
    watch(&state, &film, "kitchen").await;
    watch(&state, &film, &read("url").await).await;
    let mut check = Sender::start(&state, &["check", "--on", "kitchen"]);
    check.says("a film starts").await;
    check.says("What was tried worked.").await;
    assert!(check.ends().await);
}
