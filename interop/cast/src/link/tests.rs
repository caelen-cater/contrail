//! Conversations that a device in a test cannot be made to have, with a clock that the
//! test turns.

use contrail_core::rng::Rng;

use super::*;

const ME: &str = "sender-1";
const APP: &str = "app-1";

struct Talk {
    link: Link,
    now: Millis,
    said: Vec<Message>,
    events: Vec<BackendEvent>,
    others: Vec<Output>,
}

impl Talk {
    /// A device with its home screen on.
    fn new() -> Self {
        let connection = Connection {
            system: "test".into(),
            id: 1,
        };
        let mut talk = Self {
            link: Link::new(connection, ME.into(), 0),
            now: 0,
            said: vec![],
            events: vec![],
            others: vec![],
        };
        talk.link.opened(0);
        talk.device(PLATFORM, RECEIVER, status(None));
        assert_eq!(talk.state(), Some(ConnectionState::Ready));
        talk
    }

    fn listen(&mut self) {
        while let Some(output) = self.link.poll() {
            match output {
                Output::Send(message) => self.said.push(message),
                Output::Event(event) => self.events.push(event),
                other => self.others.push(other),
            }
        }
    }

    fn device(&mut self, from: &str, namespace: &str, body: Value) {
        let message = Message {
            from: from.into(),
            to: EVERYONE.into(),
            namespace: namespace.into(),
            body,
        };
        self.link.message(self.now, &message);
        self.listen();
    }

    fn app(&mut self, command: Command) {
        self.link.command(self.now, command);
        self.listen();
    }

    /// Lets time go by, with every deadline on the way.
    fn wait(&mut self, time: Millis) {
        let until = self.now + time;
        while let Some(at) = self.link.deadline().filter(|at| *at <= until) {
            assert!(at >= self.now || at == 0, "a deadline has been missed");
            self.now = at.max(self.now);
            self.link.tick(self.now);
            self.listen();
        }
        self.now = until;
    }

    fn state(&self) -> Option<ConnectionState> {
        self.events.iter().rev().find_map(|event| match event {
            BackendEvent::Connection(_, state) => Some(state.clone()),
            _ => None,
        })
    }

    fn shown(&self) -> Playback {
        let mut events = self.events.iter().rev();
        let shown = events.find_map(|event| match event {
            BackendEvent::Playback(_, playback) => Some(playback.clone()),
            _ => None,
        });
        shown.unwrap()
    }

    fn refusal(&self) -> Option<BackendError> {
        self.events.iter().rev().find_map(|event| match event {
            BackendEvent::Refused(_, error) => Some(error.clone()),
            _ => None,
        })
    }

    /// The last message of this kind, and whom it was for.
    fn last(&self, kind: &str) -> Option<&Message> {
        self.said.iter().rev().find(|said| said.kind() == kind)
    }

    fn number_of(&self, kind: &str) -> Value {
        self.last(kind).unwrap().body["requestId"].clone()
    }

    fn play(&mut self) {
        let cast = Cast::Url {
            url: "http://a.example/film.mp4".into(),
            mime: None,
            title: Some("Film".into()),
            poster: None,
            start_at: 0,
        };
        self.app(Command::Cast {
            cast,
            replace: false,
        });
    }

    /// The film is on.
    fn playing(&mut self) {
        self.play();
        let mut body = status(Some((PLAYER, true)));
        body["requestId"] = self.number_of("LAUNCH");
        self.device(PLATFORM, RECEIVER, body);
        let mut body = media("PLAYING", 0.0);
        body["requestId"] = self.number_of("LOAD");
        self.device(APP, MEDIA, body);
        assert_eq!(self.shown().state, PlaybackState::Playing);
    }
}

fn status(app: Option<(&str, bool)>) -> Value {
    let apps: Vec<Value> = app
        .into_iter()
        .map(|(id, has_media)| {
            json!({
                "appId": id,
                "displayName": "An app",
                "sessionId": APP,
                "transportId": APP,
                "namespaces": if has_media { json!([{ "name": MEDIA }]) } else { json!([]) },
            })
        })
        .collect();
    json!({
        "type": "RECEIVER_STATUS",
        "requestId": 0,
        "status": { "applications": apps, "volume": { "level": 0.4, "muted": false } },
    })
}

fn media(state: &str, position: f64) -> Value {
    json!({
        "type": "MEDIA_STATUS",
        "requestId": 0,
        "status": [{
            "mediaSessionId": 7,
            "playerState": state,
            "currentTime": position,
            "playbackRate": 1,
            "supportedMediaCommands": 3,
            "media": { "contentId": "http://a.example/film.mp4", "contentType": "video/mp4", "duration": 600 },
        }],
    })
}

#[test]
fn a_device_that_falls_silent_is_asked_and_then_looked_for() {
    let mut talk = Talk::new();
    talk.wait(4_999);
    assert!(talk.last("PING").is_none());
    talk.wait(1);
    assert!(talk.last("PING").is_some());
    // Any sign of life will do.
    talk.device(PLATFORM, HEARTBEAT, json!({ "type": "PONG" }));
    talk.wait(14_999);
    assert_eq!(talk.state(), Some(ConnectionState::Ready));
    let dials = |talk: &Talk| talk.others.iter().filter(|o| **o == Output::Dial).count();
    assert_eq!(dials(&talk), 1);
    talk.wait(1);
    assert_eq!(
        (talk.state(), dials(&talk)),
        (Some(ConnectionState::Connecting), 2)
    );
    // It is looked for less and less often, and given up after a minute.
    for _ in 0..20 {
        talk.link.lost(talk.now);
        talk.listen();
        talk.wait(8_000);
    }
    let gone = ConnectionState::Ended(BackendError::Unreachable);
    assert_eq!(talk.state(), Some(gone));
    assert!(dials(&talk) < 15, "{}", dials(&talk));
    assert_eq!(talk.link.deadline(), None);
}

#[test]
fn a_ping_is_answered_to_whoever_sent_it() {
    let mut talk = Talk::new();
    for (to, from) in [("Tr@n$p0rt-0", "Tr@n$p0rt-0"), (EVERYONE, "transport-0")] {
        let ping = Message {
            from: "someone".into(),
            to: to.into(),
            namespace: HEARTBEAT.into(),
            body: json!({ "type": "PING" }),
        };
        talk.link.message(talk.now, &ping);
        talk.listen();
        let pong = talk.last("PONG").unwrap();
        assert_eq!((pong.from.as_str(), pong.to.as_str()), (from, "someone"));
    }
}

#[test]
fn a_player_that_says_late_that_it_plays_media_is_still_met_first() {
    let mut talk = Talk::new();
    talk.play();
    let mut body = status(Some((PLAYER, false)));
    body["requestId"] = talk.number_of("LAUNCH");
    talk.device(PLATFORM, RECEIVER, body);
    let to_app = talk.said.iter().filter(|said| said.to == APP);
    let kinds: Vec<_> = to_app.map(Message::kind).collect();
    assert_eq!(kinds, ["CONNECT", "LOAD"]);
    talk.device(PLATFORM, RECEIVER, status(Some((PLAYER, true))));
    let met = talk
        .said
        .iter()
        .filter(|said| said.to == APP && said.kind() == "CONNECT");
    assert_eq!(met.count(), 1);

    // An app that has hung up is met again before it is asked anything.
    talk.device(APP, MEDIA, media("PLAYING", 1.0));
    talk.device(APP, CONNECTION, json!({ "type": "CLOSE" }));
    talk.device(PLATFORM, RECEIVER, status(Some((PLAYER, true))));
    let last: Vec<_> = talk.said.iter().rev().take(2).map(Message::kind).collect();
    assert_eq!(last, ["GET_STATUS", "CONNECT"]);
}

#[test]
fn a_film_that_never_starts_has_failed() {
    let mut talk = Talk::new();
    talk.play();
    assert_eq!(talk.shown().state, PlaybackState::Connecting);
    talk.device(PLATFORM, RECEIVER, status(Some((PLAYER, true))));
    assert_eq!(talk.shown().state, PlaybackState::Loading);
    let hold = |talk: &mut Talk| {
        // The device is there, and says nothing about the film.
        talk.device(PLATFORM, HEARTBEAT, json!({ "type": "PONG" }));
        talk.wait(4_000);
    };
    for _ in 0..7 {
        hold(&mut talk);
    }
    assert_eq!(talk.shown().state, PlaybackState::Loading);
    hold(&mut talk);
    let shown = talk.shown();
    assert_eq!(shown.state, PlaybackState::Error);
    assert_eq!(shown.error, Some(ErrorCode::LoadFailed));
    // And it does not stay on the display.
    assert!(talk.last("STOP").is_none());
    for _ in 0..3 {
        hold(&mut talk);
    }
    assert_eq!(talk.last("STOP").unwrap().body["sessionId"], APP);
    assert_eq!(talk.shown().state, PlaybackState::Idle);
}

#[test]
fn a_launch_that_is_taken_back_is_stopped_when_it_comes() {
    let mut talk = Talk::new();
    talk.play();
    talk.app(Command::Stop);
    assert_eq!(talk.shown().state, PlaybackState::Idle);
    assert!(talk.last("STOP").is_none(), "there is nothing to stop yet");
    let mut body = status(Some((PLAYER, true)));
    body["requestId"] = talk.number_of("LAUNCH");
    talk.device(PLATFORM, RECEIVER, body);
    assert!(talk.last("STOP").is_some() && talk.last("LOAD").is_none());
    assert_eq!(talk.shown().state, PlaybackState::Idle);
}

#[test]
fn protected_films_are_told_from_broken_ones() {
    let mut talk = Talk::new();
    talk.play();
    talk.device(PLATFORM, RECEIVER, status(Some((PLAYER, true))));
    let number = talk.number_of("LOAD");
    let error = json!({ "type": "ERROR", "detailedErrorCode": 202 });
    talk.device(APP, MEDIA, error);
    talk.device(
        APP,
        MEDIA,
        json!({ "type": "LOAD_FAILED", "requestId": number }),
    );
    assert_eq!(talk.shown().error, Some(ErrorCode::Drm));
}

#[test]
fn a_position_is_told_when_it_is_news() {
    let mut talk = Talk::new();
    talk.playing();
    let told = talk.events.len();
    for second in 1..=5_u32 {
        talk.wait(1_000);
        talk.device(APP, MEDIA, media("PLAYING", f64::from(second)));
    }
    assert_eq!(talk.events.len(), told, "anybody can count to five");
    talk.device(APP, MEDIA, media("PLAYING", 100.0));
    assert_eq!(talk.shown().position, 100_000);
    // Every ten seconds the device is asked.
    let asked = |talk: &Talk| {
        let asked = talk.said.iter();
        asked
            .filter(|said| said.kind() == "GET_STATUS" && said.namespace == MEDIA)
            .count()
    };
    let before = asked(&talk);
    talk.wait(4_000);
    talk.device(PLATFORM, HEARTBEAT, json!({ "type": "PONG" }));
    talk.wait(4_000);
    talk.device(PLATFORM, HEARTBEAT, json!({ "type": "PONG" }));
    talk.wait(2_000);
    assert_eq!(asked(&talk), before + 1);
}

#[test]
fn a_live_screen_from_the_offer_to_the_end() {
    let mut talk = Talk::new();
    let mirror = Command::Cast {
        cast: Cast::Mirror { title: None },
        replace: false,
    };
    talk.app(mirror.clone());
    assert_eq!(talk.last("LAUNCH").unwrap().body["appId"], SCREEN);
    talk.device(PLATFORM, RECEIVER, status(Some((SCREEN, true))));
    assert!(
        talk.last("OFFER").is_none(),
        "there is nothing to offer yet"
    );
    talk.link.offer(json!({ "castMode": "mirroring" }));
    talk.listen();
    let offer = talk.last("OFFER").unwrap();
    assert_eq!(
        (offer.to.as_str(), &offer.body["offer"]["castMode"]),
        (APP, &json!("mirroring"))
    );
    let number = offer.body["seqNum"].clone();
    assert_eq!(talk.shown().state, PlaybackState::Connecting);

    let answer = |number: &Value| json!({ "type": "ANSWER", "seqNum": number, "result": "ok", "answer": { "udpPort": 1 } });
    talk.device(APP, WEBRTC, answer(&json!(999)));
    assert!(
        !talk
            .others
            .iter()
            .any(|other| matches!(other, Output::Answer(_)))
    );
    talk.device(APP, WEBRTC, answer(&number));
    assert!(
        talk.others
            .contains(&Output::Answer(Some(json!({ "udpPort": 1 }))))
    );
    assert_eq!(talk.shown().state, PlaybackState::Playing);
    // Some devices give a live screen a player too. It has nothing to say.
    talk.device(APP, MEDIA, media("IDLE", 0.0));
    assert_eq!(talk.shown().state, PlaybackState::Playing);
    talk.app(Command::Pause);
    assert_eq!(talk.refusal(), Some(BackendError::NotSupported));

    // Whoever ends it, no more frames are wanted.
    assert!(!talk.others.contains(&Output::MirrorOver));
    talk.device(PLATFORM, RECEIVER, status(None));
    assert!(talk.others.contains(&Output::MirrorOver));
    assert_eq!(talk.shown().state, PlaybackState::Idle);

    // A device that does not want it.
    talk.app(mirror);
    talk.link.offer(json!({}));
    talk.device(PLATFORM, RECEIVER, status(Some((SCREEN, true))));
    let number = talk.last("OFFER").unwrap().body["seqNum"].clone();
    let refused = json!({ "type": "ANSWER", "seqNum": number, "result": "error", "error": {} });
    talk.device(APP, WEBRTC, refused);
    assert_eq!(talk.others.last(), Some(&Output::Answer(None)));
    assert_eq!(talk.shown().error, Some(ErrorCode::RtcFailed));
}

#[test]
fn leaving_a_film_is_silent_and_leaving_a_live_screen_ends_it() {
    let mut talk = Talk::new();
    talk.playing();
    talk.link.close();
    talk.listen();
    let closed: Vec<_> = talk
        .said
        .iter()
        .filter(|said| said.kind() == "CLOSE")
        .collect();
    assert_eq!((closed.len(), closed[0].to.as_str()), (1, PLATFORM));
    assert!(talk.last("STOP").is_none());
    assert_eq!(talk.others.last(), Some(&Output::Finish));

    let mut talk = Talk::new();
    talk.app(Command::Cast {
        cast: Cast::Mirror { title: None },
        replace: false,
    });
    talk.device(PLATFORM, RECEIVER, status(Some((SCREEN, true))));
    talk.link.close();
    talk.listen();
    assert!(talk.last("STOP").is_some());
}

#[test]
fn an_address_that_no_message_can_hold_is_refused() {
    let mut talk = Talk::new();
    for url in [
        "ftp://a.example/film.mp4".into(),
        format!("http://a.example/{}", "a".repeat(8_192)),
    ] {
        talk.events.clear();
        let cast = Cast::Url {
            url,
            mime: None,
            title: None,
            poster: None,
            start_at: 0,
        };
        talk.app(Command::Cast {
            cast,
            replace: false,
        });
        assert_eq!(talk.refusal(), Some(BackendError::NotSupported));
        assert!(talk.last("LAUNCH").is_none());
    }
}

/// Bodies with every type in every place, some of them nearly right.
fn nonsense(rng: &mut Rng, depth: u32) -> Value {
    const WORDS: [&str; 16] = [
        "RECEIVER_STATUS",
        "MEDIA_STATUS",
        "LAUNCH_STATUS",
        "LAUNCH_ERROR",
        "LOAD_FAILED",
        "ANSWER",
        "ERROR",
        "INVALID_REQUEST",
        "CLOSE",
        "PING",
        PLAYER,
        SCREEN,
        APP,
        "PLAYING",
        "IDLE",
        "FINISHED",
    ];
    const KEYS: [&str; 20] = [
        "type",
        "requestId",
        "status",
        "applications",
        "appId",
        "sessionId",
        "transportId",
        "namespaces",
        "name",
        "volume",
        "level",
        "mediaSessionId",
        "playerState",
        "idleReason",
        "currentTime",
        "media",
        "duration",
        "extendedStatus",
        "seqNum",
        "answer",
    ];
    match rng.below(if depth == 0 { 6 } else { 9 }) {
        0 => Value::Null,
        1 => rng.pick(&[true, false]).into(),
        2 => rng.below(9).into(),
        3 => rng.pick(&[-1.0, 1e300, 0.5, 7.0]).into(),
        4 | 5 => rng.pick(&WORDS).into(),
        6 => (0..rng.below(3))
            .map(|_| nonsense(rng, depth - 1))
            .collect(),
        _ => {
            let keys = (0..rng.below(7)).map(|_| rng.pick(&KEYS).to_owned());
            keys.collect::<Vec<_>>()
                .into_iter()
                .map(|key| (key, nonsense(rng, depth - 1)))
                .collect::<serde_json::Map<_, _>>()
                .into()
        }
    }
}

/// The same message with some of what is in it changed to something else.
fn spoilt(rng: &mut Rng, value: Value) -> Value {
    if rng.below(6) == 0 {
        return nonsense(rng, 1);
    }
    match value {
        Value::Array(list) => list.into_iter().map(|part| spoilt(rng, part)).collect(),
        Value::Object(parts) => {
            let parts = parts.into_iter();
            let spoilt = parts.map(|(name, part)| {
                let part = if name == "type" {
                    part
                } else {
                    spoilt(rng, part)
                };
                (name, part)
            });
            Value::Object(spoilt.collect())
        }
        value => value,
    }
}

/// What nearly makes sense gets further than what makes none.
#[test]
fn a_device_that_gets_its_numbers_wrong_does_no_harm() {
    let mut rng = Rng::seeded_for_tests(11);
    for _ in 0..300 {
        let mut talk = Talk::new();
        talk.playing();
        for _ in 0..30 {
            let state = rng.pick(&["PLAYING", "PAUSED", "BUFFERING", "IDLE"]);
            let position = rng.pick(&[0.0, 7.5, 599.0]);
            let body = spoilt(&mut rng, media(state, position));
            talk.device(APP, MEDIA, body);
            let volume = spoilt(&mut rng, status(Some((PLAYER, true))));
            talk.device(PLATFORM, RECEIVER, volume);
            talk.wait(u64::from(rng.below(12_000)));
        }
    }
}

#[test]
fn a_position_beyond_all_reason_does_no_harm() {
    let mut talk = Talk::new();
    talk.playing();
    let mut far = media("PLAYING", 1e300);
    far["status"][0]["playbackRate"] = json!(1e300);
    far["status"][0]["media"]["duration"] = json!(1e300);
    talk.device(APP, MEDIA, far);
    let century = 100 * 365 * 24 * 3_600_000;
    assert_eq!(talk.shown().position, century);
    talk.wait(9_000);
    talk.device(APP, MEDIA, media("PLAYING", 12.0));
    assert_eq!(talk.shown().position, 12_000);
}

#[test]
fn a_device_that_talks_nonsense_does_no_harm() {
    let mut rng = Rng::seeded_for_tests(7);
    for round in 0..400 {
        let mut talk = Talk::new();
        if round % 2 == 0 {
            talk.playing();
        } else {
            talk.play();
        }
        for _ in 0..60 {
            let from = rng.pick(&[PLATFORM, APP, "nobody"]);
            let namespace = rng.pick(&[RECEIVER, MEDIA, CONNECTION, HEARTBEAT, WEBRTC]);
            let body = nonsense(&mut rng, 4);
            talk.device(from, namespace, body);
            match rng.below(12) {
                0 => talk.app(Command::Pause),
                1 => talk.app(Command::Seek(1_000)),
                2 => talk.app(Command::Stop),
                3 => talk.play(),
                4 => talk.wait(3_000),
                _ => {}
            }
        }
        // It still understands what makes sense.
        if !talk.link.is_over() {
            talk.device(PLATFORM, RECEIVER, status(None));
            talk.events.clear();
            talk.device(
                PLATFORM,
                RECEIVER,
                json!({ "type": "RECEIVER_STATUS", "status": {
                "volume": { "level": f64::from(round % 90) / 100.0 + 0.05, "muted": true },
            } }),
            );
            assert_eq!(u32::from(talk.shown().volume.level), round % 90 + 5);
        }
    }
}
