//! What peers, relays and networks may throw at the engines: damaged frames, sealed
//! nonsense from someone who holds the keys, and schedules nobody would think of.
#![allow(clippy::unwrap_used)]

use contrail_core::{
    Millis,
    api::HttpResponse,
    cbor::{Map, Value},
    envelope::{Envelope, VERSION, kind},
    identity::Identity,
    ids::{ChannelId, SessionId},
    message::{
        Body, CloseReason, ErrorCode, Hello, MediaLoad, MediaSource, Mode, PairState, RawMessage,
        RtcDescription, RtcIce, SessionOpen,
    },
    noise::{Handshake, Local, Pattern, Transport, prologue},
    pairing::{PairingLink, Psk},
    receiver::{PlayerState, Policy, Settings},
    relay::Frame,
    rng::Rng,
    sender::{Phase, SenderLink, SenderOutput, Target},
};
use contrail_testkit::{World, profile, settings};

const SECOND: Millis = 1_000;

/// `CONTRAIL_SEEDS=5000` for a long run.
fn seeds(usually: u64) -> std::ops::Range<u64> {
    let asked = std::env::var("CONTRAIL_SEEDS").ok();
    0..asked
        .and_then(|seeds| seeds.parse().ok())
        .unwrap_or(usually)
}

fn chance(rng: &mut Rng, one_in: u32) -> bool {
    rng.below(one_in) == 0
}

fn random_bytes(rng: &mut Rng, most: u32) -> Vec<u8> {
    let mut bytes = vec![0; rng.below(most) as usize];
    rng.fill(&mut bytes);
    bytes
}

/// Damages bytes in one of the ways in which bytes are damaged.
fn damage(rng: &mut Rng, bytes: &mut Vec<u8>) {
    if bytes.is_empty() {
        *bytes = random_bytes(rng, 20);
        return;
    }
    let at = rng.below(bytes.len() as u32) as usize;
    match rng.below(5) {
        0 => bytes[at] ^= 1 << rng.below(8),
        1 => bytes[at] = rng.bytes::<1>()[0],
        2 => bytes.truncate(at),
        3 => bytes.extend(random_bytes(rng, 20)),
        _ => {
            bytes.remove(at);
        }
    }
}

fn random_value(rng: &mut Rng, depth: u32) -> Value {
    match rng.below(if depth == 0 { 8 } else { 10 }) {
        0 => Value::Uint(rng.below(200).into()),
        1 => Value::Uint(u64::MAX - u64::from(rng.below(3))),
        2 => Value::Negative(rng.below(9).into()),
        3 => Value::Bytes(random_bytes(rng, 40)),
        4 => Value::from(
            ["", "url", "abcdefgh", "accepted", "\u{202e}\u{0}x"][rng.below(5) as usize],
        ),
        5 => Value::Bool(chance(rng, 2)),
        6 => Value::Null,
        7 => Value::from("x".repeat(rng.below(9000) as usize).as_str()),
        8 => Value::Array(
            (0..rng.below(4))
                .map(|_| random_value(rng, depth - 1))
                .collect(),
        ),
        _ => Value::Map(damaged_map(
            rng,
            &Map::new().with("sid", "abcdefgh"),
            depth - 1,
        )),
    }
}

/// A map with some fields gone, some replaced and some that nobody knows.
fn damaged_map(rng: &mut Rng, map: &Map, depth: u32) -> Map {
    let mut out = Map::new();
    for (key, value) in map.iter() {
        match rng.below(6) {
            0 => {}
            1 => out.set(key, random_value(rng, depth)),
            2 if depth > 0 => match value {
                Value::Map(inner) => out.set(key, damaged_map(rng, inner, depth - 1)),
                value => out.set(key, value.clone()),
            },
            _ => out.set(key, value.clone()),
        }
    }
    if chance(rng, 4) {
        out.set("extra", random_value(rng, depth));
    }
    out
}

fn sid() -> SessionId {
    SessionId::parse("abcdefgh").unwrap()
}

/// One message of nearly every type.
fn messages() -> Vec<Body> {
    let description = RtcDescription {
        sid: sid(),
        generation: 1,
        sdp: "v=0".to_owned(),
    };
    vec![
        Body::Hello(Hello {
            name: "Sam".to_owned(),
            kind: contrail_core::message::DeviceKind::Phone,
            app: "x/1".to_owned(),
            proto: vec![1],
        }),
        Body::PairAnswer {
            number: "42".to_owned(),
        },
        Body::PairState(PairState::Accepted { remember: true }),
        Body::PairState(PairState::Pending {
            method: None,
            timeout: Some(9),
        }),
        Body::Caps(profile("x").caps),
        Body::SessionOpen(SessionOpen {
            sid: sid(),
            mode: Mode::Url,
            takeover: None,
            title: None,
        }),
        Body::SessionOpen(SessionOpen {
            sid: sid(),
            mode: Mode::Mirror,
            takeover: Some(sid()),
            title: None,
        }),
        Body::SessionClose {
            sid: sid(),
            reason: CloseReason::Done,
        },
        Body::MediaLoad(MediaLoad {
            sid: sid(),
            source: MediaSource::Url("https://a/b".to_owned()),
            mime: None,
            title: Some("t".to_owned()),
            poster: None,
            start_at: Some(u64::MAX),
            paused: false,
        }),
        Body::Play { sid: None },
        Body::Pause { sid: Some(sid()) },
        Body::Stop { sid: None },
        Body::Seek {
            position: u64::MAX,
            sid: None,
        },
        Body::Volume {
            level: Some(3),
            muted: Some(true),
        },
        Body::RtcOffer(description.clone()),
        Body::RtcAnswer(description),
        Body::RtcIce(RtcIce {
            sid: sid(),
            generation: 1,
            candidate: String::new(),
            mid: None,
            mline: None,
        }),
        Body::StatusGet,
        Body::Ping,
        Body::Ok,
        Body::Error(contrail_core::message::Refusal::new(ErrorCode::Busy, "no")),
        Body::Unknown {
            kind: "future".to_owned(),
            body: Map::new(),
        },
    ]
}

/// The plaintext of a message, damaged somewhere between a little and beyond repair.
fn nonsense(rng: &mut Rng) -> Vec<u8> {
    let all = messages();
    let body = &all[rng.below(all.len() as u32) as usize];
    let raw = RawMessage {
        kind: if chance(rng, 8) {
            "bogus".to_owned()
        } else {
            body.kind().to_owned()
        },
        id: (!chance(rng, 3)).then(|| u64::from(rng.below(5))),
        re: chance(rng, 4).then(|| u64::from(rng.below(5))),
        body: if chance(rng, 3) {
            body.to_map()
        } else {
            damaged_map(rng, &body.to_map(), 3)
        },
    };
    let mut bytes = raw.encode();
    if chance(rng, 6) {
        damage(rng, &mut bytes);
    }
    bytes
}

/// A peer that holds real keys and says whatever it likes.
struct Peer {
    identity: Identity,
    static_key: [u8; 32],
}

impl Peer {
    fn new(rng: &mut Rng) -> Self {
        let static_key = rng.bytes();
        Self {
            identity: Identity::from_keys(&rng.bytes(), &static_key),
            static_key,
        }
    }

    fn local(&self) -> Local<'_> {
        Local {
            static_key: &self.static_key,
            ephemeral_for_tests: None,
        }
    }

    fn payload(&self) -> Vec<u8> {
        let (keys, proof) = (self.identity.public(), self.identity.proof());
        Map::new()
            .with("key", &keys.idk)
            .with("proof", &proof)
            .encode()
    }

    fn envelope(&self, to: &str, kind: &str, seq: u64, ch: ChannelId, body: Vec<u8>) -> Envelope {
        Envelope {
            v: VERSION,
            from: self.identity.id().to_string(),
            to: to.to_owned(),
            kind: kind.to_owned(),
            seq,
            ch: Some(ch),
            body,
        }
    }

    /// Pairs with the receiver of a world by link, and gives the transport.
    fn pair(&self, world: &mut World, rng: &mut Rng) -> (ChannelId, Transport) {
        let ch = ChannelId(rng.bytes());
        let link = world.link();
        let to = link.receiver.to_string();
        let prologue = prologue(Pattern::Qr, self.identity.id(), &link.receiver, &ch);
        let psk = Psk::from_link(&link.secret);
        let mut noise =
            Handshake::initiator(Pattern::Qr, &prologue, &self.local(), None, Some(&psk), rng)
                .unwrap();
        let first = Map::new()
            .with("n", noise.write(b"").unwrap().as_slice())
            .with("p", "qr");
        world.inject_to_receiver(&self.envelope(&to, kind::HS_1, 0, ch, first.encode()));
        let answer = world
            .log
            .iter()
            .rfind(|e| e.kind == kind::HS_2 && e.ch == Some(ch))
            .unwrap();
        noise
            .read(Map::decode(&answer.body).unwrap().bytes("n").unwrap())
            .unwrap();
        let last = Map::new().with("n", noise.write(&self.payload()).unwrap().as_slice());
        world.inject_to_receiver(&self.envelope(&to, kind::HS_3, 0, ch, last.encode()));
        (ch, noise.into_transport().unwrap())
    }
}

fn say(peer: &Peer, world: &mut World, ch: ChannelId, transport: &mut Transport, plaintext: &[u8]) {
    let to = world.receiver.identity.id().to_string();
    let (seq, body) = transport.seal(plaintext).unwrap();
    world.inject_to_receiver(&peer.envelope(&to, kind::MSG, seq, ch, body));
}

#[test]
fn damaged_frames_neither_break_nor_block_either_engine() {
    for seed in seeds(12) {
        let mut rng = Rng::seeded_for_tests(1000 + seed);
        let mut world = World::new(seed);
        let friend = world.paired_sender("friend");
        let code = world.code();
        let by_code = world.code_target(code);
        world.sender("typed", by_code);
        world.run(SECOND);
        // Everything that was said so far, and what a relay says.
        let mut frames: Vec<Vec<u8>> = world
            .log
            .iter()
            .map(|envelope| envelope.encode().unwrap())
            .collect();
        for kind in [
            "relay.challenge",
            "relay.ready",
            "relay.peer",
            "relay.error",
            "relay.token",
        ] {
            for to in [
                world.receiver.identity.id(),
                world.senders[friend].identity.id(),
            ] {
                let body = Map::new()
                    .with("id", to.as_str())
                    .with("online", true)
                    .with("token", "t")
                    .with("expires", 1)
                    .with("ping", 0)
                    .with("nonce", &[1; 32])
                    .with("time", u64::MAX)
                    .with("code", "peer_offline")
                    .with("re", Map::new().with("ch", &[1; 16]).with("seq", 1));
                let envelope = Envelope {
                    v: 1,
                    from: "relay".to_owned(),
                    to: to.to_string(),
                    kind: kind.to_owned(),
                    seq: 0,
                    ch: None,
                    body: body.encode(),
                };
                frames.push(envelope.encode().unwrap());
            }
        }
        for _ in 0..1500 {
            let mut bytes = frames[rng.below(frames.len() as u32) as usize].clone();
            match rng.below(3) {
                0 => damage(&mut rng, &mut bytes),
                1 => {
                    let mut envelope = Envelope::decode(&bytes).unwrap();
                    if chance(&mut rng, 2) {
                        damage(&mut rng, &mut envelope.body);
                    } else if let Ok(body) = Map::decode(&envelope.body) {
                        envelope.body = damaged_map(&mut rng, &body, 2).encode();
                    }
                    if chance(&mut rng, 3) {
                        envelope.ch = Some(ChannelId(rng.bytes()));
                    }
                    if chance(&mut rng, 3) {
                        envelope.seq = u64::from_le_bytes(rng.bytes());
                    }
                    bytes = envelope.encode().unwrap_or_default();
                }
                _ => {}
            }
            let frame = match rng.below(50) {
                0 => Frame::Text(String::from_utf8_lossy(&bytes).into_owned()),
                1 => Frame::Text("pong".to_owned()),
                _ => Frame::Binary(bytes),
            };
            if chance(&mut rng, 2) {
                world.feed_receiver(frame);
            } else {
                world.feed_sender(friend, frame);
            }
            if chance(&mut rng, 20) {
                world.run(rng.below(3000).into());
            }
        }
        // Someone may have forged a `relay.challenge` or worse, and both have found
        // their way back.
        world.run(200 * SECOND);
        assert_eq!(
            world.senders[friend].engine.phase(),
            Phase::Ready,
            "seed {seed}"
        );
        assert_eq!(world.ask(friend, Body::Ping), Ok(Body::Ok), "seed {seed}");
    }
}

#[test]
fn a_sender_with_keys_cannot_break_the_receiver() {
    for seed in seeds(12) {
        let mut rng = Rng::seeded_for_tests(2000 + seed);
        let mut world = World::new(seed);
        let friend = world.paired_sender("friend");
        let peer = Peer::new(&mut rng);
        let (mut ch, mut transport) = peer.pair(&mut world, &mut rng);
        for _ in 0..1500 {
            let plaintext = nonsense(&mut rng);
            say(&peer, &mut world, ch, &mut transport, &plaintext);
            if let Some(prompt) = world.receiver.engine.prompt()
                && chance(&mut rng, 5)
            {
                world
                    .receiver
                    .engine
                    .answer(world.now, prompt.id, true, None);
            }
            if chance(&mut rng, 100) {
                world.run(rng.below(40_000).into());
            }
            if chance(&mut rng, 60) {
                (ch, transport) = peer.pair(&mut world, &mut rng);
            }
        }
        world.run(100 * SECOND);
        assert_eq!(world.ask(friend, Body::Ping), Ok(Body::Ok), "seed {seed}");
    }
}

#[test]
fn a_receiver_with_keys_cannot_break_a_sender() {
    for seed in seeds(60) {
        let mut rng = Rng::seeded_for_tests(3000 + seed);
        let peer = Peer::new(&mut rng);
        let secret = rng.bytes();
        let link = PairingLink {
            receiver: peer.identity.id().clone(),
            relay: None,
            direct: vec!["10.0.0.9:1".to_owned()],
            secret: contrail_core::pairing::PairingSecret::from_bytes(secret),
        };
        let psk = Psk::from_link(&link.secret);
        let identity = Identity::generate_with(&mut rng);
        let me = identity.id().clone();
        let mut now = 0;
        let mut sender = SenderLink::with_rng(
            identity,
            profile("phone"),
            Target::Link(link),
            now,
            rng.fork(),
        );
        let mut socket = None;
        let mut waiting: Option<(ChannelId, Handshake)> = None;
        let mut channel: Option<(ChannelId, Transport)> = None;
        let mut heard = 0;
        for _ in 0..400 {
            while let Some(output) = sender.poll() {
                match output {
                    SenderOutput::Open { socket: opened, .. } => {
                        socket = Some(opened);
                        sender.opened(now, opened);
                    }
                    SenderOutput::Close { socket: closed, .. } if socket == Some(closed) => {
                        socket = None
                    }
                    SenderOutput::Send {
                        socket,
                        frame: Frame::Binary(bytes),
                    } => {
                        let envelope = Envelope::decode(&bytes).unwrap();
                        let ch = envelope.ch.unwrap();
                        let body = Map::decode(&envelope.body);
                        let Ok(body) = body else { continue };
                        if envelope.kind == kind::HS_3 {
                            if let Some((ch, mut noise)) =
                                waiting.take_if(|(other, _)| *other == ch)
                            {
                                noise.read(body.bytes("n").unwrap()).unwrap();
                                channel = Some((ch, noise.into_transport().unwrap()));
                            }
                            continue;
                        } else if envelope.kind != kind::HS_1 {
                            continue;
                        }
                        let ik = body.text("p") == Ok("ik");
                        let pattern = if ik { Pattern::Ik } else { Pattern::Qr };
                        let prologue = prologue(pattern, &me, peer.identity.id(), &ch);
                        let psk = (!ik).then_some(&psk);
                        let mut noise =
                            Handshake::responder(pattern, &prologue, &peer.local(), psk, &mut rng)
                                .unwrap();
                        noise.read(body.bytes("n").unwrap()).unwrap();
                        let payload = if ik { vec![] } else { peer.payload() };
                        let body = Map::new().with("n", noise.write(&payload).unwrap().as_slice());
                        if ik {
                            channel = Some((ch, noise.into_transport().unwrap()));
                        } else {
                            waiting = Some((ch, noise));
                        }
                        let answer = peer.envelope(me.as_str(), kind::HS_2, 0, ch, body.encode());
                        sender.frame(now, socket, Frame::Binary(answer.encode().unwrap()));
                    }
                    _ => {}
                }
            }
            if let (Some(socket), Some((ch, transport))) = (socket, &mut channel) {
                let (seq, body) = transport.seal(&nonsense(&mut rng)).unwrap();
                let message = peer.envelope(me.as_str(), kind::MSG, seq, *ch, body);
                sender.frame(now, socket, Frame::Binary(message.encode().unwrap()));
                heard += 1;
            }
            if chance(&mut rng, 6) {
                let all = messages();
                sender.send(now, all[rng.below(all.len() as u32) as usize].clone());
            }
            now += u64::from(rng.below(700));
            if sender.deadline().is_some_and(|at| at <= now) {
                sender.tick(now);
            }
        }
        assert!(
            heard > 0,
            "seed {seed}: the sender never got as far as a channel"
        );
    }
}

#[test]
fn a_relay_that_answers_nonsense_over_http_breaks_nothing() {
    let mut rng = Rng::seeded_for_tests(5);
    let mut world = World::new(5);
    for round in 0..300 {
        let answer = r#"{"code":"K7","ttl":600,"iceServers":[{"urls":["turn:a"]}],"deviceId":"x"}"#;
        let mut body = answer.as_bytes().to_vec();
        damage(&mut rng, &mut body);
        let status = [200, 200, 401, 403, 404, 429, 500][rng.below(7) as usize];
        let response = HttpResponse {
            status,
            retry_after: Some(u64::MAX),
            body,
        };
        world.receiver.engine.fetch_ice_servers(world.now);
        world.receiver.engine.rotate(world.now);
        for id in round..round + 5 {
            world
                .receiver
                .engine
                .http_done(world.now, id, Some(response.clone()));
        }
        world.run(rng.below(2000).into());
    }
    world.run(2 * 60 * 60 * SECOND);
    assert!(world.receiver.offer().code.is_some());
    world.paired_sender("friend");
}

/// Three senders, one receiver, and a network that loses, repeats, delays and cuts.
fn simulate(seed: u64) {
    let mut rng = Rng::seeded_for_tests(seed);
    let policy = Policy {
        rotate_code: false,
        ..Policy::default()
    };
    let mut world = World::with_settings(
        seed,
        Settings {
            policy,
            ..settings()
        },
    );
    for name in ["Alice", "Bob", "Carol"] {
        world.paired_sender(name);
    }
    world.meddler = Some(Box::new(|_, rng| match rng.below(10) {
        0 => vec![],
        1 => vec![rng.below(300).into(), rng.below(300).into()],
        2 => vec![rng.below(2_000).into()],
        _ => vec![0],
    }));
    let mut names = 0;
    for _ in 0..400 {
        let sender = rng.below(3) as usize;
        let current = world.senders[sender]
            .status()
            .and_then(|status| status.session.as_ref())
            .map(|s| s.sid.clone());
        let command = match rng.below(24) {
            0..=2 => {
                names += 1;
                let mode = if chance(&mut rng, 3) {
                    Mode::Mirror
                } else {
                    Mode::Url
                };
                Some(Body::SessionOpen(SessionOpen {
                    sid: SessionId::parse(&format!("session-{names}")).unwrap(),
                    mode,
                    takeover: current.filter(|_| chance(&mut rng, 2)),
                    title: Some(format!("title {names}")),
                }))
            }
            3..=5 => current.map(|sid| {
                Body::MediaLoad(MediaLoad {
                    sid,
                    source: MediaSource::Url("https://a/b".to_owned()),
                    mime: None,
                    title: None,
                    poster: None,
                    start_at: Some(rng.below(500_000).into()),
                    paused: chance(&mut rng, 3),
                })
            }),
            6 => Some(Body::Play { sid: None }),
            7 => Some(Body::Pause { sid: current }),
            8 => Some(Body::Seek {
                position: rng.below(600_000).into(),
                sid: None,
            }),
            9..=10 => Some(Body::Volume {
                level: Some(rng.below(101) as u8),
                muted: None,
            }),
            11 => Some(Body::Stop { sid: None }),
            12 => current.map(|sid| {
                let generation = 1 + u64::from(rng.below(4));
                Body::RtcOffer(RtcDescription {
                    sid,
                    generation,
                    sdp: "v=0".to_owned(),
                })
            }),
            13 => {
                world.cut_sender(sender, None);
                None
            }
            14 => {
                world.cut_receiver([None, Some(1001), Some(4002)][rng.below(3) as usize]);
                None
            }
            15 => {
                world.relay_up = chance(&mut rng, 2);
                None
            }
            16 if chance(&mut rng, 4) => {
                world.restart_receiver(rng.below(5_000).into());
                None
            }
            17 => {
                let covered = chance(&mut rng, 2);
                world.receiver.engine.cover(world.now, covered);
                None
            }
            18 => {
                let state = match rng.below(4) {
                    0 => PlayerState::Buffering,
                    1 => PlayerState::Ended,
                    2 => PlayerState::Error {
                        code: ErrorCode::Format,
                        message: "x".to_owned(),
                    },
                    _ => PlayerState::Playing,
                };
                world.player(state);
                None
            }
            19 => {
                world.receiver.engine.end_session(world.now);
                None
            }
            _ => None,
        };
        if let Some(command) = command {
            world.senders[sender].engine.send(world.now, command);
        }
        let most = if chance(&mut rng, 20) { 90_000 } else { 1_500 };
        world.run(rng.below(most).into());
    }

    // The network recovers, and every message arrives from now on.
    world.meddler = None;
    world.relay_up = true;
    world.receiver.engine.cover(world.now, false);
    world.run(90 * SECOND);
    for sender in 0..3 {
        let louder = Body::Volume {
            level: Some(sender as u8),
            muted: None,
        };
        let answer = world.ask(sender, louder);
        if answer != Ok(Body::Ok) {
            let node = &world.senders[sender];
            let events: Vec<_> = node.events.iter().rev().take(12).collect();
            eprintln!(
                "now {} phase {:?} deadline {:?} {events:#?}",
                world.now,
                node.engine.phase(),
                node.engine.deadline()
            );
        }
        assert_eq!(answer, Ok(Body::Ok), "seed {seed}, sender {sender}");
    }
    world.run(SECOND);
    let shown = world.receiver.engine.status(world.now);
    for (at, sender) in world.senders.iter().enumerate() {
        let seen = sender.status().unwrap();
        assert!(
            sender.is_ready(),
            "seed {seed}, sender {at}: {:?}",
            sender.engine.phase()
        );
        assert!(
            sender.saved.is_some() && !sender.forgotten,
            "seed {seed}, sender {at}"
        );
        assert_eq!(
            (
                seen.rev,
                seen.state,
                &seen.session,
                seen.volume,
                &seen.hidden,
                &seen.error
            ),
            (
                shown.rev,
                shown.state,
                &shown.session,
                shown.volume,
                &shown.hidden,
                &shown.error
            ),
            "seed {seed}, sender {at}"
        );
    }
    assert_eq!(world.receiver.engine.devices().len(), 3);
    assert_eq!(shown.volume.level, 2);
}

#[test]
fn after_any_schedule_everyone_agrees_again() {
    for seed in seeds(40) {
        simulate(seed);
    }
}
