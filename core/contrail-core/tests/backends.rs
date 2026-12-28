//! Two casting systems behind one interface: Contrail, and one that only takes URLs.
#![allow(clippy::unwrap_used)]

use std::collections::VecDeque;

use contrail_core::{
    Millis,
    address::RelayAddress,
    backend::{
        Abilities, Backend, BackendError, BackendEvent, Cast, Command, Connection, ConnectionState,
        ContrailIo, Device, DeviceKey, Hub, Playback, contrail,
    },
    discovery::Discovered,
    identity::Identity,
    ids::DeviceId,
    message::{DeviceKind, PlaybackState, Volume},
    receiver::{
        PlayerOrder, PlayerState, PlayerUpdate, Receiver, ReceiverEvent, ReceiverOutput, Settings,
    },
    sender::SenderOutput,
};
use contrail_testkit::profile;

/// A system from another world: no pairing, no approval, URLs only.
#[derive(Default)]
struct Bulb {
    events: VecDeque<BackendEvent>,
    connections: u32,
    playing: Option<String>,
}

impl Bulb {
    fn tell(&mut self, connection: &Connection) {
        let state = if self.playing.is_some() {
            PlaybackState::Playing
        } else {
            PlaybackState::Idle
        };
        let playback = Playback {
            state,
            own: true,
            by: None,
            title: self.playing.clone(),
            position: 0,
            duration: None,
            seekable: false,
            volume: Volume {
                level: 100,
                muted: false,
            },
            error: None,
        };
        self.events
            .push_back(BackendEvent::Playback(connection.clone(), playback));
    }
}

impl Backend for Bulb {
    fn system(&self) -> &str {
        "bulb"
    }

    fn devices(&self) -> Vec<Device> {
        vec![Device {
            key: DeviceKey {
                system: "bulb".into(),
                id: "1".into(),
            },
            name: "attic bulb".into(),
            kind: DeviceKind::Display,
            abilities: Abilities {
                url: true,
                ..Abilities::default()
            },
            needs_code: false,
        }]
    }

    fn connect(
        &mut self,
        _: Millis,
        device: &str,
        _: Option<&str>,
    ) -> Result<Connection, BackendError> {
        if device != "1" {
            return Err(BackendError::NotFound);
        }
        self.connections += 1;
        let connection = Connection {
            system: "bulb".into(),
            id: self.connections,
        };
        self.events.push_back(BackendEvent::Connection(
            connection.clone(),
            ConnectionState::Ready,
        ));
        Ok(connection)
    }

    fn command(
        &mut self,
        _: Millis,
        on: &Connection,
        command: Command,
    ) -> Result<(), BackendError> {
        match command {
            Command::Cast {
                cast: Cast::Url { title, .. },
                ..
            } => self.playing = title,
            Command::Stop => self.playing = None,
            _ => return Err(BackendError::NotSupported),
        }
        self.tell(on);
        Ok(())
    }

    fn disconnect(&mut self, _: Millis, _: &Connection) {}

    fn poll(&mut self) -> Option<BackendEvent> {
        self.events.pop_front()
    }

    fn tick(&mut self, _: Millis) {}

    fn deadline(&self) -> Option<Millis> {
        None
    }
}

/// An app that knows nothing but the hub, in a world with a Contrail receiver on the
/// same network.
struct App {
    now: Millis,
    hub: Hub,
    io: ContrailIo,
    receiver: Receiver,
    /// The receiver's end of each socket.
    sockets: Vec<(
        u32,
        contrail_core::relay::SocketId,
        contrail_core::relay::SocketId,
    )>,
    events: Vec<BackendEvent>,
}

const ADDRESS: &str = "10.0.0.1:27272";

impl App {
    fn new() -> Self {
        Self::with_relay(None)
    }

    fn with_relay(relay: Option<&str>) -> Self {
        let settings = Settings {
            addresses: vec![ADDRESS.into()],
            relay: relay.map(|relay| RelayAddress::parse(relay).unwrap()),
            ..Settings::default()
        };
        let receiver = Receiver::new(
            Identity::generate(),
            profile("Kitchen TV"),
            settings,
            None,
            0,
            0,
        )
        .unwrap();
        let mut hub = Hub::new();
        let (backend, io) = contrail(Identity::generate(), profile("Sam's laptop"), vec![]);
        hub.add(Box::new(Bulb::default()));
        hub.add(backend);
        let mut app = Self {
            now: 0,
            hub,
            io,
            receiver,
            sockets: vec![],
            events: vec![],
        };
        app.announce();
        app
    }

    fn announce(&mut self) {
        let advertisement = self.receiver.advertisement();
        let found = Discovered::from_txt("", &advertisement.txt(), &[ADDRESS.into()]).unwrap();
        self.io.found(found);
    }

    /// Passes everything on until nobody has anything to say, also a moment later.
    fn settle(&mut self) {
        self.pass_on();
        self.now += 300;
        self.receiver.tick(self.now);
        self.hub.tick(self.now);
        self.pass_on();
    }

    fn pass_on(&mut self) {
        loop {
            let mut quiet = true;
            while let Some((connection, output)) = self.io.poll() {
                quiet = false;
                match output {
                    // Nobody in this world has a relay that works.
                    SenderOutput::Open { socket, url } if url.starts_with("wss:") => {
                        self.io.closed(self.now, connection, socket, None);
                    }
                    SenderOutput::Open { socket, url } => {
                        assert_eq!(url, format!("ws://{ADDRESS}/v1/ws"));
                        let there = self.receiver.accept_direct(self.now);
                        self.sockets.push((connection, socket, there));
                        self.io.opened(self.now, connection, socket);
                    }
                    SenderOutput::Send { socket, frame } => {
                        let to = self
                            .sockets
                            .iter()
                            .find(|(c, s, _)| (*c, *s) == (connection, socket));
                        self.receiver.frame(self.now, to.unwrap().2, frame);
                    }
                    SenderOutput::Close { socket, code } => {
                        let to = self
                            .sockets
                            .iter()
                            .position(|(c, s, _)| (*c, *s) == (connection, socket));
                        let (.., there) = self.sockets.remove(to.unwrap());
                        self.receiver.closed(self.now, there, Some(code));
                    }
                    _ => {}
                }
            }
            while let Some(output) = self.receiver.poll() {
                quiet = false;
                match output {
                    ReceiverOutput::Send { socket, frame } => {
                        let to = self.sockets.iter().find(|(.., there)| *there == socket);
                        if let Some((connection, here, _)) = to {
                            self.io.frame(self.now, *connection, *here, frame);
                        }
                    }
                    ReceiverOutput::Event(ReceiverEvent::Player(PlayerOrder::Load(_))) => {
                        self.receiver
                            .player(self.now, PlayerUpdate::new(PlayerState::Playing));
                    }
                    _ => {}
                }
            }
            while let Some(event) = self.hub.poll() {
                quiet = false;
                self.events.push(event);
            }
            if quiet {
                return;
            }
        }
    }

    /// The same few lines for every system, which is the point.
    fn cast(&mut self, on: &Connection, title: &str) -> Result<(), BackendError> {
        let cast = Cast::Url {
            url: "https://media.example/film.mp4".into(),
            mime: None,
            title: Some(title.into()),
            poster: None,
            start_at: 0,
        };
        self.hub.command(
            self.now,
            on,
            Command::Cast {
                cast,
                replace: false,
            },
        )?;
        self.settle();
        Ok(())
    }

    fn showing(&self, on: &Connection) -> Option<&Playback> {
        self.events.iter().rev().find_map(|event| match event {
            BackendEvent::Playback(connection, playback) if connection == on => Some(playback),
            _ => None,
        })
    }

    fn state(&self, on: &Connection) -> Option<&ConnectionState> {
        self.events.iter().rev().find_map(|event| match event {
            BackendEvent::Connection(connection, state) if connection == on => Some(state),
            _ => None,
        })
    }
}

#[test]
fn one_list_and_one_set_of_buttons_for_both_systems() {
    let mut app = App::new();
    app.settle();
    let devices = app.hub.devices();
    let names: Vec<_> = devices.iter().map(|device| device.name.as_str()).collect();
    assert_eq!(names, ["attic bulb", "Kitchen TV"]);
    assert_eq!(
        (devices[0].needs_code, devices[1].needs_code),
        (false, true)
    );
    assert!(!devices[0].abilities.mirror && devices[1].abilities.mirror);

    // The first system connects at once.
    let bulb = app.hub.connect(app.now, &devices[0].key, None).unwrap();
    app.cast(&bulb, "Lights").unwrap();
    assert_eq!(app.showing(&bulb).unwrap().title.as_deref(), Some("Lights"));

    // Contrail wants a code, and then somebody's permission.
    let tv = &devices[1].key;
    assert_eq!(app.hub.connect(app.now, tv, None), Err(BackendError::Code));
    assert_eq!(
        app.hub.connect(app.now, tv, Some("K7")),
        Err(BackendError::Code)
    );
    let code = app.receiver.offer().code.unwrap().grouped();
    let connection = app.hub.connect(app.now, tv, Some(&code)).unwrap();
    app.settle();
    assert_eq!(
        app.state(&connection),
        Some(&ConnectionState::WaitingForApproval { number: true })
    );
    let number = app.receiver.prompt().unwrap().number.unwrap();
    app.hub
        .command(app.now, &connection, Command::ApprovalNumber(number))
        .unwrap();
    app.settle();
    assert_eq!(app.state(&connection), Some(&ConnectionState::Ready));
    app.cast(&connection, "Film").unwrap();
    let playback = app.showing(&connection).unwrap();
    assert_eq!(
        (playback.title.as_deref(), playback.own),
        (Some("Film"), true)
    );
    assert_eq!(playback.state, PlaybackState::Playing);
    assert!(!app.hub.devices()[1].needs_code, "it is paired now");

    // Each keeps to what it can do.
    for (on, works) in [(&bulb, false), (&connection, true)] {
        let mirror = Command::Cast {
            cast: Cast::Mirror { title: None },
            replace: false,
        };
        assert_eq!(app.hub.command(app.now, on, mirror).is_ok(), works);
    }
    app.settle();
    for on in [&bulb, &connection] {
        app.hub.command(app.now, on, Command::Stop).unwrap();
        app.settle();
        assert_eq!(app.showing(on).unwrap().state, PlaybackState::Idle);
        app.hub.disconnect(app.now, on);
        app.settle();
    }
}

#[test]
fn someone_elses_cast_is_a_question_and_not_a_failure() {
    let mut app = App::new();
    app.settle();
    let tv = app.hub.devices()[1].key.clone();
    let url = app.receiver.offer().url.unwrap();
    // A second app of someone else, on a hub of its own.
    let (other, other_io) = contrail(Identity::generate(), profile("Ana"), vec![]);
    let mine = std::mem::replace(&mut app.io, other_io);
    let mut hub = Hub::new();
    hub.add(other);
    let my_hub = std::mem::replace(&mut app.hub, hub);
    app.announce();
    let connect = |app: &mut App| {
        let connection = app.hub.connect(app.now, &tv, Some(&url)).unwrap();
        app.settle();
        app.now += 2_000;
        app.receiver.tick(app.now);
        app.settle();
        let id = app.receiver.prompt().unwrap().id;
        app.receiver.answer(app.now, id, true, None);
        app.settle();
        connection
    };
    let ana = connect(&mut app);
    app.cast(&ana, "Ana's film").unwrap();

    (app.io, app.hub) = (mine, my_hub);
    app.sockets.clear();
    app.events.clear();
    let sam = connect(&mut app);
    app.cast(&sam, "Sam's film").unwrap();
    let busy = BackendEvent::Refused(
        sam.clone(),
        BackendError::Busy {
            by: Some("Ana".into()),
        },
    );
    assert!(app.events.contains(&busy), "{:?}", app.events);
    assert!(!app.showing(&sam).unwrap().own);
    let cast = Cast::Url {
        url: "https://media.example/b.mp4".into(),
        mime: None,
        title: Some("Sam's film".into()),
        poster: None,
        start_at: 0,
    };
    app.hub
        .command(
            app.now,
            &sam,
            Command::Cast {
                cast,
                replace: true,
            },
        )
        .unwrap();
    app.settle();
    assert_eq!(
        app.showing(&sam).unwrap().title.as_deref(),
        Some("Sam's film")
    );
}

#[test]
fn a_device_nobody_has_is_not_found() {
    let mut app = App::new();
    for (system, id) in [("bulb", "2"), ("contrail", "nonsense"), ("semaphore", "1")] {
        let key = DeviceKey {
            system: system.into(),
            id: id.into(),
        };
        assert_eq!(
            app.hub.connect(app.now, &key, None),
            Err(BackendError::NotFound)
        );
    }
    let nobody = Connection {
        system: "contrail".into(),
        id: 9,
    };
    assert_eq!(
        app.hub.command(app.now, &nobody, Command::Play),
        Err(BackendError::NotFound)
    );
}

/// An app that knows the display, and has just started on a network that says nothing of it.
fn a_known_display_out_of_sight() -> (App, DeviceKey) {
    let mut app = App::with_relay(Some("relay.example"));
    app.settle();
    let tv = app.hub.devices()[1].key.clone();
    let link = app.receiver.offer().url.unwrap();
    let connection = app.hub.connect(app.now, &tv, Some(&link)).unwrap();
    app.settle();
    let number = app.receiver.prompt().unwrap().number.unwrap();
    let answer = Command::ApprovalNumber(number);
    app.hub.command(app.now, &connection, answer).unwrap();
    app.settle();
    app.hub.disconnect(app.now, &connection);
    app.settle();
    app.io.lost(&DeviceId::parse(&tv.id).unwrap());
    (app, tv)
}

#[test]
fn a_known_display_is_reached_as_soon_as_it_is_seen() {
    let (mut app, tv) = a_known_display_out_of_sight();
    let connection = app.hub.connect(app.now, &tv, None).unwrap();
    app.settle();
    assert_ne!(app.state(&connection), Some(&ConnectionState::Ready));
    app.announce();
    app.settle();
    assert_eq!(app.state(&connection), Some(&ConnectionState::Ready));
}

#[test]
fn a_link_says_where_a_known_display_is() {
    let (mut app, tv) = a_known_display_out_of_sight();
    let link = app.receiver.offer().url.unwrap();
    let connection = app.hub.connect(app.now, &tv, Some(&link)).unwrap();
    app.settle();
    assert_eq!(app.state(&connection), Some(&ConnectionState::Ready));
    assert!(app.hub.direct_address(&connection).is_some());
}
