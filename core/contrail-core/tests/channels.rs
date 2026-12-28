//! Channels: loss, resuming, replays, splices, limits, and two ways to one receiver.
#![allow(clippy::unwrap_used)]

use std::{cell::RefCell, rc::Rc};

use contrail_core::{
    Millis,
    cbor::Map,
    envelope::{Envelope, kind},
    identity::Identity,
    ids::{ChannelId, DeviceId, SessionId},
    message::{Body, MediaLoad, MediaSource, Mode, PairState, PlaybackState, SessionOpen},
    receiver::{PlayerState, Policy, ReceiverEvent, RelayState, Settings},
    sender::{Failure, Frame, Path, Phase, SenderEvent, SocketId, Target},
};
use contrail_testkit::{World, settings};

const SECOND: Millis = 1_000;
const MINUTE: Millis = 60 * SECOND;

fn open(sid: &str) -> Body {
    Body::SessionOpen(SessionOpen {
        sid: SessionId::parse(sid).unwrap(),
        mode: Mode::Url,
        takeover: None,
        title: None,
    })
}

/// Lets a waiting sender in, if there is one.
fn allow(world: &mut World) {
    if let Some(prompt) = world.receiver.engine.prompt() {
        world
            .receiver
            .engine
            .answer(world.now, prompt.id, true, None);
    }
}

fn hints(world: &World) -> usize {
    world
        .log
        .iter()
        .filter(|envelope| envelope.kind == kind::BYE)
        .count()
}

/// Cuts the sender off the moment the nth envelope of an opening is sent, which loses
/// that envelope too, and checks that both come to an agreement afterwards.
fn lose_nth(seed: u64, nth: usize, paired: bool, by_receiver: bool) -> (Phase, usize) {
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
    let sender = if paired {
        let first = world.paired_sender("phone");
        world.senders[first].engine.close(world.now);
        world.run(SECOND);
        None
    } else {
        Some(())
    };
    let count = Rc::new(RefCell::new(0));
    let counter = count.clone();
    world.meddler = Some(Box::new(move |_, _| {
        *counter.borrow_mut() += 1;
        if *counter.borrow() == nth {
            vec![]
        } else {
            vec![0]
        }
    }));
    let sender = match sender {
        None => world.link_again(0),
        Some(()) => {
            let target = Target::Link(world.link());
            world.sender("phone", target)
        }
    };
    let mut cut = false;
    for _ in 0..400 {
        if !cut && *count.borrow() >= nth {
            cut = true;
            if by_receiver {
                world.cut_receiver(None);
            } else {
                world.cut_sender(sender, None);
            }
        }
        world.run(50);
        if world
            .receiver
            .engine
            .prompt()
            .is_some_and(|_| world.now.is_multiple_of(500))
        {
            allow(&mut world);
        }
    }
    (world.senders[sender].engine.phase(), *count.borrow())
}

#[test]
fn an_opening_survives_the_loss_of_any_message() {
    for by_receiver in [false, true] {
        for paired in [false, true] {
            // The second number says how many messages there were, so that the loop
            // covers all of them.
            let mut nth = 1;
            loop {
                let (phase, sent) = lose_nth(nth as u64, nth, paired, by_receiver);
                assert_eq!(
                    phase,
                    Phase::Ready,
                    "message {nth}, paired {paired}, cut at the receiver {by_receiver}"
                );
                if nth >= sent.min(14) {
                    break;
                }
                nth += 1;
            }
            assert!(nth >= 9, "an opening has more messages than {nth}");
        }
    }
}

#[test]
fn a_typed_code_is_tested_once_whatever_is_lost() {
    for nth in 1..=8 {
        let mut world = World::new(nth as u64);
        let mut count = 0;
        world.meddler = Some(Box::new(move |_, _| {
            count += 1;
            if count == nth { vec![] } else { vec![0] }
        }));
        let target = world.code_target(world.code());
        let sender = world.sender("phone", target);
        for _ in 0..200 {
            world.run(100);
            if world.now.is_multiple_of(1_000) {
                allow(&mut world);
            }
        }
        let guesses = world
            .log
            .iter()
            .filter(|envelope| envelope.kind == kind::HS_1)
            .filter(|envelope| envelope.body.windows(4).any(|bytes| bytes == b"code"))
            .count();
        assert!(guesses <= 1, "message {nth}: {guesses} guesses");
        let node = &world.senders[sender];
        assert!(
            node.is_ready() || node.failure() == Some(&Failure::Timeout),
            "message {nth}: {:?}",
            node.failure()
        );
    }
}

#[test]
fn a_channel_goes_on_over_a_new_socket() {
    let mut world = World::new(1);
    let sender = world.paired_sender("phone");
    world.ask(sender, open("session-1")).unwrap();
    let handshakes = |world: &World| world.log.iter().filter(|e| e.kind == kind::HS_1).count();
    let before = handshakes(&world);

    world.cut_sender(sender, None);
    world.run(100);
    assert_eq!(world.senders[sender].engine.phase(), Phase::Reconnecting);
    // A command waits for the connection.
    let id = world.senders[sender].engine.send(
        world.now,
        Body::Volume {
            level: Some(7),
            muted: None,
        },
    );
    world.run(3 * SECOND);
    assert!(world.senders[sender].is_ready());
    assert_eq!(world.senders[sender].answer(id), Some(&Ok(Body::Ok)));
    assert_eq!(world.senders[sender].status().unwrap().volume.level, 7);

    // The receiver's own socket, for a moment and for longer than the relay waits.
    world.cut_receiver(None);
    world.run(3 * SECOND);
    assert!(world.ask(sender, Body::Ping).is_ok());
    world.relay_up = false;
    world.cut_receiver(None);
    world.run(20 * SECOND);
    let presence = |world: &World| {
        world.senders[sender]
            .events
            .iter()
            .rev()
            .find_map(|event| match event {
                SenderEvent::Presence { online } => Some(*online),
                _ => None,
            })
    };
    assert_eq!(presence(&world), Some(false));
    world.relay_up = true;
    world.run(30 * SECOND);
    assert_eq!(presence(&world), Some(true));
    assert!(world.senders[sender].is_ready());
    assert_eq!(
        handshakes(&world),
        before,
        "it is the same channel all along"
    );
}

#[test]
fn what_happened_while_a_sender_was_away_is_told() {
    let mut world = World::new(2);
    let (away, there) = (world.paired_sender("away"), world.paired_sender("there"));
    world.cut_sender(away, None);
    world.relay_up = false;
    world.run(5 * SECOND);
    let id = world.senders[there]
        .engine
        .send(world.now, open("session-1"));
    world.run(SECOND);
    assert_eq!(world.senders[there].answer(id), Some(&Ok(Body::Ok)));
    assert!(world.senders[away].status().unwrap().session.is_none());
    world.relay_up = true;
    world.run(15 * SECOND);
    let status = world.senders[away].status().unwrap();
    assert_eq!(status.session.as_ref().unwrap().owner_name, "there");
    assert_eq!(status.rev, world.receiver.engine.status(world.now).rev);
}

#[test]
fn a_channel_that_is_gone_is_made_again_without_a_code() {
    let mut world = World::new(3);
    let sender = world.paired_sender("phone");
    world.cut_sender(sender, None);
    world.relay_up = false;
    world.run(3 * MINUTE);
    world.relay_up = true;
    world.run(40 * SECOND);
    assert!(world.senders[sender].is_ready());

    // After a restart the receiver knows the sender and not the channel.
    world.restart_receiver(SECOND);
    world.run(10 * SECOND);
    assert!(world.senders[sender].is_ready());
    assert!(world.ask(sender, open("session-1")).is_ok());
}

#[test]
fn lost_messages_are_noticed_and_made_up_for() {
    let mut world = World::new(4);
    let (alice, bob) = (world.paired_sender("Alice"), world.paired_sender("Bob"));
    let to = world.senders[bob].identity.id().to_string();
    // Three messages in a row never reach Bob, and nobody closes a socket.
    let mut left = 3;
    world.meddler = Some(Box::new(move |envelope, _| {
        if envelope.to == to && left > 0 {
            left -= 1;
            return vec![];
        }
        vec![0]
    }));
    world.ask(alice, open("session-1")).unwrap();
    world
        .ask(
            alice,
            Body::Volume {
                level: Some(5),
                muted: None,
            },
        )
        .unwrap();
    world
        .ask(
            alice,
            Body::Volume {
                level: Some(6),
                muted: None,
            },
        )
        .unwrap();
    assert_eq!(world.senders[bob].status().unwrap().volume.level, 100);
    world
        .ask(
            alice,
            Body::Volume {
                level: Some(7),
                muted: None,
            },
        )
        .unwrap();
    world.run(SECOND);
    let last = world
        .log
        .iter()
        .rev()
        .take(6)
        .filter(|e| e.kind == kind::MSG)
        .count();
    assert!(last >= 5, "Bob has asked how things stand");
    let status = world.senders[bob].status().unwrap();
    assert_eq!((status.volume.level, status.session.is_some()), (7, true));
}

#[test]
fn a_replayed_hello_from_a_paired_device_shows_and_changes_nothing() {
    let mut world = World::new(5);
    let sender = world.paired_sender("phone");
    let again = world.link_again(sender);
    world.run(SECOND);
    let old = world
        .log
        .iter()
        .rev()
        .find(|envelope| envelope.kind == kind::HS_1)
        .cloned()
        .unwrap();
    world.senders[sender].engine.close(world.now);
    world.senders[again].engine.close(world.now);
    world.run(2 * MINUTE);

    let stored = world.receiver.stored.clone();
    let events = world.receiver.events.len();
    let answers = world.log.len();
    for _ in 0..5 {
        world.inject_to_receiver(&old);
    }
    world.run(5 * SECOND);
    let relevant = |event: &&ReceiverEvent| !matches!(event, ReceiverEvent::Token(_));
    assert_eq!(
        world.receiver.events[events..]
            .iter()
            .filter(relevant)
            .count(),
        0
    );
    assert_eq!(world.receiver.stored, stored);
    assert_eq!(
        world.log.len(),
        answers + 1,
        "the same channel ID is answered once"
    );
    assert!(!world.receiver.engine.devices()[0].connected);
    // The half-open channel goes after ten seconds, and can be made again.
    world.run(6 * SECOND);
    world.inject_to_receiver(&old);
    world.run(SECOND);
    assert_eq!(world.log.len(), answers + 2);
}

#[test]
fn a_damaged_handshake_is_over_and_gets_no_answer() {
    let mut world = World::new(24);
    let sender = world.paired_sender("phone");
    let again = world.link_again(sender);
    world.run(SECOND);
    let old = world
        .log
        .iter()
        .rfind(|e| e.kind == kind::HS_1)
        .cloned()
        .unwrap();
    let mut damaged = Envelope {
        ch: Some(ChannelId([7; 16])),
        ..old
    };
    let before = world.log.len();
    world.inject_to_receiver(&damaged);
    damaged.body.truncate(60);
    world.inject_to_receiver(&damaged);
    assert_eq!(world.log.len(), before);
    assert!(world.senders[again].is_ready());

    // A sender that is answered by someone without the key tries again.
    let mut first = true;
    world.meddler = Some(Box::new(move |envelope, _| {
        if envelope.kind == kind::HS_2 && std::mem::take(&mut first) {
            vec![]
        } else {
            vec![0]
        }
    }));
    let third = world.link_again(sender);
    world.run(200);
    let mut answer = world
        .log
        .iter()
        .rfind(|e| e.kind == kind::HS_2)
        .cloned()
        .unwrap();
    answer.body[20] ^= 1;
    world.inject_to_sender(third, &answer);
    assert!(!world.senders[third].is_ready());
    world.run(2 * SECOND);
    assert!(
        world.senders[third].is_ready(),
        "without waiting for ten seconds"
    );
}

#[test]
fn many_half_open_channels_do_not_push_out_a_real_one() {
    let mut world = World::new(6);
    let sender = world.paired_sender("phone");
    let identity = world.senders[sender].identity.clone();
    let pairing = world.senders[sender].saved.clone().unwrap();
    // Handshakes that nobody goes on with.
    world.meddler = Some(Box::new(|envelope, _| {
        if envelope.kind == kind::MSG {
            vec![]
        } else {
            vec![0]
        }
    }));
    for _ in 0..40 {
        let target = Target::Paired {
            pairing: pairing.clone(),
            direct: vec![],
        };
        world.sender_with(identity.clone(), "ghost", target);
        world.run(50);
    }
    world.meddler = None;
    assert_eq!(world.ask(sender, Body::Ping), Ok(Body::Ok));
}

#[test]
fn a_fifth_channel_takes_the_place_of_the_quietest() {
    let mut world = World::new(7);
    let first = world.paired_sender("phone");
    let mut tabs = vec![first];
    for _ in 0..3 {
        tabs.push(world.link_again(first));
        world.run(SECOND);
    }
    // The first has cast something last, but the second has been quiet the longest.
    world.ask(first, Body::Ping).unwrap();
    let fifth = world.link_again(first);
    world.run(SECOND);
    assert!(world.senders[fifth].is_ready());
    assert!(matches!(
        world.senders[tabs[1]].failure(),
        Some(Failure::Closed(_))
    ));
    for tab in [tabs[0], tabs[2], tabs[3]] {
        assert!(world.senders[tab].is_ready());
    }
}

#[test]
fn a_channel_that_carries_a_mirror_is_not_the_one_to_go() {
    let mut world = World::new(8);
    let first = world.paired_sender("phone");
    let mirror = Body::SessionOpen(SessionOpen {
        sid: SessionId::parse("mirror-1").unwrap(),
        mode: Mode::Mirror,
        takeover: None,
        title: None,
    });
    world.ask(first, mirror).unwrap();
    let offer = contrail_core::message::RtcDescription {
        sid: SessionId::parse("mirror-1").unwrap(),
        generation: 1,
        sdp: "offer".to_owned(),
    };
    world.ask(first, Body::RtcOffer(offer)).unwrap();
    let tabs: Vec<usize> = (0..4)
        .map(|_| {
            let tab = world.link_again(first);
            world.run(SECOND);
            tab
        })
        .collect();
    assert!(world.senders[first].is_ready());
    assert!(!world.senders[tabs[0]].is_ready());
    assert_eq!(
        world.receiver.engine.status(world.now).state,
        PlaybackState::Playing
    );
}

#[test]
fn a_full_receiver_lets_the_unapproved_go_first() {
    let settings = Settings {
        max_channels: 16,
        ..settings()
    };
    let mut world = World::with_settings(9, settings);
    let friends: Vec<usize> = (0..14)
        .map(|i| world.paired_sender(&format!("friend {i}")))
        .collect();
    let strangers: Vec<usize> = (0..4)
        .map(|i| {
            let target = Target::Link(world.link());
            let sender = world.sender(&format!("stranger {i}"), target);
            world.run(SECOND);
            sender
        })
        .collect();
    let gone = |sender: &usize| world.senders[*sender].failure().is_some();
    assert!(!friends.iter().any(gone), "nobody who was let in has to go");
    assert_eq!(strangers.iter().filter(|sender| gone(sender)).count(), 2);
}

/// Everything a bad relay can do to envelopes without knowing a key.
#[test]
fn envelopes_from_elsewhere_are_not_taken_for_this_channel() {
    let mut world = World::new(10);
    let (alice, bob) = (world.paired_sender("Alice"), world.paired_sender("Bob"));
    let id = |world: &World, sender: usize| world.senders[sender].identity.id().to_string();
    let (alice_id, bob_id) = (id(&world, alice), id(&world, bob));
    world
        .ask(
            alice,
            Body::Volume {
                level: Some(10),
                muted: None,
            },
        )
        .unwrap();
    let from_alice = |world: &World| {
        world
            .log
            .iter()
            .rfind(|e| e.kind == kind::MSG && e.from == alice_id)
            .cloned()
            .unwrap()
    };
    let of_bob = world
        .log
        .iter()
        .rfind(|e| e.kind == kind::MSG && e.from == bob_id)
        .cloned()
        .unwrap();
    let request = from_alice(&world);
    world
        .ask(
            alice,
            Body::Volume {
                level: Some(20),
                muted: None,
            },
        )
        .unwrap();

    let next = from_alice(&world).seq + 1;
    let mut damaged = Envelope {
        seq: next,
        ..request.clone()
    };
    damaged.body[3] ^= 1;
    for forged in [
        request.clone(),
        Envelope {
            seq: next,
            ..request.clone()
        },
        Envelope {
            seq: u64::MAX,
            ..request.clone()
        },
        Envelope {
            from: bob_id.clone(),
            ..request.clone()
        },
        Envelope {
            ch: of_bob.ch,
            from: bob_id.clone(),
            seq: of_bob.seq + 1,
            ..request.clone()
        },
        damaged,
        Envelope {
            body: vec![],
            seq: next,
            ..request.clone()
        },
    ] {
        world.inject_to_receiver(&forged);
    }
    assert_eq!(world.receiver.engine.status(world.now).volume.level, 20);
    // Both channels work as before.
    assert_eq!(world.ask(alice, Body::Ping), Ok(Body::Ok));
    assert_eq!(world.ask(bob, Body::Ping), Ok(Body::Ok));

    // The same towards a sender: a status for Bob is none for Alice.
    let status = world
        .log
        .iter()
        .rfind(|e| e.kind == kind::MSG && e.to == bob_id)
        .cloned()
        .unwrap();
    let before = world.senders[alice].events.len();
    world.inject_to_sender(
        alice,
        &Envelope {
            to: alice_id,
            ..status.clone()
        },
    );
    world.inject_to_sender(alice, &status);
    assert_eq!(world.senders[alice].events.len(), before);
}

#[test]
fn a_handshake_cannot_be_moved_to_another_pair_of_devices() {
    let mut world = World::new(11);
    let target = Target::Link(world.link());
    world.sender("Alice", target);
    world.run(SECOND);
    let first = world
        .log
        .iter()
        .find(|envelope| envelope.kind == kind::HS_1)
        .cloned()
        .unwrap();
    let stranger = Identity::generate().id().to_string();
    for spliced in [
        Envelope {
            from: stranger,
            ..first.clone()
        },
        Envelope {
            ch: Some(ChannelId([9; 16])),
            ..first
        },
    ] {
        let before = hints(&world);
        world.inject_to_receiver(&spliced);
        assert_eq!(hints(&world), before + 1, "it does not decrypt");
    }
}

#[test]
fn a_reordered_message_is_dropped_and_asked_for_again() {
    let mut world = World::new(12);
    let sender = world.paired_sender("phone");
    let to = world.senders[sender].identity.id().to_string();
    let mut count = 0;
    world.meddler = Some(Box::new(move |envelope, _| {
        if envelope.to != to {
            return vec![0];
        }
        count += 1;
        if count % 3 == 1 {
            vec![25, 60]
        } else {
            vec![0]
        }
    }));
    for level in 0..20 {
        world.senders[sender].engine.send(
            world.now,
            Body::Volume {
                level: Some(level),
                muted: None,
            },
        );
        world.run(15);
    }
    world.meddler = None;
    world.run(20 * SECOND);
    world.ask(sender, Body::StatusGet).unwrap();
    assert_eq!(world.senders[sender].status().unwrap().volume.level, 19);
    assert!(world.senders[sender].is_ready());
}

#[test]
fn a_forged_goodbye_only_costs_a_question() {
    let mut world = World::new(13);
    let sender = world.paired_sender("phone");
    let last = world
        .log
        .iter()
        .rfind(|e| e.kind == kind::MSG)
        .cloned()
        .unwrap();
    let (me, tv) = (
        world.senders[sender].identity.id().to_string(),
        last.to.clone(),
    );
    let tv = if tv == me { last.from.clone() } else { tv };
    for reason in [
        "unpaired",
        "unknown_channel",
        "bad_code",
        "busy",
        "nonsense",
    ] {
        let body = contrail_core::cbor::Map::new()
            .with("reason", reason)
            .encode();
        let bye = Envelope {
            kind: kind::BYE.to_owned(),
            seq: 0,
            body,
            ..last.clone()
        };
        world.inject_to_sender(
            sender,
            &Envelope {
                from: tv.clone(),
                to: me.clone(),
                ..bye.clone()
            },
        );
        world.run(SECOND);
        world.inject_to_receiver(&Envelope {
            from: me.clone(),
            to: tv.clone(),
            ..bye
        });
        world.run(SECOND);
        assert!(world.senders[sender].is_ready(), "{reason}");
        assert!(world.senders[sender].saved.is_some());
    }
    assert_eq!(hints(&world), 0, "a goodbye is not answered with another");
}

#[test]
fn a_message_from_nowhere_is_answered_once_a_second() {
    let mut world = World::new(14);
    let sender = world.paired_sender("phone");
    let last = world
        .log
        .iter()
        .rfind(|e| e.kind == kind::MSG && e.from == world.senders[sender].identity.id().as_str())
        .cloned()
        .unwrap();
    for i in 0..10 {
        world.inject_to_receiver(&Envelope {
            ch: Some(ChannelId([i; 16])),
            ..last.clone()
        });
        world.run(250);
    }
    assert_eq!(hints(&world), 3);
}

#[test]
fn another_version_is_told_which_one_is_spoken() {
    let mut world = World::new(15);
    let sender = world.paired_sender("phone");
    let last = world
        .log
        .iter()
        .rfind(|e| e.kind == kind::MSG && e.from == world.senders[sender].identity.id().as_str())
        .cloned()
        .unwrap();
    world.inject_to_receiver(&Envelope {
        v: 2,
        kind: "hs.9".to_owned(),
        ..last.clone()
    });
    let answer = world.log.last().unwrap();
    assert_eq!((answer.kind.as_str(), answer.v), (kind::BYE, 1));
    let body = contrail_core::cbor::Map::decode(&answer.body).unwrap();
    assert_eq!(
        (body.text("reason"), body.uints("proto")),
        (Ok("unsupported"), Ok(vec![1]))
    );
    let before = world.log.len();
    world.inject_to_receiver(&Envelope {
        v: 2,
        kind: kind::BYE.to_owned(),
        ..last.clone()
    });
    world.inject_to_receiver(&Envelope {
        kind: "hs.9".to_owned(),
        ..last
    });
    assert_eq!(
        world
            .log
            .iter()
            .skip(before)
            .filter(|e| e.kind == kind::BYE)
            .count(),
        0
    );
}

fn nearby(world: &World) -> Target {
    let mut link = world.link();
    link.direct = vec![world.address()];
    Target::Link(link)
}

#[test]
fn the_direct_way_wins_when_it_works() {
    let mut world = World::new(16);
    let target = nearby(&world);
    let sender = world.sender("phone", target);
    world.run(2 * SECOND);
    allow(&mut world);
    world.run(SECOND);
    assert_eq!(world.senders[sender].engine.path(), Some(Path::Direct));
    assert!(world.log.iter().filter(|e| e.kind == kind::HS_1).count() == 1);

    // The network at home is left, and the same channel goes on through the relay.
    world.direct_up = false;
    world.cut_sender(sender, None);
    world.run(5 * SECOND);
    assert_eq!(world.senders[sender].engine.path(), Some(Path::Relay));
    assert!(world.senders[sender].is_ready());
    assert_eq!(world.log.iter().filter(|e| e.kind == kind::HS_1).count(), 1);
}

#[test]
fn the_relay_is_used_when_the_direct_way_is_a_dead_end() {
    let mut world = World::new(17);
    world.direct_up = false;
    let target = nearby(&world);
    let sender = world.sender("phone", target);
    world.run(2 * SECOND);
    allow(&mut world);
    world.run(SECOND);
    assert_eq!(world.senders[sender].engine.path(), Some(Path::Relay));
}

#[test]
fn a_paired_sender_shakes_hands_on_both_ways_and_keeps_one() {
    let mut world = World::new(18);
    let first = world.paired_sender("phone");
    world.senders[first].engine.close(world.now);
    world.run(MINUTE);
    let node = &world.senders[first];
    let (identity, pairing) = (node.identity.clone(), node.saved.clone().unwrap());
    // Direct messages are slow, so that the relay catches up.
    world.meddler = Some(Box::new(|_, _| vec![200]));
    let direct = vec![world.address()];
    let sender = world.sender_with(identity, "phone", Target::Paired { pairing, direct });
    world.run(5 * SECOND);
    assert!(world.senders[sender].is_ready());
    let before = world.log.iter().filter(|e| e.kind == kind::HS_1).count();
    assert_eq!(before, 3, "one to pair, and one on each way");
    world.run(MINUTE);
    assert!(world.senders[sender].is_ready());
    assert_eq!(world.ask(sender, Body::Ping), Ok(Body::Ok));
    assert!(world.receiver.engine.devices()[0].connected);
}

#[test]
fn a_stranger_at_the_direct_address_is_no_obstacle_for_long() {
    // Another receiver has the address now, and does not answer for this one.
    let mut world = World::new(19);
    let other = Identity::generate();
    let mut link = world.link();
    link.receiver = other.id().clone();
    link.direct = vec![world.address()];
    link.relay = None;
    let sender = world.sender("phone", Target::Link(link));
    world.run(30 * SECOND);
    assert_eq!(world.senders[sender].failure(), Some(&Failure::Offline));
}

#[test]
fn a_receiver_that_the_relay_does_not_have_is_not_waited_for_long() {
    let mut world = World::new(303);
    let mut link = world.link();
    link.receiver = Identity::generate().id().clone();
    let sender = world.sender("phone", Target::Link(link));
    // It may be restarting.
    world.run(4 * SECOND);
    assert_eq!(world.senders[sender].failure(), None);
    world.run(3 * SECOND);
    assert_eq!(world.senders[sender].failure(), Some(&Failure::Offline));
}

#[test]
fn someone_with_the_link_cannot_pose_as_the_receiver() {
    // They know the secret, and run the relay, but do not have the receiver's key.
    let mut world = World::new(20);
    let mut link = world.link();
    let real = link.receiver.clone();
    link.receiver = DeviceId::of(&Identity::generate().public().idk);
    let sender = world.sender("phone", Target::Link(link.clone()));
    world.run(500);
    // The relay passes the envelopes on under the right names, whatever they are.
    let first = world.log.iter().find(|e| e.kind == kind::HS_1).cloned();
    assert_eq!(first, None, "the relay says that nobody is there");
    assert_ne!(real, link.receiver);
    world.run(20 * SECOND);
    assert_eq!(world.senders[sender].failure(), Some(&Failure::Offline));
}

#[test]
fn a_receiver_that_was_replaced_says_so_and_waits() {
    let mut world = World::new(21);
    world.cut_receiver(Some(4001));
    world.run(SECOND);
    assert_eq!(world.receiver.engine.relay_state(), RelayState::Replaced);
    world.run(28 * SECOND);
    assert_eq!(world.receiver.engine.relay_state(), RelayState::Replaced);
    world.run(35 * SECOND);
    assert_eq!(world.receiver.engine.relay_state(), RelayState::Online);
}

#[test]
fn a_receiver_that_closes_says_goodbye_and_is_found_again() {
    let mut world = World::new(22);
    let sender = world.paired_sender("phone");
    world.receiver.engine.shut_down(world.now);
    world.run(SECOND);
    assert_eq!(world.senders[sender].engine.phase(), Phase::Reconnecting);
    assert!(world.senders[sender].saved.is_some());
    let goodbyes = |world: &World| {
        let events = world.senders[sender].events.iter();
        events.filter(|e| **e == SenderEvent::SwitchedOff).count()
    };
    assert_eq!(goodbyes(&world), 1);
    assert!(world.senders[sender].engine.is_switched_off());
    world.restart_receiver(MINUTE);
    assert!(world.senders[sender].engine.is_switched_off());
    world.run(10 * SECOND);
    assert!(world.senders[sender].is_ready());
    assert!(!world.senders[sender].engine.is_switched_off());

    // Pulling the plug says nothing.
    world.restart_receiver(MINUTE);
    assert_eq!(goodbyes(&world), 1);
    assert!(!world.senders[sender].engine.is_switched_off());
}

#[test]
fn nothing_can_be_done_before_approval() {
    let mut world = World::new(23);
    let target = Target::Link(world.link());
    let sender = world.sender("phone", target);
    world.run(SECOND);
    assert!(matches!(
        world.senders[sender].approval(),
        Some(PairState::Pending { .. })
    ));
    // The link holds back what would only be refused. It fails when its time is up.
    let id = world.senders[sender]
        .engine
        .send(world.now, open("session-1"));
    world.run(5 * SECOND);
    assert_eq!(world.senders[sender].answer(id), None);
    allow(&mut world);
    world.run(SECOND);
    assert_eq!(world.senders[sender].answer(id), Some(&Ok(Body::Ok)));
}

#[test]
fn a_display_that_restarts_in_an_instant_is_noticed() {
    let mut world = World::new(301);
    let sender = world.paired_sender("phone");
    world.ask(sender, open("aaaaaaaa1")).unwrap();
    let load = MediaLoad {
        sid: SessionId::parse("aaaaaaaa1").unwrap(),
        source: MediaSource::Url("https://a.test/v.mp4".into()),
        mime: None,
        title: None,
        poster: None,
        start_at: None,
        paused: false,
    };
    world.ask(sender, Body::MediaLoad(load)).unwrap();
    world.player(PlayerState::Playing);
    world.run(5 * SECOND);
    let state = |world: &World| world.senders[sender].status().unwrap().state;
    assert_eq!(state(&world), PlaybackState::Playing);

    // Too short for the relay to tell anyone.
    world.restart_receiver(500);
    world.run(MINUTE);
    assert_eq!(state(&world), PlaybackState::Idle);
}

#[test]
fn nobody_waits_for_a_prompt_that_is_gone() {
    // The display restarted, and nobody asked it anything since.
    let mut world = World::new(302);
    let sender = world.sender("phone", Target::Link(world.link()));
    world.run(SECOND);
    assert!(world.receiver.engine.prompt().is_some());
    world.restart_receiver(500);
    world.run(3 * MINUTE);
    assert!(world.senders[sender].failure().is_some());

    // Nothing can be reached any more.
    let mut world = World::new(303);
    let sender = world.sender("phone", Target::Link(world.link()));
    world.run(SECOND);
    world.set_relay_up(false);
    world.direct_up = false;
    world.run(5 * MINUTE);
    assert!(world.senders[sender].failure().is_some());
}

/// Someone on the network announces the display's ID with their own address.
#[test]
fn a_false_display_nearby_cannot_turn_a_paired_device_away() {
    for relay_is_there in [true, false] {
        let mut world = World::new(304);
        let paired = world.paired_sender("phone");
        let pairing = world.senders[paired].saved.clone().unwrap();
        let identity = world.senders[paired].identity.clone();
        world.senders[paired].engine.close(world.now);
        world.run(100);
        world.set_relay_up(relay_is_there);
        let direct = vec![world.address()];
        let sender = world.sender_with(identity, "phone", Target::Paired { pairing, direct });
        world.log.clear();
        world.run_until(SECOND, |world| {
            world.log.iter().any(|envelope| envelope.kind == kind::HS_1)
        });
        let hello = world.log[0].clone();
        world.direct_up = false;
        let bye = Envelope {
            from: hello.to,
            to: hello.from,
            kind: kind::BYE.into(),
            body: Map::new().with("reason", "unpaired").encode(),
            ..hello
        };
        // Direct sockets have odd numbers, and this one was the first.
        let frame = Frame::Binary(bye.encode().unwrap());
        world.senders[sender]
            .engine
            .frame(world.now, SocketId(1), frame);
        world.run(30 * SECOND);
        if relay_is_there {
            assert!(world.senders[sender].is_ready());
        } else {
            assert_eq!(world.senders[sender].failure(), Some(&Failure::Unpaired));
        }
    }
}

/// Someone presses Pause on a connection that is already dead.
#[test]
fn what_was_asked_on_a_dead_socket_is_asked_again() {
    let mut world = World::new(305);
    let sender = world.paired_sender("phone");
    world.ask(sender, open("aaaaaaaa1")).unwrap();
    world.meddler = Some(Box::new(|_, _| Vec::new()));
    let volume = Body::Volume {
        level: Some(12),
        muted: None,
    };
    let harmless = world.senders[sender].engine.send(world.now, volume);
    let stop = world.senders[sender]
        .engine
        .send(world.now, Body::Stop { sid: None });
    world.run(3 * SECOND);
    world.meddler = None;
    world.cut_sender(sender, None);
    world.run(20 * SECOND);
    assert!(matches!(
        world.senders[sender].answer(harmless),
        Some(Ok(Body::Ok))
    ));
    assert_eq!(world.senders[sender].status().unwrap().volume.level, 12);
    // This one could hit someone else's cast by now.
    assert!(matches!(world.senders[sender].answer(stop), Some(Err(_))));
    assert_eq!(
        world.senders[sender].status().unwrap().state,
        PlaybackState::Connecting
    );
}
