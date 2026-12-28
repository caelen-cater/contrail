//! The whole backend, in a hub, against a pretend device on this machine.
#![allow(clippy::unwrap_used)]

use std::{net::SocketAddr, time::Duration};

use contrail_cast_standin::{Options, StandIn};
use contrail_core::{
    backend::{
        BackendError, BackendEvent, Cast, Command, Connection, ConnectionState, DeviceKey, Hub,
        Playback, contrail,
    },
    identity::Identity,
    message::{ErrorCode, PlaybackState},
    net::{HubHandle, HubUpdate, Net, TlsOptions},
};
use contrail_interop_cast::{CastIo, google_cast};
use contrail_testkit::profile;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
    sync::mpsc::UnboundedReceiver,
    time::{Instant, sleep, timeout},
};

const PATIENCE: Duration = Duration::from_secs(20);

/// An app that knows nothing but the hub.
struct App {
    hub: HubHandle,
    updates: UnboundedReceiver<HubUpdate>,
    io: CastIo,
    /// The last thing that the device was showing.
    shown: Option<Playback>,
}

impl App {
    fn new() -> Self {
        let (backend, contrail_io) = contrail(Identity::generate(), profile("laptop"), vec![]);
        let (cast, io) = google_cast();
        let mut hub = Hub::new();
        hub.add(backend);
        hub.add(cast);
        let net = Net::new(&TlsOptions::default()).unwrap();
        let (hub, updates) = net.run_hub(hub, contrail_io);
        Self {
            hub,
            updates,
            io,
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

    async fn connect(&mut self, device: &DeviceKey) -> Connection {
        let device = device.clone();
        self.hub
            .with(move |hub, now| hub.connect(now, &device, None))
            .await
            .unwrap()
            .unwrap()
    }

    /// Finds the device by its address, and connects to it.
    async fn reach(&mut self, device: &StandIn) -> Connection {
        let address = SocketAddr::from(([127, 0, 0, 1], device.address.port()));
        let key = self.io.add("Pretend TV", address);
        let connection = self.connect(&key).await;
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

    async fn play(&mut self, on: &Connection, url: &str, title: &str, replace: bool) {
        let cast = Cast::Url {
            url: url.into(),
            mime: None,
            title: Some(title.into()),
            poster: None,
            start_at: 0,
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

#[tokio::test(flavor = "multi_thread")]
async fn a_film_from_its_start_to_its_end() {
    let tv = StandIn::start(Options::default()).await.unwrap();
    let mut app = App::new();
    let connection = app.reach(&tv).await;
    let idle = app.state(PlaybackState::Idle).await;
    assert_eq!((idle.volume.level, idle.volume.muted), (50, false));
    let on = connection.clone();
    let direct = app.hub.with(move |hub, _| hub.direct_address(&on)).await;
    assert_eq!(direct, Some(Some([127, 0, 0, 1].into())));

    let url = film(60).await;
    app.play(&connection, &url, "Film", false).await;
    let connecting = app.state(PlaybackState::Connecting).await;
    assert_eq!(
        (connecting.own, connecting.title.as_deref()),
        (true, Some("Film"))
    );
    app.state(PlaybackState::Loading).await;
    let playing = app.state(PlaybackState::Playing).await;
    assert_eq!((playing.own, playing.by), (true, None));
    assert_eq!((playing.duration, playing.seekable), (Some(60_000), true));

    app.ask(&connection, Command::Pause).await.unwrap();
    app.state(PlaybackState::Paused).await;
    app.ask(&connection, Command::Seek(40_500)).await.unwrap();
    let paused = app.state(PlaybackState::Paused).await;
    assert_eq!(paused.position, 40_500);
    app.ask(&connection, Command::Play).await.unwrap();
    app.state(PlaybackState::Playing).await;

    let volume = Command::Volume {
        level: Some(20),
        muted: Some(true),
    };
    app.ask(&connection, volume).await.unwrap();
    app.next(|event| match event {
        BackendEvent::Playback(_, playback) => {
            ((playback.volume.level, playback.volume.muted) == (20, true)).then_some(())
        }
        _ => None,
    })
    .await;

    // The end, and then the home screen again.
    app.ask(&connection, Command::Seek(59_500)).await.unwrap();
    let ended = app.state(PlaybackState::Ended).await;
    assert!(ended.own);
    let since = Instant::now();
    app.state(PlaybackState::Idle).await;
    assert!(since.elapsed() > Duration::from_millis(2_500));
    sleep(Duration::from_millis(200)).await;
    assert_eq!(tv.showing(), "home screen");
}

#[tokio::test(flavor = "multi_thread")]
async fn what_is_wanted_while_a_film_loads_is_done_when_it_can_be() {
    let tv = StandIn::start(Options::default()).await.unwrap();
    let mut app = App::new();
    // Before it is even connected.
    let address = SocketAddr::from(([127, 0, 0, 1], tv.address.port()));
    let key = app.io.add("Pretend TV", address);
    let connection = app.connect(&key).await;
    let url = film(60).await;
    app.play(&connection, &url, "Film", false).await;
    app.ask(&connection, Command::Seek(30_000)).await.unwrap();
    app.ask(&connection, Command::Pause).await.unwrap();
    app.state(PlaybackState::Playing).await;
    let paused = app.state(PlaybackState::Paused).await;
    assert!(
        paused.position.abs_diff(30_000) < 500,
        "{}",
        paused.position
    );

    app.ask(&connection, Command::Stop).await.unwrap();
    let idle = app.state(PlaybackState::Idle).await;
    assert!(!idle.own && idle.title.is_none());
    sleep(Duration::from_millis(200)).await;
    assert_eq!(tv.showing(), "home screen");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_failure_says_why() {
    let tv = StandIn::start(Options::default()).await.unwrap();
    let mut app = App::new();
    let connection = app.reach(&tv).await;
    let missing = film(60).await.replace("film", "other");
    app.play(&connection, &missing, "Missing", false).await;
    let failed = app.state(PlaybackState::Error).await;
    assert_eq!(
        (failed.error, failed.own),
        (Some(ErrorCode::LoadFailed), true)
    );

    let nonsense = serve("film.mp4", b"<html>".to_vec()).await;
    app.play(&connection, &nonsense, "Nonsense", false).await;
    app.state(PlaybackState::Loading).await;
    let failed = app.state(PlaybackState::Error).await;
    assert_eq!(failed.error, Some(ErrorCode::Format));

    let local = Cast::Url {
        url: "file:///etc/passwd".into(),
        mime: None,
        title: None,
        poster: None,
        start_at: 0,
    };
    let local = Command::Cast {
        cast: local,
        replace: false,
    };
    app.ask(&connection, local).await.unwrap();
    assert_eq!(app.refusal().await, BackendError::NotSupported);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_picture_has_no_end_and_no_pause() {
    let tv = StandIn::start(Options::default()).await.unwrap();
    let mut app = App::new();
    let connection = app.reach(&tv).await;
    let url = serve("photo.jpg", vec![0xff, 0xd8]).await;
    app.play(&connection, &url, "Photo", false).await;
    let shown = app.state(PlaybackState::Playing).await;
    assert_eq!(
        (shown.duration, shown.seekable, shown.position),
        (None, false, 0)
    );
    app.ask(&connection, Command::Pause).await.unwrap();
    assert_eq!(app.refusal().await, BackendError::NotSupported);
}

#[tokio::test(flavor = "multi_thread")]
async fn two_people_and_one_television() {
    let tv = StandIn::start(Options::default()).await.unwrap();
    let (mut ana, mut sam) = (App::new(), App::new());
    let (ana_on, sam_on) = (ana.reach(&tv).await, sam.reach(&tv).await);
    let url = film(60).await;
    ana.play(&ana_on, &url, "Ana's film", false).await;
    ana.state(PlaybackState::Playing).await;

    // Sam sees it, can hold the remote control, and is asked before he replaces it.
    let seen = sam.state(PlaybackState::Playing).await;
    assert_eq!(
        (seen.own, seen.title.as_deref()),
        (false, Some("Ana's film"))
    );
    sam.ask(&sam_on, Command::Pause).await.unwrap();
    ana.state(PlaybackState::Paused).await;
    sam.state(PlaybackState::Paused).await;
    let other = film(90).await;
    sam.play(&sam_on, &other, "Sam's film", false).await;
    assert_eq!(sam.refusal().await, BackendError::Busy { by: None });
    sam.play(&sam_on, &other, "Sam's film", true).await;
    sam.state(PlaybackState::Playing).await;
    let title = |event: &BackendEvent| match event {
        BackendEvent::Playback(_, playback) if !playback.own => playback.title.clone(),
        _ => None,
    };
    assert_eq!(ana.next(title).await, "Sam's film");

    // Then somebody opens something with the remote control of the television.
    tv.open("Films");
    let by = |event: &BackendEvent| match event {
        BackendEvent::Playback(_, playback) => playback.by.clone(),
        _ => None,
    };
    assert_eq!(sam.next(by).await, "Films");
    assert!(!sam.shown.as_ref().unwrap().own);
    sam.play(&sam_on, &other, "Sam's film", false).await;
    let busy = BackendError::Busy {
        by: Some("Films".into()),
    };
    assert_eq!(sam.refusal().await, busy);
    tv.go_home();
    sam.state(PlaybackState::Idle).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_television_that_asks_first_and_one_with_its_own_volume() {
    let tv = StandIn::start(Options {
        asks_for: Some(Duration::from_millis(300)),
        fixed_volume: true,
        ..Options::default()
    })
    .await
    .unwrap();
    let mut app = App::new();
    let connection = app.reach(&tv).await;
    let url = film(60).await;
    app.play(&connection, &url, "Film", false).await;
    app.connection(ConnectionState::WaitingForApproval { number: false })
        .await;
    app.connection(ConnectionState::Ready).await;
    app.state(PlaybackState::Playing).await;
    let volume = Command::Volume {
        level: Some(20),
        muted: None,
    };
    app.ask(&connection, volume).await.unwrap();
    assert_eq!(app.refusal().await, BackendError::NotSupported);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_connection_that_breaks_comes_back_to_the_same_film() {
    let tv = StandIn::start(Options::default()).await.unwrap();
    let mut app = App::new();
    let connection = app.reach(&tv).await;
    let url = film(60).await;
    app.play(&connection, &url, "Film", false).await;
    app.state(PlaybackState::Playing).await;

    tv.drop_connections(true);
    app.connection(ConnectionState::Connecting).await;
    // This waits for the connection.
    app.ask(&connection, Command::Pause).await.unwrap();
    sleep(Duration::from_secs(1)).await;
    tv.drop_connections(false);
    app.connection(ConnectionState::Ready).await;
    let paused = app.state(PlaybackState::Paused).await;
    assert_eq!((paused.own, paused.title.as_deref()), (true, Some("Film")));

    // Leaving is not stopping.
    let on = connection.clone();
    app.hub.with(move |hub, now| hub.disconnect(now, &on)).await;
    sleep(Duration::from_millis(300)).await;
    assert!(tv.showing().contains("paused"), "{}", tv.showing());
    let gone = app.ask(&connection, Command::Play).await;
    assert_eq!(gone, Err(BackendError::NotFound));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_device_that_is_not_there_or_not_what_it_seems() {
    let mut app = App::new();
    // Nobody listens here.
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    drop(listener);
    let key = app.io.add("Nobody", address);
    app.connect(&key).await;
    let gone = ConnectionState::Ended(BackendError::Unreachable);
    app.connection(gone.clone()).await;

    // Something that speaks no TLS.
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move {
        loop {
            let (mut stream, _) = listener.accept().await.unwrap();
            let _ = stream.write_all(b"220 ready\r\n").await;
        }
    });
    let key = app.io.add("Post office", address);
    app.connect(&key).await;
    app.connection(gone).await;

    let key = DeviceKey {
        system: contrail_interop_cast::SYSTEM.into(),
        id: "nobody".into(),
    };
    let missing = app.hub.with(move |hub, now| hub.connect(now, &key, None));
    assert_eq!(missing.await.unwrap(), Err(BackendError::NotFound));
}
