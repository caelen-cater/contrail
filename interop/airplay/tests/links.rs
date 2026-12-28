//! The whole backend, in a hub, against a pretend device on this machine.
#![allow(clippy::unwrap_used)]

use std::{
    net::SocketAddr,
    sync::{Arc, Mutex},
    time::Duration,
};

use contrail_airplay_standin::{Door, Options, StandIn};
use contrail_core::{
    backend::{
        BackendError, BackendEvent, Cast, Command, Connection, ConnectionState, DeviceKey, Hub,
        Playback, contrail,
    },
    identity::Identity,
    message::{ErrorCode, PlaybackState},
    net::{HubHandle, HubUpdate, Net, TlsOptions},
};
use contrail_interop_airplay::{AirPlayIo, CHANGED, Change, Pairing, airplay};
use contrail_testkit::profile;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt, copy_bidirectional},
    net::{TcpListener, TcpStream},
    sync::mpsc::UnboundedReceiver,
    time::{Instant, sleep, timeout},
};

const PATIENCE: Duration = Duration::from_secs(20);

/// An app that knows nothing but the hub.
struct App {
    hub: HubHandle,
    updates: UnboundedReceiver<HubUpdate>,
    io: AirPlayIo,
    changes: UnboundedReceiver<Change>,
    /// The last thing that the device was showing.
    shown: Option<Playback>,
}

impl App {
    fn new(pairings: Vec<Pairing>) -> Self {
        let (backend, contrail_io) = contrail(Identity::generate(), profile("laptop"), vec![]);
        let (others, io, changes) = airplay("Laptop", pairings);
        let mut hub = Hub::new();
        hub.add(backend);
        hub.add(others);
        let net = Net::new(&TlsOptions::default()).unwrap();
        let (hub, updates) = net.run_hub(hub, contrail_io);
        Self {
            hub,
            updates,
            io,
            changes,
            shown: None,
        }
    }

    async fn next<T>(&mut self, mut fits: impl FnMut(&BackendEvent) -> Option<T>) -> T {
        let wait = async {
            loop {
                if let HubUpdate::Event(event) = self.updates.recv().await.unwrap() {
                    if let BackendEvent::Playback(_, playback) = &event {
                        self.shown = Some(playback.clone());
                    }
                    if let Some(found) = fits(&event) {
                        return found;
                    }
                }
            }
        };
        let found = timeout(PATIENCE, wait).await;
        found.unwrap_or_else(|_| panic!("it did not happen. The last was {:?}", self.shown))
    }

    async fn state(&mut self, state: PlaybackState) -> Playback {
        self.next(|event| match event {
            BackendEvent::Playback(_, playback) if playback.state == state => {
                Some(playback.clone())
            }
            _ => None,
        })
        .await
    }

    async fn refusal(&mut self) -> BackendError {
        self.next(|event| match event {
            BackendEvent::Refused(_, error) => Some(error.clone()),
            _ => None,
        })
        .await
    }

    async fn connection(&mut self, state: ConnectionState) {
        self.next(|event| match event {
            BackendEvent::Connection(_, found) if *found == state => Some(()),
            _ => None,
        })
        .await;
    }

    fn add(&self, port: u16) -> DeviceKey {
        let address = SocketAddr::from(([127, 0, 0, 1], port));
        self.io.add("Pretend TV", address)
    }

    async fn connect(&mut self, device: &StandIn, code: Option<&'static str>) -> Connection {
        self.connect_to(device.address.port(), code).await
    }

    async fn connect_to(&mut self, port: u16, code: Option<&'static str>) -> Connection {
        let key = self.add(port);
        self.hub
            .with(move |hub, now| hub.connect(now, &key, code))
            .await
            .unwrap()
            .unwrap()
    }

    /// What becomes of a connection that has just been asked for.
    async fn first_state(&mut self) -> ConnectionState {
        self.next(|event| match event {
            BackendEvent::Connection(_, ConnectionState::Connecting) => None,
            BackendEvent::Connection(_, state) => Some(state.clone()),
            _ => None,
        })
        .await
    }

    async fn leave(&mut self, connection: Connection) {
        self.hub
            .with(move |hub, now| hub.disconnect(now, &connection))
            .await;
    }

    async fn reach(&mut self, device: &StandIn) -> Connection {
        let connection = self.connect(device, None).await;
        self.connection(ConnectionState::Ready).await;
        connection
    }

    async fn ask(&mut self, on: &Connection, command: Command) -> Result<(), BackendError> {
        let on = on.clone();
        let sent = self
            .hub
            .with(move |hub, now| hub.command(now, &on, command));
        sent.await.unwrap()
    }

    async fn play(&mut self, on: &Connection, url: &str, start_at: u64, replace: bool) {
        let cast = Cast::Url {
            url: url.into(),
            mime: None,
            title: Some("Film".into()),
            poster: None,
            start_at,
        };
        self.ask(on, Command::Cast { cast, replace }).await.unwrap();
    }
}

/// Serves an MP4 file with a header and no film: the pretend player reads only how long
/// it says it is.
async fn film(seconds: u32) -> String {
    let mut film = b"\0\0\0\x6cmvhd\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\x01".to_vec();
    film.extend(seconds.to_be_bytes());
    serve("film.mp4", film).await
}

/// The same from a server that thinks about it first.
async fn slow(seconds: u32) -> String {
    let fast = film(seconds).await;
    let address = fast.split('/').nth(2).unwrap().to_owned();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/film.mp4", listener.local_addr().unwrap());
    tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        sleep(Duration::from_millis(1_500)).await;
        let mut film = TcpStream::connect(address).await.unwrap();
        let _ = copy_bidirectional(&mut stream, &mut film).await;
    });
    url
}

async fn serve(name: &str, body: Vec<u8>) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/{name}", listener.local_addr().unwrap());
    let path = format!("GET /{name} ");
    tokio::spawn(async move {
        loop {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut request = [0; 1024];
            let length = stream.read(&mut request).await.unwrap();
            let status = if request[..length].starts_with(path.as_bytes()) {
                "200 OK"
            } else {
                "404 Not Found"
            };
            let head = format!("HTTP/1.1 {status}\r\nConnection: close\r\n\r\n");
            stream.write_all(head.as_bytes()).await.unwrap();
            stream.write_all(&body).await.unwrap();
        }
    });
    url
}

async fn tv(door: Door, has_queue: bool) -> StandIn {
    let options = Options {
        door,
        has_queue,
        ..Options::default()
    };
    StandIn::start(options).await.unwrap()
}

/// What somebody between an app and its device does when the two prove who they are.
#[derive(Clone, Copy, Debug)]
enum Mischief {
    Nothing,
    /// Closes the connection, this many times.
    HangsUp(u32),
    SaysNotNow,
    /// Says something more in the name of the device, right behind its last word.
    AddsAnAnswer,
}

struct Middle {
    port: u16,
    does: Arc<Mutex<(u16, Mischief)>>,
}

impl Middle {
    async fn new(device: &StandIn) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let start = (device.address.port(), Mischief::Nothing);
        let does = Arc::new(Mutex::new(start));
        let shared = does.clone();
        tokio::spawn(async move {
            while let Ok((app, _)) = listener.accept().await {
                tokio::spawn(pass_on(app, shared.clone()));
            }
        });
        Self { port, does }
    }

    fn leads_to(&self, device: &StandIn) {
        self.does.lock().unwrap().0 = device.address.port();
    }

    fn does(&self, what: Mischief) {
        self.does.lock().unwrap().1 = what;
    }
}

async fn pass_on(mut app: TcpStream, does: Arc<Mutex<(u16, Mischief)>>) {
    let port = does.lock().unwrap().0;
    let mut device = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    let (mut asked, mut said) = (vec![0; 65_536], vec![0; 65_536]);
    let mut proofs = 0;
    loop {
        // Both ends say one thing at a time, and all of it at once.
        tokio::select! {
            length = app.read(&mut asked) => {
                let Ok(length @ 1..) = length else { return };
                if asked[..length].windows(12).any(|part| part == b"/pair-verify") {
                    proofs += 1;
                    let is_hung_up = match &mut does.lock().unwrap().1 {
                        Mischief::HangsUp(times @ 1..) => {
                            *times -= 1;
                            true
                        }
                        _ => false,
                    };
                    if is_hung_up {
                        return;
                    }
                }
                let _ = device.write_all(&asked[..length]).await;
            }
            length = device.read(&mut said) => {
                let Ok(length @ 1..) = length else { return };
                let mischief = does.lock().unwrap().1;
                let mut said = said[..length].to_vec();
                match mischief {
                    Mischief::SaysNotNow if proofs == 1 => {
                        said = b"RTSP/1.0 503 Service Unavailable\r\nContent-Length: 0\r\n\r\n".to_vec();
                    }
                    Mischief::AddsAnAnswer if proofs == 2 => {
                        proofs = 0;
                        said.extend(b"RTSP/1.0 200 OK\r\nContent-Length: 0\r\n\r\n");
                    }
                    _ => {}
                }
                let _ = app.write_all(&said).await;
            }
        }
    }
}

/// A device that has shown its code, somebody between it and the app, and the app.
async fn paired() -> (StandIn, Middle, App) {
    let tv = tv(Door::Code("0417".into()), true).await;
    let middle = Middle::new(&tv).await;
    let mut app = App::new(vec![]);
    let connection = app.connect_to(middle.port, None).await;
    type_code(&mut app, &connection, "0417").await;
    app.connection(ConnectionState::Ready).await;
    assert!(matches!(app.changes.recv().await, Some(Change::Save(_))));
    (tv, middle, app)
}

fn names(device: &StandIn) -> Vec<String> {
    device.heard().into_iter().map(|(name, _)| name).collect()
}

/// The same for every door and for both ways to be asked.
async fn a_film_from_its_start_to_its_end(tv: &StandIn) {
    let mut app = App::new(vec![]);
    let connection = app.reach(tv).await;
    let idle = app.state(PlaybackState::Idle).await;
    assert_eq!((idle.volume.level, idle.volume.muted), (67, false));
    let on = connection.clone();
    let direct = app.hub.with(move |hub, _| hub.direct_address(&on)).await;
    assert_eq!(direct, Some(Some([127, 0, 0, 1].into())));

    let url = film(60).await;
    app.play(&connection, &url, 5_000, false).await;
    let loading = app.state(PlaybackState::Loading).await;
    assert_eq!(
        (loading.own, loading.title.as_deref()),
        (true, Some("Film"))
    );
    let playing = app.state(PlaybackState::Playing).await;
    assert_eq!((playing.duration, playing.seekable), (Some(60_000), true));
    assert!((5_000..7_000).contains(&playing.position), "{playing:?}");
    assert_eq!(tv.plays().as_deref(), Some(&*url));

    app.ask(&connection, Command::Pause).await.unwrap();
    app.state(PlaybackState::Paused).await;
    app.ask(&connection, Command::Seek(40_500)).await.unwrap();
    let paused = app.state(PlaybackState::Paused).await;
    assert_eq!(paused.position, 40_500);
    app.ask(&connection, Command::Play).await.unwrap();
    app.state(PlaybackState::Playing).await;

    for (level, muted, decibels) in [(Some(20), None, -24.0), (None, Some(true), -144.0)] {
        let volume = Command::Volume { level, muted };
        app.ask(&connection, volume).await.unwrap();
        let volume = app.state(PlaybackState::Playing).await.volume;
        assert_eq!((volume.level, volume.muted), (20, muted.is_some()));
        assert_eq!(tv.volume(), decibels);
    }

    app.ask(&connection, Command::Seek(58_500)).await.unwrap();
    app.state(PlaybackState::Ended).await;
    let ended = Instant::now();
    let idle = app.state(PlaybackState::Idle).await;
    assert!(!idle.own && ended.elapsed() >= Duration::from_millis(2_500));
    assert_eq!(names(tv).last().map(String::as_str), Some("TEARDOWN"));

    // And another one, after the device has been left alone.
    app.play(&connection, &url, 0, false).await;
    app.state(PlaybackState::Playing).await;
    app.ask(&connection, Command::Stop).await.unwrap();
    app.state(PlaybackState::Idle).await;
    assert_eq!(tv.plays(), None);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_film_by_commands() {
    let tv = tv(Door::Everybody, true).await;
    a_film_from_its_start_to_its_end(&tv).await;
    assert!(!names(&tv).iter().any(|name| name.contains("/play")));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_film_the_older_way() {
    let tv = tv(Door::Everybody, false).await;
    a_film_from_its_start_to_its_end(&tv).await;
    assert!(names(&tv).iter().any(|name| name == "POST /play"));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_film_on_a_device_without_pairing() {
    let tv = tv(Door::Open, false).await;
    a_film_from_its_start_to_its_end(&tv).await;
    assert!(!names(&tv).iter().any(|name| name.contains("pair")));
}

async fn type_code(app: &mut App, connection: &Connection, code: &str) {
    app.connection(ConnectionState::WaitingForApproval { number: true })
        .await;
    let code = Command::ApprovalNumber(code.into());
    app.ask(connection, code).await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_code_is_typed_once() {
    let tv = tv(Door::Code("0417".into()), true).await;
    let mut app = App::new(vec![]);
    let connection = app.connect(&tv, None).await;
    app.connection(ConnectionState::WaitingForApproval { number: true })
        .await;
    assert_eq!(tv.code().as_deref(), Some("0417"));
    // What is asked for in the meantime waits.
    let url = film(60).await;
    app.play(&connection, &url, 0, false).await;
    let code = Command::ApprovalNumber("0417 ".into());
    app.ask(&connection, code).await.unwrap();
    app.connection(ConnectionState::Ready).await;
    app.state(PlaybackState::Playing).await;
    let Some(Change::Save(pairing)) = app.changes.recv().await else {
        panic!("there is nothing to keep");
    };
    drop(app);

    let mut pairing = Pairing::from_bytes(&pairing.to_bytes()).unwrap();
    // Its name can change. Its key says which one it is.
    pairing.device = "another name".into();
    let mut app = App::new(vec![pairing]);
    let before = names(&tv).len();
    app.reach(&tv).await;
    assert!(!names(&tv)[before..].contains(&"POST /pair-pin-start".to_owned()));
    assert_eq!(tv.code(), None);

    // After a reset it is another device, and nothing less than a code will do.
    tv.forget_everybody();
    let connection = app.connect(&tv, None).await;
    type_code(&mut app, &connection, "0417").await;
    app.connection(ConnectionState::Ready).await;
    assert!(matches!(app.changes.recv().await, Some(Change::Save(_))));
    assert!(app.changes.try_recv().is_err());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_device_that_has_forgotten_this_computer_asks_again() {
    let (tv, middle, mut app) = paired().await;
    tv.forget_guests();
    // Until somebody types the code, everything is as it was.
    let connection = app.connect_to(middle.port, None).await;
    type_code(&mut app, &connection, "1234").await;
    app.connection(ConnectionState::Ended(BackendError::Code))
        .await;
    assert!(app.changes.try_recv().is_err());
    let connection = app.connect_to(middle.port, None).await;
    type_code(&mut app, &connection, "0417").await;
    app.connection(ConnectionState::Ready).await;
    assert!(matches!(app.changes.recv().await, Some(Change::Save(_))));
    assert!(app.changes.try_recv().is_err());
}

/// One that says it takes everybody would otherwise get in where the first one was.
#[tokio::test(flavor = "multi_thread")]
async fn another_device_does_not_get_in_under_a_known_name() {
    let (_tv, middle, mut app) = paired().await;
    let imposters = [tv(Door::Everybody, true).await, tv(Door::Open, false).await];
    for imposter in &imposters {
        middle.leads_to(imposter);
        for _ in 0..3 {
            let connection = app.connect_to(middle.port, None).await;
            let state = app.first_state().await;
            assert_ne!(state, ConnectionState::Ready);
            assert!(app.changes.try_recv().is_err());
            app.leave(connection).await;
        }
        assert_eq!(imposter.plays(), None);
        assert_eq!(imposter.pictures(), []);
    }
    // One that knows nothing of codes cannot be the one that showed one.
    let changed = BackendError::Other(CHANGED.to_owned());
    app.connect_to(middle.port, None).await;
    assert_eq!(app.first_state().await, ConnectionState::Ended(changed));

    // Unless the person says so.
    middle.leads_to(&imposters[0]);
    let key = app.add(middle.port);
    assert!(app.io.knows(&key));
    app.io.forget(&key);
    assert!(!app.io.knows(&key));
    assert!(matches!(app.changes.recv().await, Some(Change::Forget(_))));
    app.connect_to(middle.port, None).await;
    assert_eq!(app.first_state().await, ConnectionState::Ready);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_bad_network_costs_nobody_their_code() {
    let (_tv, middle, mut app) = paired().await;
    middle.does(Mischief::HangsUp(1));
    app.connect_to(middle.port, None).await;
    assert_eq!(app.first_state().await, ConnectionState::Ready);

    middle.does(Mischief::HangsUp(99));
    let connection = app.connect_to(middle.port, None).await;
    let code = ConnectionState::WaitingForApproval { number: true };
    assert_eq!(app.first_state().await, code);
    app.leave(connection).await;

    middle.does(Mischief::SaysNotNow);
    app.connect_to(middle.port, None).await;
    let not_now = BackendError::Other("it answered with 503".into());
    assert_eq!(app.first_state().await, ConnectionState::Ended(not_now));

    middle.does(Mischief::Nothing);
    app.connect_to(middle.port, None).await;
    assert_eq!(app.first_state().await, ConnectionState::Ready);
    assert!(app.changes.try_recv().is_err());
}

/// An answer in plain text that arrives together with the last one before encryption would
/// be taken for the answer to the first question after it.
#[tokio::test(flavor = "multi_thread")]
async fn nobody_in_between_can_answer_for_a_device() {
    let (tv, middle, mut app) = paired().await;
    middle.does(Mischief::AddsAnAnswer);
    let connection = app.connect_to(middle.port, None).await;
    assert_ne!(app.first_state().await, ConnectionState::Ready);
    app.leave(connection).await;
    middle.does(Mischief::Nothing);
    let connection = app.connect_to(middle.port, None).await;
    assert_eq!(app.first_state().await, ConnectionState::Ready);
    let url = film(60).await;
    app.play(&connection, &url, 0, false).await;
    app.state(PlaybackState::Playing).await;
    assert_eq!(tv.plays().as_deref(), Some(&*url));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_wrong_code_is_no_way_in() {
    let tv = tv(Door::Code("0417".into()), true).await;
    let mut app = App::new(vec![]);
    let connection = app.connect(&tv, None).await;
    type_code(&mut app, &connection, "1234").await;
    app.connection(ConnectionState::Ended(BackendError::Code))
        .await;
    assert!(app.changes.try_recv().is_err());
}

/// Some say that they take everybody, and then do not.
#[tokio::test(flavor = "multi_thread")]
async fn a_device_that_wants_a_code_after_all() {
    let options = Options {
        door: Door::Code("0417".into()),
        says_so: false,
        ..Options::default()
    };
    let tv = StandIn::start(options).await.unwrap();
    let mut app = App::new(vec![]);
    let connection = app.connect(&tv, None).await;
    type_code(&mut app, &connection, "0417").await;
    app.connection(ConnectionState::Ready).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_password_takes_the_place_of_a_code() {
    let tv = tv(Door::Password("open sesame".into()), true).await;
    let mut app = App::new(vec![]);
    app.connect(&tv, None).await;
    app.connection(ConnectionState::Ended(BackendError::Code))
        .await;
    app.connect(&tv, Some("open sesame")).await;
    app.connection(ConnectionState::Ready).await;
    // It is known from here on, and the password no longer needed.
    app.connect(&tv, None).await;
    app.connection(ConnectionState::Ready).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn one_film_replaces_another() {
    let tv = tv(Door::Everybody, true).await;
    let mut app = App::new(vec![]);
    let connection = app.reach(&tv).await;
    let (first, second) = (film(60).await, film(70).await);
    app.play(&connection, &first, 0, false).await;
    app.state(PlaybackState::Playing).await;
    // It is this one's own, so nobody has to be asked.
    app.play(&connection, &second, 0, false).await;
    app.state(PlaybackState::Loading).await;
    let playing = app.state(PlaybackState::Playing).await;
    assert_eq!(playing.duration, Some(70_000));
    assert_eq!(tv.plays().as_deref(), Some(&*second));

    let mut other = App::new(vec![]);
    let theirs = other.reach(&tv).await;
    other.play(&theirs, &first, 0, false).await;
    assert_eq!(other.refusal().await, BackendError::Busy { by: None });
    assert_eq!(tv.plays().as_deref(), Some(&*second));
}

#[tokio::test(flavor = "multi_thread")]
async fn the_device_has_the_last_word() {
    let tv = tv(Door::Everybody, true).await;
    let mut app = App::new(vec![]);
    let connection = app.reach(&tv).await;
    app.state(PlaybackState::Idle).await;
    let url = film(60).await;
    app.play(&connection, &url, 0, false).await;
    app.state(PlaybackState::Playing).await;
    tv.stop_film();
    assert!(!app.state(PlaybackState::Idle).await.own);

    app.play(&connection, &url, 0, false).await;
    app.state(PlaybackState::Playing).await;
    tv.throw_out();
    assert!(!app.state(PlaybackState::Idle).await.own);

    // It is still there.
    app.play(&connection, &url, 0, false).await;
    app.state(PlaybackState::Playing).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn what_is_asked_for_too_early_is_not_forgotten() {
    let tv = tv(Door::Everybody, true).await;
    let mut app = App::new(vec![]);
    let connection = app.reach(&tv).await;
    let url = slow(60).await;
    app.play(&connection, &url, 0, false).await;
    app.ask(&connection, Command::Seek(30_000)).await.unwrap();
    app.ask(&connection, Command::Pause).await.unwrap();
    let paused = app.state(PlaybackState::Paused).await;
    assert!((30_000..32_000).contains(&paused.position), "{paused:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_film_that_is_none_says_why() {
    let tv = tv(Door::Everybody, true).await;
    let mut app = App::new(vec![]);
    let connection = app.reach(&tv).await;
    let page = serve("page.mp4", b"<html>".to_vec()).await;
    for (url, code) in [
        (page.clone(), ErrorCode::Format),
        (page.replace("page", "other"), ErrorCode::LoadFailed),
    ] {
        app.play(&connection, &url, 0, false).await;
        let failed = app.state(PlaybackState::Error).await;
        assert_eq!((failed.own, failed.error), (true, Some(code)));
    }
    app.ask(&connection, Command::Stop).await.unwrap();
    app.state(PlaybackState::Idle).await;

    app.play(&connection, "file:///etc/passwd", 0, false).await;
    assert_eq!(app.refusal().await, BackendError::NotSupported);
    app.ask(&connection, Command::Pause).await.unwrap();
    assert_eq!(app.refusal().await, BackendError::NotSupported);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_device_that_is_gone_is_gone() {
    let mut app = App::new(vec![]);
    let gone = {
        let tv = tv(Door::Everybody, true).await;
        app.connect(&tv, None).await;
        app.connection(ConnectionState::Ready).await;
        tv.address
    };
    sleep(Duration::from_millis(100)).await;
    let key = app.io.add("Gone", ([127, 0, 0, 1], gone.port()).into());
    let connected = app
        .hub
        .with(move |hub, now| hub.connect(now, &key, None))
        .await;
    assert!(connected.unwrap().is_ok());
    app.connection(ConnectionState::Ended(BackendError::Unreachable))
        .await;

    let tv = tv(Door::Everybody, true).await;
    let connection = app.reach(&tv).await;
    let url = film(60).await;
    app.play(&connection, &url, 0, false).await;
    app.state(PlaybackState::Playing).await;
    tv.is_silent(true);
    app.connection(ConnectionState::Ended(BackendError::Unreachable))
        .await;
}

/// Without this, a film would go on until the device misses its sender.
#[tokio::test(flavor = "multi_thread")]
async fn leaving_ends_the_film_at_once() {
    let tv = tv(Door::Everybody, true).await;
    let mut app = App::new(vec![]);
    let connection = app.reach(&tv).await;
    let url = film(60).await;
    app.play(&connection, &url, 0, false).await;
    app.state(PlaybackState::Playing).await;
    let on = connection.clone();
    app.hub.with(move |hub, now| hub.disconnect(now, &on)).await;
    let said_goodbye = async {
        while names(&tv).last().map(String::as_str) != Some("TEARDOWN") {
            sleep(Duration::from_millis(20)).await;
        }
    };
    timeout(Duration::from_secs(5), said_goodbye).await.unwrap();
}

/// Real pictures and sound, which arrive as they were sent.
#[cfg(feature = "mirror")]
mod live {
    use contrail_airplay_standin::Picture;
    use contrail_interop_airplay::{Frame, MirrorEvent, MirrorOffer};

    use super::*;

    /// The pictures of a clip that has a delimiter in front of each.
    fn clip() -> Vec<(bool, Vec<u8>)> {
        const START: &[u8] = &[0, 0, 0, 1, 9];
        let file = include_bytes!("../../send/assets/screen.h264");
        let starts = file.windows(START.len()).zip(0..);
        let starts = starts.filter(|(bytes, _)| *bytes == START);
        let starts: Vec<usize> = starts.map(|(_, at)| at).chain([file.len()]).collect();
        let pictures = starts.windows(2).map(|ends| {
            let data = &file[ends[0]..ends[1]];
            let is_key = |part: &[u8]| part[..3] == [0, 0, 1] && part[3] & 0x1f == 5;
            (data.windows(4).any(is_key), data.to_vec())
        });
        pictures.collect()
    }

    async fn show(door: Door) {
        let tv = tv(door.clone(), true).await;
        let mut app = App::new(vec![]);
        let connection = app.connect(&tv, None).await;
        if let Door::Code(code) = &door {
            type_code(&mut app, &connection, code).await;
        }
        app.connection(ConnectionState::Ready).await;
        let what = MirrorOffer {
            width: 1280,
            height: 720,
            fps: 30,
            sound: true,
        };
        let (frames, mut events) = app.io.mirror(&connection, what).unwrap();
        let cast = Cast::Mirror {
            title: Some("Screen".into()),
        };
        let cast = Command::Cast {
            cast,
            replace: false,
        };
        app.ask(&connection, cast).await.unwrap();
        app.state(PlaybackState::Connecting).await;
        let playing = app.state(PlaybackState::Playing).await;
        assert_eq!((playing.own, playing.seekable), (true, false));
        let ready = timeout(PATIENCE, events.recv()).await.unwrap();
        assert_eq!(ready, Some(MirrorEvent::Ready));

        let clip = clip();
        let start = Instant::now();
        let silence = vec![0_i16; 2 * 44_100 / 30];
        for (number, (is_key, data)) in clip.iter().cycle().take(60).enumerate() {
            let time = Duration::from_secs(1) * number as u32 / 30;
            tokio::time::sleep_until(start + time).await;
            let frame = Frame {
                data: data.clone(),
                is_key: *is_key,
                time,
            };
            assert!(frames.picture(frame) && frames.sound(&silence, time));
        }
        sleep(Duration::from_millis(300)).await;
        let shown = tv.pictures();
        let Picture::Decoder(decoder) = &shown[0] else {
            panic!("the first is {:?}", shown[0]);
        };
        assert_eq!(decoder[0], 1);
        let shown: Vec<_> = shown
            .iter()
            .filter_map(|picture| match picture {
                Picture::Frame { is_key, data, time } => Some((*is_key, data, *time)),
                Picture::Decoder(_) => None,
            })
            .collect();
        assert!(shown.len() >= 50, "{} of 60", shown.len());
        assert!(shown[0].0, "it starts with a picture that stands by itself");
        assert!(shown.windows(2).all(|two| two[0].2 < two[1].2));
        // The last part of what was sent is in it, byte for byte.
        let sent = &clip[0].1;
        let last = sent.windows(3).rposition(|part| part == [0, 0, 1]);
        let last = &sent[last.unwrap() + 3..];
        assert!(shown[0].1.ends_with(last));
        assert!(tv.sounds() > 100, "{} packets of sound", tv.sounds());

        // The last frame ends it.
        drop(frames);
        let idle = app.state(PlaybackState::Idle).await;
        assert!(!idle.own);
        assert_eq!(names(&tv).last().map(String::as_str), Some("TEARDOWN"));

        // And the device is free for a film.
        let url = film(60).await;
        app.play(&connection, &url, 0, false).await;
        app.state(PlaybackState::Playing).await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_live_screen_after_a_code() {
        show(Door::Code("0417".into())).await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_live_screen_for_everybody() {
        show(Door::Everybody).await;
    }
}
