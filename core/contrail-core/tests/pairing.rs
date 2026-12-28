//! First contact, approval, guests and the guess budget, through a relay in memory.
#![allow(clippy::unwrap_used)]

use contrail_core::{
    Millis,
    cbor::Map,
    envelope::{Envelope, kind},
    identity::Identity,
    ids::{ChannelId, SessionId},
    message::{
        ApprovalMethod, Body, ByeReason, DenyReason, ErrorCode, Mode, PairState, SessionOpen,
    },
    pairing::TypedCode,
    receiver::{
        Approval, AskBy, OfferProblem, Policy, Receiver, ReceiverEvent, ReceiverOutput, RelayState,
        Settings,
    },
    sender::{CommandError, Failure, Path, SenderEvent, Target},
};
use contrail_testkit::{World, settings};

const MINUTE: Millis = 60_000;
const HOUR: Millis = 60 * MINUTE;

fn with_policy(seed: u64, policy: Policy) -> World {
    World::with_settings(
        seed,
        Settings {
            policy,
            ..settings()
        },
    )
}

fn by_link(world: &mut World, name: &str) -> usize {
    let target = Target::Link(world.link());
    world.sender(name, target)
}

fn by_code(world: &mut World, name: &str, code: TypedCode) -> usize {
    let target = world.code_target(code);
    world.sender(name, target)
}

/// The code on the screen with another secret half.
fn wrong(code: &TypedCode) -> TypedCode {
    let secret = if code.secret_half() == "2222" {
        "3333"
    } else {
        "2222"
    };
    TypedCode::parse(&format!("{}{secret}", code.public_half())).unwrap()
}

/// Types a wrong code, and gives how that ended.
fn guess_wrong(world: &mut World) -> Failure {
    let code = world.receiver.offer().code.unwrap();
    let sender = by_code(world, "stranger", wrong(&code));
    world.run(1_000);
    world.senders[sender].failure().unwrap().clone()
}

fn open(sid: &str) -> Body {
    Body::SessionOpen(SessionOpen {
        sid: SessionId::parse(sid).unwrap(),
        mode: Mode::Url,
        takeover: None,
        title: None,
    })
}

fn is_denied(world: &World, sender: usize, reason: DenyReason) -> bool {
    world.senders[sender].approval()
        == Some(&PairState::Denied {
            reason: reason.clone(),
        })
        && world.senders[sender].failure() == Some(&Failure::Denied(reason))
}

#[test]
fn a_scanned_link_pairs_for_good_after_approval() {
    let mut world = World::new(1);
    let sender = by_link(&mut world, "Sam's phone");
    world.run(1_000);
    assert_eq!(
        world.senders[sender].approval(),
        Some(&PairState::Pending {
            method: Some(ApprovalMethod::Number),
            timeout: Some(60)
        })
    );
    assert_eq!(world.senders[sender].saved, None);
    let prompt = world.receiver.prompt();
    assert_eq!(prompt.name, "Sam's phone");
    assert!(
        world
            .receiver
            .engine
            .answer(world.now, prompt.id, true, None)
    );
    world.run(1_000);
    assert!(world.senders[sender].is_ready());
    assert_eq!(world.senders[sender].engine.path(), Some(Path::Relay));

    let pairing = world.senders[sender].saved.clone().unwrap();
    assert!(!pairing.guest);
    assert_eq!(pairing.name, "Kitchen TV");
    assert_eq!(pairing.keys, world.receiver.identity.public());
    let devices = world.receiver.engine.devices();
    assert_eq!((devices.len(), devices[0].connected), (1, true));

    // Both sides start again, and no code is needed.
    world.senders[sender].engine.close(world.now);
    world.restart_receiver(HOUR);
    let again = world.link_again(sender);
    world.run(1_000);
    assert!(world.senders[again].is_ready());
    assert_eq!(world.receiver.engine.prompt(), None);
    assert!(world.receiver.engine.devices()[0].last_seen_at > devices[0].last_seen_at);
}

#[test]
fn a_typed_code_pairs_after_the_number_on_the_screen() {
    let mut world = World::new(2);
    let code = world.code();
    let sender = by_code(&mut world, "Sam's phone", code);
    world.run(1_000);
    let number = world.receiver.prompt().number.unwrap();
    let answer = world.ask(sender, Body::PairAnswer { number });
    assert_eq!(answer, Ok(Body::Ok));
    assert!(world.senders[sender].is_ready());
    assert!(!world.senders[sender].saved.clone().unwrap().guest);
}

#[test]
fn the_direct_way_works_without_any_relay() {
    let addresses = vec!["10.0.0.1:27272".to_owned()];
    let mut world = World::with_settings(
        3,
        Settings {
            relay: None,
            addresses,
            ..Settings::default()
        },
    );
    let offer = world.receiver.offer();
    assert_eq!((offer.site, offer.problem), (None, None));
    assert!(offer.url.unwrap().contains("?r=&a=10.0.0.1:27272#k="));

    let sender = by_link(&mut world, "Sam's phone");
    world.run(1_000);
    let prompt = world.receiver.prompt();
    world
        .receiver
        .engine
        .answer(world.now, prompt.id, true, None);
    world.run(1_000);
    assert!(world.senders[sender].is_ready());
    assert_eq!(world.senders[sender].engine.path(), Some(Path::Direct));
    assert_eq!(world.senders[sender].saved.clone().unwrap().relay, None);
    // Longer than either side would wait for a dead socket.
    world.run(10 * MINUTE);
    assert_eq!(world.ask(sender, Body::Ping), Ok(Body::Ok));
}

#[test]
fn a_wrong_code_is_told_and_never_tried_again() {
    let mut world = World::new(4);
    assert_eq!(guess_wrong(&mut world), Failure::BadCode);
    let tries = |world: &World| world.log.iter().filter(|e| e.kind == kind::HS_1).count();
    assert_eq!(tries(&world), 1);
    world.run(HOUR);
    assert_eq!(tries(&world), 1);
    // The code itself is still good.
    let code = world.code();
    let sender = by_code(&mut world, "Sam's phone", code);
    world.run(1_000);
    assert!(world.senders[sender].approval().is_some());
}

#[test]
fn a_code_from_before_costs_nobody_a_guess() {
    let mut world = World::new(5);
    let old = world.code();
    world.receiver.engine.rotate(world.now);
    world.run(1_000);
    assert_ne!(world.code().public_half(), old.public_half());
    let sender = by_code(&mut world, "late", old);
    world.run(1_000);
    assert_eq!(world.senders[sender].failure(), Some(&Failure::BadCode));
    assert_eq!(world.log.iter().filter(|e| e.kind == kind::HS_1).count(), 0);
}

#[test]
fn five_wrong_guesses_change_the_code_and_ten_lock_it() {
    let policy = Policy {
        rotate_code: false,
        ..Policy::default()
    };
    let mut world = with_policy(6, policy);
    let first = world.receiver.offer();
    for _ in 0..4 {
        assert_eq!(guess_wrong(&mut world), Failure::BadCode);
    }
    assert_eq!(world.receiver.offer().code, first.code);
    assert_eq!(guess_wrong(&mut world), Failure::BadCode);
    let second = world.receiver.offer();
    assert_ne!(second.code, first.code);
    assert_eq!(second.url, first.url, "the QR code is not affected");
    for _ in 0..5 {
        assert_eq!(guess_wrong(&mut world), Failure::BadCode);
    }

    // The budget is empty. The code is hidden, and even the right one is refused.
    let locked = world.receiver.offer();
    assert_eq!(
        (locked.code, locked.problem),
        (None, Some(OfferProblem::Locked))
    );
    assert!(locked.url.is_some());
    let code = TypedCode::parse("K7 4M9X").unwrap();
    let sender = by_code(&mut world, "stranger", code.clone());
    world.run(1_000);
    let Some(Failure::RateLimited {
        retry_after: Some(wait),
    }) = world.senders[sender].failure()
    else {
        panic!("{:?}", world.senders[sender].failure());
    };
    assert!((800..=900).contains(wait), "{wait}");

    // The link still works, and a restart gives nothing back.
    let friend = by_link(&mut world, "friend");
    world.run(1_000);
    assert!(world.senders[friend].approval().is_some());
    world.restart_receiver(MINUTE);
    assert_eq!(world.receiver.offer().problem, Some(OfferProblem::Locked));
    world.run(15 * MINUTE);
    assert!(world.receiver.offer().code.is_some());
}

#[test]
fn guesses_slow_down_over_days_until_one_is_right() {
    let mut world = with_policy(
        7,
        Policy {
            rotate_code: false,
            ..Policy::default()
        },
    );
    let mut guesses = 0;
    let mut a_day = |world: &mut World| {
        let (end, before) = (world.now + 24 * HOUR, guesses);
        while world.now < end {
            if world.receiver.offer().code.is_some() {
                assert_eq!(guess_wrong(world), Failure::BadCode);
                guesses += 1;
                world.senders.clear();
            } else {
                world.run(MINUTE);
            }
        }
        guesses - before
    };
    // Ten at once, then one every quarter of an hour until there were a hundred.
    let first = a_day(&mut world);
    assert!((100..=106).contains(&first), "{first}");
    let later: Vec<u32> = (0..3).map(|_| a_day(&mut world)).collect();
    assert!(later.iter().all(|day| (5..=7).contains(day)), "{later:?}");

    world.run_until(5 * HOUR, |world| world.receiver.offer().code.is_some());
    let code = world.code();
    let friend = by_code(&mut world, "friend", code);
    world.run(1_000);
    assert!(world.senders[friend].approval().is_some());
    // Back to a quarter of an hour.
    assert_eq!(guess_wrong(&mut world), Failure::BadCode);
    assert!(world.receiver.offer().code.is_none());
    world.run(16 * MINUTE);
    assert!(world.receiver.offer().code.is_some());
}

#[test]
fn an_exchange_without_a_guess_costs_nothing_and_four_may_wait() {
    let mut world = World::new(8);
    // The relay loses every hs.1, so no exchange is finished.
    world.meddler = Some(Box::new(|envelope: &Envelope, _| {
        if envelope.kind == kind::HS_1 {
            vec![]
        } else {
            vec![0]
        }
    }));
    let code = world.code();
    for _ in 0..12 {
        by_code(&mut world, "stranger", code.clone());
        world.run(100);
    }
    let shares = world.log.iter().filter(|e| e.kind == kind::PAKE_B).count();
    assert_eq!(shares, 12, "a new exchange takes the place of the oldest");
    world.run(11_000);
    for sender in &world.senders[..12] {
        assert_eq!(sender.failure(), Some(&Failure::Timeout));
    }
    world.meddler = None;
    let friend = by_code(&mut world, "friend", code);
    world.run(1_000);
    assert!(world.senders[friend].approval().is_some());
}

#[test]
fn the_oldest_of_five_exchanges_is_dropped() {
    let mut world = World::new(9);
    world.meddler = Some(Box::new(|envelope: &Envelope, _| {
        if envelope.kind == kind::HS_1 {
            vec![2_000]
        } else {
            vec![0]
        }
    }));
    let code = world.code();
    for _ in 0..5 {
        by_code(&mut world, "phone", code.clone());
        world.run(100);
    }
    world.run(4_000);
    assert_eq!(world.senders[0].failure(), Some(&Failure::BadCode));
    assert!((1..5).all(|sender| world.senders[sender].approval().is_some()));
    // The lost exchange was no wrong guess.
    world.meddler = None;
    let code = world.code();
    for _ in 0..4 {
        guess_wrong(&mut world);
    }
    assert_eq!(world.receiver.offer().code, Some(code));
}

#[test]
fn what_makes_no_sense_as_a_share_gets_no_answer_and_is_no_guess() {
    let mut world = World::new(29);
    let code = world.code();
    by_code(&mut world, "phone", code.clone());
    world.run(500);
    let mut share = world
        .log
        .iter()
        .find(|e| e.kind == kind::PAKE_A)
        .cloned()
        .unwrap();
    let body = Map::new().with("code", code.public_half());
    let before = world.log.len();
    for i in 0..20 {
        // The identity, which CPace refuses.
        share.body = body.clone().with("y", &[0; 32]).encode();
        share.ch = Some(ChannelId([i; 16]));
        world.inject_to_receiver(&share);
    }
    assert_eq!(world.log.len(), before);
    assert_eq!(world.receiver.offer().code, Some(code));
}

#[test]
fn a_replayed_guess_is_neither_tried_nor_counted() {
    let mut world = World::new(10);
    assert_eq!(guess_wrong(&mut world), Failure::BadCode);
    let guess = world
        .log
        .iter()
        .find(|e| e.kind == kind::HS_1)
        .cloned()
        .unwrap();
    for _ in 0..50 {
        world.inject_to_receiver(&guess);
    }
    assert!(world.receiver.offer().code.is_some());
    for _ in 0..3 {
        guess_wrong(&mut world);
    }
    assert!(world.receiver.offer().code.is_some());
}

#[test]
fn a_refusal_changes_the_whole_offer_and_turns_everyone_away() {
    let mut world = World::new(11);
    let old = world.receiver.offer();
    let first = by_link(&mut world, "first");
    world.run(500);
    let code = world.code();
    let second = by_code(&mut world, "second", code);
    world.run(500);
    assert_eq!(world.receiver.prompt().waiting, 1);
    assert_eq!(
        world.senders[second].approval(),
        Some(&PairState::Pending {
            method: None,
            timeout: None
        }),
        "only one prompt at a time"
    );
    let prompt = world.receiver.prompt();
    assert!(
        world
            .receiver
            .engine
            .answer(world.now, prompt.id, false, None)
    );
    world.run(1_000);
    assert!(is_denied(&world, first, DenyReason::Declined));
    assert!(is_denied(&world, second, DenyReason::Expired));
    let new = world.receiver.offer();
    assert_ne!(new.code, old.code);
    assert_ne!(new.url, old.url);
    assert_eq!(world.receiver.engine.prompt(), None);
    assert!(
        !world
            .receiver
            .engine
            .answer(world.now, prompt.id, true, None)
    );

    // The photograph of the old QR code is worth nothing.
    let link = contrail_core::pairing::PairingLink::parse(&old.url.unwrap()).unwrap();
    let late = world.sender("first again", Target::Link(link));
    world.run(1_000);
    assert_eq!(world.senders[late].failure(), Some(&Failure::BadCode));
}

#[test]
fn a_prompt_without_an_answer_is_a_refusal() {
    let mut world = World::new(12);
    let old = world.receiver.offer();
    let sender = by_link(&mut world, "Sam's phone");
    world.run(59_000);
    assert_eq!(world.senders[sender].failure(), None);
    world.run(2_000);
    assert!(is_denied(&world, sender, DenyReason::Timeout));
    assert_ne!(world.receiver.offer().url, old.url);
}

#[test]
fn three_wrong_numbers_are_counted_across_senders() {
    let mut world = World::new(13);
    let first = by_link(&mut world, "first");
    world.run(500);
    let second = by_link(&mut world, "second");
    world.run(500);
    let bad = |world: &World| {
        let number: u32 = world.receiver.prompt().number.unwrap().parse().unwrap();
        Body::PairAnswer {
            number: format!("{:02}", (number + 1) % 100),
        }
    };
    for _ in 0..2 {
        let body = bad(&world);
        let Err(CommandError::Refused(refusal)) = world.ask(first, body) else {
            panic!()
        };
        assert_eq!(refusal.code, ErrorCode::WrongNumber);
    }
    // The first goes away, and the second gets the prompt, but no new tries.
    world.senders[first].engine.close(world.now);
    world.run(2_000);
    assert_eq!(world.receiver.prompt().name, "second");
    let body = bad(&world);
    assert!(world.ask(second, body).is_err());
    assert!(is_denied(&world, second, DenyReason::WrongNumber));
}

#[test]
fn prompts_come_one_at_a_time_with_a_pause_between() {
    let mut world = with_policy(
        14,
        Policy {
            ask_by: AskBy::Screen,
            ..Policy::default()
        },
    );
    let first = by_link(&mut world, "first");
    world.run(300);
    let second = by_link(&mut world, "second");
    world.run(300);
    let prompt = world.receiver.prompt();
    assert_eq!(
        (prompt.name.as_str(), prompt.method),
        ("first", ApprovalMethod::Screen)
    );
    assert_eq!(prompt.number, None);
    world
        .receiver
        .engine
        .answer(world.now, prompt.id, true, Some(false));
    world.run(900);
    assert_eq!(
        world.receiver.engine.prompt(),
        None,
        "input is ignored for a second"
    );
    world.run(200);
    assert_eq!(world.receiver.prompt().name, "second");
    assert!(world.senders[first].is_ready());
    assert!(world.senders[first].saved.clone().unwrap().guest);
    assert!(world.receiver.engine.devices().is_empty());
    world.run(100);
    assert_eq!(
        world.senders[second].approval(),
        Some(&PairState::Pending {
            method: Some(ApprovalMethod::Screen),
            timeout: Some(60)
        })
    );
}

#[test]
fn buttons_are_used_only_once_input_has_arrived() {
    let mut world = World::new(15);
    by_link(&mut world, "first");
    world.run(500);
    let prompt = world.receiver.prompt();
    assert_eq!(prompt.method, ApprovalMethod::Number);
    world.receiver.engine.input();
    world
        .receiver
        .engine
        .answer(world.now, prompt.id, true, None);
    world.run(2_000);
    by_link(&mut world, "second");
    world.run(500);
    assert_eq!(world.receiver.prompt().method, ApprovalMethod::Screen);
}

#[test]
fn several_channels_of_one_device_get_one_prompt_and_one_answer() {
    let mut world = World::new(16);
    let first = by_link(&mut world, "tab one");
    let identity = world.senders[first].identity.clone();
    let target = Target::Link(world.link());
    let second = world.sender_with(identity, "tab two", target);
    world.run(1_000);
    let prompts = world
        .receiver
        .events
        .iter()
        .filter(|e| matches!(e, ReceiverEvent::Prompt(_)));
    assert_eq!(prompts.count(), 1);
    assert_eq!(world.receiver.prompt().waiting, 0);
    let number = world.receiver.prompt().number.unwrap();
    assert_eq!(world.ask(second, Body::PairAnswer { number }), Ok(Body::Ok));
    assert!(world.senders[first].is_ready() && world.senders[second].is_ready());
    assert_eq!(world.receiver.engine.devices().len(), 1);
}

#[test]
fn the_allowlist_refuses_new_senders_and_keeps_the_offer() {
    let mut world = with_policy(17, Policy::default());
    let friend = world.paired_sender("friend");
    let policy = Policy {
        approval: Approval::Allowlist,
        ..Policy::default()
    };
    world.receiver.engine.set_policy(world.now, policy);
    let old = world.receiver.offer();
    let stranger = by_link(&mut world, "stranger");
    world.run(1_000);
    assert!(is_denied(&world, stranger, DenyReason::Policy));
    assert_eq!(world.receiver.offer(), old);
    let again = world.link_again(friend);
    world.run(1_000);
    assert!(world.senders[again].is_ready());
}

#[test]
fn a_change_of_policy_answers_those_who_wait() {
    let mut world = World::new(18);
    let first = by_link(&mut world, "first");
    let second = by_link(&mut world, "second");
    world.run(1_000);
    let open = Policy {
        approval: Approval::Open,
        ..Policy::default()
    };
    world.receiver.engine.set_policy(world.now, open);
    world.run(500);
    assert!(world.senders[first].is_ready() && world.senders[second].is_ready());
    assert_eq!(world.receiver.engine.prompt(), None);
}

#[test]
fn a_guest_stays_for_ten_minutes_without_a_cast() {
    let mut world = with_policy(
        19,
        Policy {
            approval: Approval::Open,
            ..Policy::default()
        },
    );
    let guest = by_link(&mut world, "guest");
    world.run(1_000);
    assert_eq!(
        world.senders[guest].approval(),
        Some(&PairState::Accepted { remember: false }),
        "an open receiver only takes guests"
    );
    // A cast keeps the grant alive for as long as it lasts, and ten minutes more.
    assert_eq!(world.ask(guest, open("session-1")), Ok(Body::Ok));
    let tab = world.link_again(guest);
    world.run(25_000);
    assert!(
        world.senders[tab].is_ready(),
        "a guest opens more channels without a prompt"
    );
    world.ask(guest, Body::Stop { sid: None }).unwrap();
    world.run(9 * MINUTE);
    assert!(world.senders[guest].is_ready());
    world.run(2 * MINUTE);
    for link in [guest, tab] {
        assert_eq!(
            world.senders[link].failure(),
            Some(&Failure::Closed(ByeReason::Expired))
        );
    }
    let late = world.link_again(guest);
    world.run(1_000);
    assert_eq!(world.senders[late].failure(), Some(&Failure::Unpaired));
}

#[test]
fn ending_a_guests_cast_on_the_receiver_ends_the_grant() {
    let mut world = with_policy(
        20,
        Policy {
            approval: Approval::Open,
            ..Policy::default()
        },
    );
    let guest = by_link(&mut world, "guest");
    world.run(1_000);
    world.ask(guest, open("session-1")).unwrap();
    world.receiver.engine.end_session(world.now);
    world.run(100);
    assert_eq!(
        world.senders[guest].failure(),
        Some(&Failure::Closed(ByeReason::Expired))
    );
}

#[test]
fn the_offer_changes_after_a_cast_and_every_hour() {
    let mut world = World::new(21);
    let sender = world.paired_sender("friend");
    let first = world.receiver.offer();
    world.ask(sender, open("session-1")).unwrap();
    world.ask(sender, open("session-2")).unwrap();
    assert_eq!(
        world.receiver.offer(),
        first,
        "the owner has gone on to another cast"
    );
    world.ask(sender, Body::Stop { sid: None }).unwrap();
    let second = world.receiver.offer();
    assert!(
        second.code.is_some(),
        "the relay was asked for a new code while a status went out"
    );
    assert_ne!(second.url, first.url);
    assert_ne!(second.code, first.code);
    world.run(59 * MINUTE);
    assert_eq!(world.receiver.offer().url, second.url);
    world.run(2 * MINUTE);
    assert_ne!(world.receiver.offer().url, second.url);

    world.receiver.engine.set_policy(
        world.now,
        Policy {
            rotate_code: false,
            ..Policy::default()
        },
    );
    let fixed = world.receiver.offer();
    world.ask(sender, open("session-3")).unwrap();
    world.ask(sender, Body::Stop { sid: None }).unwrap();
    world.run(3 * HOUR);
    assert_eq!(world.receiver.offer(), fixed);
}

#[test]
fn a_pairing_under_way_survives_a_new_offer() {
    let mut world = World::new(22);
    // Every handshake message takes a second, and the offer changes in the middle.
    world.meddler = Some(Box::new(|_, _| vec![1_000]));
    let code = world.code();
    let by_code = by_code(&mut world, "typed", code);
    let by_link = by_link(&mut world, "scanned");
    world.run(1_500);
    world.receiver.engine.rotate(world.now);
    world.run(10_000);
    assert!(world.senders[by_code].approval().is_some());
    assert!(world.senders[by_link].approval().is_some());
}

#[test]
fn a_receiver_without_its_relay_makes_its_own_code() {
    let mut world = World::new(23);
    let given = world.code();
    world.set_relay_up(false);
    world.run(1_000);
    let offer = world.receiver.offer();
    assert_eq!(offer.problem, Some(OfferProblem::Offline));
    assert_eq!(
        offer.code,
        Some(given),
        "the relay keeps the code for ten minutes"
    );
    world.receiver.engine.rotate(world.now);
    let own = world.receiver.offer().code.unwrap();
    let advertised = world.receiver.engine.advertisement();
    assert_eq!(advertised.public_half.as_deref(), Some(own.public_half()));
    // A sender that finds the public half nearby can use it.
    let target = Target::Code {
        receiver: world.receiver.engine.id().clone(),
        code: own.clone(),
        relay: None,
        direct: vec![world.address()],
    };
    let sender = world.sender("nearby", target);
    world.run(1_000);
    assert!(world.senders[sender].approval().is_some());

    world.set_relay_up(true);
    world.run(35_000);
    let offer = world.receiver.offer();
    assert_eq!(offer.problem, None);
    assert_ne!(offer.code.unwrap(), own);
}

#[test]
fn a_receiver_that_wakes_up_does_not_wait_for_its_back_off() {
    let mut world = World::new(25);
    world.set_relay_up(false);
    // By now it tries every 30 seconds, give or take.
    world.run(300_000);
    world.set_relay_up(true);
    world.run(1_000);
    assert_eq!(world.receiver.engine.relay_state(), RelayState::Offline);
    world.receiver.engine.hurry(world.now);
    world.run(1_000);
    assert_eq!(world.receiver.engine.relay_state(), RelayState::Online);
    // Someone who is connected already loses nothing by it.
    world.receiver.engine.hurry(world.now);
    world.run(5_000);
    assert_eq!(world.receiver.engine.relay_state(), RelayState::Online);
}

/// While the network is away a connection is neither made nor refused, so an attempt may
/// well be under way when it comes back.
#[test]
fn an_attempt_into_nowhere_does_not_hold_up_a_receiver_that_wakes_up() {
    let mut receiver = Receiver::new(
        Identity::generate(),
        contrail_testkit::profile("Den"),
        settings(),
        None,
        0,
        1_700_000_000_000,
    )
    .unwrap();
    let opens = |receiver: &mut Receiver| {
        std::iter::from_fn(|| receiver.poll())
            .any(|output| matches!(output, ReceiverOutput::Open { .. }))
    };
    let mut now = 0;
    while !(opens(&mut receiver) && now > 5 * MINUTE) {
        now = receiver.deadline().unwrap();
        receiver.tick(now);
    }
    receiver.hurry(now + 5_000);
    assert!(opens(&mut receiver));
}

#[test]
fn a_device_is_dated_by_the_clock_on_the_wall() {
    const TODAY: u64 = 1_800_000_000_000;
    let mut world = World::new(30);
    // A Raspberry Pi has no clock of its own, and hears the time a while after its start.
    world.receiver.engine.set_wall_clock(world.now, TODAY);
    world.paired_sender("Alice");
    let device = &world.receiver.engine.devices()[0];
    assert!((TODAY..TODAY + MINUTE).contains(&device.paired_at));
}

#[test]
fn renewals_keep_the_code_for_as_long_as_it_is_wanted() {
    let mut world = with_policy(
        24,
        Policy {
            rotate_code: false,
            ..Policy::default()
        },
    );
    let code = world.code();
    world.run(5 * HOUR);
    assert_eq!(world.code(), code);
    // The token has expired in between, and a revoked one is replaced as well.
    world.relay.revoke_tokens();
    world.run(HOUR);
    assert_eq!(world.code(), code);
    assert_eq!(world.receiver.offer().problem, None);
}

#[test]
fn forgetting_works_from_both_sides() {
    let mut world = World::new(25);
    let sender = world.paired_sender("friend");
    world.senders[sender]
        .engine
        .send(world.now, Body::PairForget);
    world.run(1_000);
    assert!(world.senders[sender].forgotten);
    assert!(world.receiver.engine.devices().is_empty());

    let other = world.paired_sender("other");
    let id = world.senders[other].identity.id().clone();
    world.ask(other, open("session-1")).unwrap();
    assert!(world.receiver.engine.forget_device(world.now, &id));
    assert!(!world.receiver.engine.forget_device(world.now, &id));
    world.run(1_000);
    assert!(world.senders[other].forgotten);
    assert_eq!(
        world.senders[other].failure(),
        Some(&Failure::Closed(ByeReason::Forgotten))
    );
    assert!(world.receiver.engine.status(world.now).session.is_none());
}

#[test]
fn a_name_cannot_play_tricks_on_the_prompt() {
    let mut world = World::new(26);
    let name = format!("Sam\u{202e}\u{7}\n{}", "x".repeat(200));
    by_link(&mut world, &name);
    world.run(500);
    let shown = world.receiver.prompt().name;
    assert!(shown.starts_with("Sam x") && shown.len() <= 64, "{shown:?}");
}

#[test]
fn a_relay_that_lets_nobody_guess_is_heard() {
    let mut world = World::new(27);
    world.relay.refuse_pake = true;
    let code = world.code();
    let sender = by_code(&mut world, "phone", code);
    world.run(1_000);
    assert_eq!(
        world.senders[sender].failure(),
        Some(&Failure::RateLimited { retry_after: None })
    );
}

#[test]
fn a_receiver_that_is_away_is_waited_for_a_moment() {
    let mut world = World::new(28);
    let link = Target::Link(world.link());
    world.cut_receiver(None);
    world.relay_up = false;
    world.run(4_000);
    world.relay_up = true;
    let sender = world.sender("phone", link.clone());
    world.run(500);
    assert!(
        world.senders[sender]
            .events
            .contains(&SenderEvent::Presence { online: false })
    );
    assert_eq!(world.senders[sender].failure(), None);
    world.run(5_000);
    assert!(
        world.senders[sender].approval().is_some(),
        "it came back in time"
    );

    world.relay_up = false;
    let lost = world.sender("phone", link);
    world.run(21_000);
    assert_eq!(world.senders[lost].failure(), Some(&Failure::Relay));
}
