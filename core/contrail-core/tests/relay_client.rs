//! The relay client on its own: signing in, coming back, tokens and their clock.
#![allow(clippy::unwrap_used)]

use contrail_core::{
    Millis,
    address::RelayAddress,
    api::{HttpRequest, HttpResponse, IceServers},
    cbor::{Map, Value, labelled},
    envelope::Envelope,
    identity::{Identity, verify},
    relay::{Frame, RelayClient, RelayEvent, RelayOutput, Role, SocketId, StopReason},
    rng::Rng,
};

/// The relay's Unix clock, which is years away from the client's own.
const RELAY_TIME: u64 = 1_900_000_000_000;

struct Rig {
    client: RelayClient,
    identity: Identity,
    now: Millis,
    outputs: Vec<RelayOutput>,
}

impl Rig {
    fn new(seed: u64) -> Self {
        let identity = Identity::generate();
        let client = RelayClient::new(
            identity.clone(),
            Role::Receiver,
            identity.id().clone(),
            RelayAddress::parse("Relay.Example.org:443").unwrap(),
            "test/1".to_owned(),
            Rng::seeded_for_tests(seed),
        );
        let mut rig = Self {
            client,
            identity,
            now: 1_000,
            outputs: vec![],
        };
        rig.client.connect(rig.now, rig.now);
        rig.collect();
        rig
    }

    fn collect(&mut self) {
        while let Some(output) = self.client.poll() {
            self.outputs.push(output);
        }
    }

    /// Lets time pass, and gives what the client did meanwhile, and when.
    fn run(&mut self, time: Millis) -> Vec<(Millis, RelayOutput)> {
        let until = self.now + time;
        let mut done = Vec::new();
        while let Some(at) = self.client.deadline().filter(|at| *at <= until) {
            self.now = self.now.max(at);
            self.client.tick(self.now);
            done.extend(std::iter::from_fn(|| self.client.poll()).map(|output| (self.now, output)));
        }
        self.now = until;
        done
    }

    /// Waits for the next socket. Gives how long that took.
    fn reopens(&mut self) -> (Millis, SocketId) {
        let from = self.now;
        while self.now < from + 100_000 {
            for (at, output) in self.run(1) {
                if let RelayOutput::Open { socket, .. } = output {
                    return (at - from, socket);
                }
            }
        }
        panic!("the client does not come back");
    }

    fn socket(&self) -> SocketId {
        self.client.socket().unwrap()
    }

    fn relay_says(&mut self, kind: &str, body: Map) {
        let envelope = Envelope {
            v: 1,
            from: "relay".to_owned(),
            to: self.identity.id().to_string(),
            kind: kind.to_owned(),
            seq: 0,
            ch: None,
            body: body.encode(),
        };
        let frame = Frame::Binary(envelope.encode().unwrap());
        self.client.frame(self.now, self.socket(), frame);
        self.collect();
    }

    fn sent(&mut self) -> Vec<Envelope> {
        let frames =
            std::mem::take(&mut self.outputs)
                .into_iter()
                .filter_map(|output| match output {
                    RelayOutput::Send {
                        frame: Frame::Binary(bytes),
                        ..
                    } => Some(bytes),
                    _ => None,
                });
        frames
            .map(|bytes| Envelope::decode(&bytes).unwrap())
            .collect()
    }

    fn sign_in(&mut self, lasts: Millis) {
        self.client.opened(self.now, self.socket());
        let challenge = Map::new()
            .with("nonce", &[7; 32])
            .with("host", "somewhere.else")
            .with("time", RELAY_TIME)
            .with("proto", [1u64].as_slice());
        self.relay_says("relay.challenge", challenge);
        let ready = Map::new()
            .with("id", self.identity.id().as_str())
            .with("online", true)
            .with("token", "first")
            .with("expires", RELAY_TIME + lasts)
            .with("ping", 30);
        self.relay_says("relay.ready", ready);
        assert!(self.client.online().is_some());
    }

    fn requests(&mut self) -> Vec<HttpRequest> {
        self.collect();
        let outputs = std::mem::take(&mut self.outputs).into_iter();
        outputs
            .filter_map(|output| {
                if let RelayOutput::Http(request) = output {
                    Some(request)
                } else {
                    None
                }
            })
            .collect()
    }

    fn events(&mut self) -> Vec<RelayEvent> {
        self.collect();
        let outputs = std::mem::take(&mut self.outputs).into_iter();
        outputs
            .filter_map(|output| {
                if let RelayOutput::Event(event) = output {
                    Some(event)
                } else {
                    None
                }
            })
            .collect()
    }
}

fn answer(status: u16, body: &str) -> Option<HttpResponse> {
    Some(HttpResponse {
        status,
        retry_after: None,
        body: body.as_bytes().to_vec(),
    })
}

#[test]
fn it_signs_the_host_it_dialled_and_not_the_one_it_is_told() {
    let mut rig = Rig::new(1);
    rig.sign_in(60_000);
    let sent = rig.sent();
    assert_eq!(sent.len(), 1, "one frame before relay.ready");
    let auth = Map::decode(&sent[0].body).unwrap();
    assert_eq!(
        (sent[0].kind.as_str(), sent[0].to.as_str()),
        ("relay.auth", "relay")
    );
    assert_eq!(auth.text("host"), Ok("relay.example.org"));
    let id = rig.identity.id().as_str();
    let signed = labelled(
        "contrail relay auth v1",
        &[
            Value::from("relay.example.org"),
            id.into(),
            "receiver".into(),
            (&[7u8; 32]).into(),
        ],
    );
    assert!(verify(
        &auth.array("key").unwrap(),
        &signed,
        &auth.array("sig").unwrap()
    ));
}

#[test]
fn pauses_grow_with_jitter_and_start_again_after_a_good_connection() {
    for seed in 0..20 {
        let mut rig = Rig::new(seed);
        let mut longest = 500;
        for _ in 0..12 {
            rig.client.closed(rig.now, rig.socket(), None);
            let (pause, _) = rig.reopens();
            assert!(
                (longest / 2..=longest).contains(&pause),
                "{pause} of {longest}"
            );
            longest = (longest * 2).min(30_000);
        }
        // Signing in alone is not enough. A relay that drops everyone at once would
        // be asked again and again.
        rig.sign_in(3_600_000);
        rig.run(10_000);
        rig.client.closed(rig.now, rig.socket(), Some(1001));
        assert!(rig.reopens().0 >= 15_000);
        rig.sign_in(3_600_000);
        for _ in 0..3 {
            rig.run(10_000);
        }
        rig.client.closed(rig.now, rig.socket(), Some(1001));
        assert!(rig.reopens().0 <= 500);
    }
}

#[test]
fn close_codes_mean_what_they_say() {
    for (code, reason) in [
        (4000, StopReason::BadRequest),
        (4003, StopReason::SignInFailed),
    ] {
        let mut rig = Rig::new(2);
        rig.client.closed(rig.now, rig.socket(), Some(code));
        assert!(matches!(rig.events()[..], [RelayEvent::Stopped(why)] if why == reason));
        assert_eq!(rig.client.deadline(), None);
    }
    for code in [4001, 4008] {
        for seed in 0..10 {
            let mut rig = Rig::new(seed);
            rig.sign_in(3_600_000);
            rig.client.closed(rig.now, rig.socket(), Some(code));
            assert!((30_000..=60_000).contains(&rig.reopens().0));
        }
    }
    for code in [
        None,
        Some(1000),
        Some(1006),
        Some(4002),
        Some(4009),
        Some(4999),
    ] {
        let mut rig = Rig::new(3);
        rig.client.closed(rig.now, rig.socket(), code);
        assert!(rig.reopens().0 <= 500, "{code:?}");
    }
}

#[test]
fn news_from_an_old_socket_is_no_news() {
    let mut rig = Rig::new(4);
    let old = rig.socket();
    rig.client.closed(rig.now, old, None);
    rig.reopens();
    rig.sign_in(3_600_000);
    rig.client.closed(rig.now, old, Some(4001));
    rig.client
        .frame(rig.now, old, Frame::Text("nonsense".to_owned()));
    assert!(rig.client.online().is_some());
}

#[test]
fn a_silent_relay_is_left() {
    // It never answers the connection, never challenges, or never answers a ping.
    let mut rig = Rig::new(5);
    let (waited, _) = rig.reopens();
    assert!((15_000..=16_000).contains(&waited));
    rig.client.opened(rig.now, rig.socket());
    assert!((10_000..=11_500).contains(&rig.reopens().0));

    rig.sign_in(3_600_000);
    let pings = |done: &[(Millis, RelayOutput)]| {
        let ping = |output: &RelayOutput| matches!(output, RelayOutput::Send { frame: Frame::Text(text), .. } if text == "ping");
        done.iter().filter(|(_, output)| ping(output)).count()
    };
    let done = rig.run(30_000);
    assert_eq!(pings(&done), 1, "at least as often as the relay says");
    rig.client
        .frame(rig.now, rig.socket(), Frame::Text("pong".to_owned()));
    let done = rig.run(30_000);
    assert_eq!(pings(&done), 1);
    assert!(rig.client.online().is_some());
    rig.run(8_000);
    assert!(rig.client.online().is_none(), "ten seconds without a pong");
}

/// After sleep a socket may be dead without having said so.
#[test]
fn a_device_that_wakes_up_finds_out_soon() {
    let mut rig = Rig::new(8);
    rig.run(500);
    rig.sign_in(3_600_000);
    rig.client.check(rig.now, 3_000);
    rig.client
        .frame(rig.now, rig.socket(), Frame::Text("pong".to_owned()));
    rig.run(5_000);
    assert!(rig.client.online().is_some());

    rig.client.check(rig.now, 3_000);
    rig.run(2_900);
    assert!(rig.client.online().is_some());
    rig.run(200);
    assert!(rig.client.online().is_none());
    assert!(rig.reopens().0 <= 1_000);
}

#[test]
fn an_attempt_that_leads_nowhere_does_not_hold_up_a_device_in_a_hurry() {
    let mut rig = Rig::new(9);
    // As when the router is off: a connection is neither made nor refused.
    rig.run(300_000);
    for silent_for in [2_000, 7_000, 14_000] {
        rig.reopens();
        rig.run(silent_for);
        rig.collect();
        rig.outputs.clear();
        let old = rig.socket();
        rig.client.hurry(rig.now, 3_000);
        rig.collect();
        let closed = |output: &RelayOutput| matches!(output, RelayOutput::Close { socket, .. } if *socket == old);
        let opened = |output: &RelayOutput| matches!(output, RelayOutput::Open { socket, .. } if *socket != old);
        assert!(rig.outputs.iter().any(closed), "{silent_for}");
        assert!(rig.outputs.iter().any(opened), "{silent_for}");
        // The network may take a moment longer, so the next pause is a short one.
        rig.client.closed(rig.now, rig.socket(), None);
        assert!(rig.reopens().0 <= 500);
    }

    // One that has only just begun gets its chance, and so does one that is getting on.
    rig.run(1_900);
    let socket = rig.socket();
    rig.client.hurry(rig.now, 3_000);
    assert_eq!(rig.socket(), socket);
    rig.client.opened(rig.now, socket);
    rig.run(1_900);
    rig.client.hurry(rig.now, 3_000);
    assert_eq!(rig.socket(), socket);

    // It does not wait for the back-off either, and nobody who was sent away comes back.
    rig.client.closed(rig.now, socket, None);
    rig.client.hurry(rig.now, 3_000);
    assert!(rig.client.socket().is_some());
    rig.client.closed(rig.now, rig.socket(), Some(4003));
    rig.client.hurry(rig.now, 3_000);
    assert!(rig.client.socket().is_none());
}

#[test]
fn a_token_lasts_as_long_as_the_relays_clock_says() {
    let mut rig = Rig::new(6);
    rig.run(500);
    rig.sign_in(600_000);
    let events = rig.events();
    let token = events.iter().find_map(|event| match event {
        RelayEvent::Token(token) => Some(token.clone()),
        _ => None,
    });
    assert_eq!(token.unwrap().expires_at, rig.now + 600_000);

    // A fresh one is asked for in good time, and used from then on.
    let mut asked = false;
    for _ in 0..60 {
        for (_, output) in rig.run(9_000) {
            if let RelayOutput::Send {
                frame: Frame::Binary(bytes),
                ..
            } = output
            {
                assert_eq!(Envelope::decode(&bytes).unwrap().kind, "relay.token");
                asked = true;
            }
        }
        rig.client
            .frame(rig.now, rig.socket(), Frame::Text("pong".to_owned()));
        if asked {
            break;
        }
    }
    assert!(asked && rig.now < 600_000);
    let fresh = Map::new()
        .with("token", "second")
        .with("expires", RELAY_TIME + 5_000_000);
    rig.relay_says("relay.token", fresh);
    rig.client.fetch_ice_servers(rig.now);
    assert_eq!(rig.requests()[0].bearer.as_deref(), Some("second"));
}

#[test]
fn an_unauthorised_request_is_repeated_once_with_a_fresh_token() {
    let mut rig = Rig::new(7);
    rig.sign_in(3_600_000);
    rig.requests();
    rig.client.register_code(rig.now, Some("K7".to_owned()));
    let first = rig.requests().remove(0);
    assert_eq!(first.url, "https://relay.example.org/v1/pair/code");
    assert_eq!(
        (first.bearer.as_deref(), first.body.as_deref()),
        (Some("first"), Some(r#"{"renew":"K7"}"#))
    );
    rig.client.http_done(rig.now, first.id, answer(401, ""));
    rig.collect();
    assert_eq!(rig.sent().last().unwrap().kind, "relay.token");
    let fresh = Map::new()
        .with("token", "second")
        .with("expires", RELAY_TIME + 3_600_000);
    rig.relay_says("relay.token", fresh);
    let second = rig.requests().remove(0);
    assert_eq!(
        (second.bearer.as_deref(), &second.body),
        (Some("second"), &first.body)
    );
    rig.client.http_done(rig.now, second.id, answer(401, ""));
    let refused = rig.events();
    assert!(
        matches!(&refused[..], [RelayEvent::Code(Err(refused))] if refused.status == Some(401))
    );
    rig.client.http_done(
        rig.now,
        second.id,
        answer(200, r#"{"code":"K7","ttl":600}"#),
    );
    assert!(rig.events().is_empty(), "one answer to one request");
}

#[test]
fn a_cast_does_not_wait_for_ice_servers() {
    let mut rig = Rig::new(8);
    rig.client.fetch_ice_servers(rig.now);
    let empty = |events: &[RelayEvent]| matches!(events, [RelayEvent::IceServers(servers)] if *servers == IceServers::default());
    assert!(empty(&rig.events()), "there is no token yet");
    rig.sign_in(3_600_000);
    rig.requests();
    rig.client.fetch_ice_servers(rig.now);
    let request = rig.requests().remove(0);
    let done: Vec<RelayEvent> = rig
        .run(2_000)
        .into_iter()
        .filter_map(|(_, output)| {
            if let RelayOutput::Event(event) = output {
                Some(event)
            } else {
                None
            }
        })
        .collect();
    assert!(empty(&done));
    let late = answer(200, r#"{"iceServers":[{"urls":["stun:a"]}],"ttl":60}"#);
    rig.client.http_done(rig.now, request.id, late);
    assert!(rig.events().is_empty());
}
