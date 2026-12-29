//! A sender that connects ahead of time and asks nobody until its person decides.
#![allow(clippy::unwrap_used)]

use contrail_core::{
    Millis,
    message::{Body, DenyReason, PairState},
    pairing::TypedCode,
    sender::{Failure, Phase, SenderEvent, Target},
};
use contrail_testkit::World;

const MINUTE: Millis = 60_000;

fn held(world: &mut World, target: Target) -> usize {
    let sender = world.sender("Ana's laptop", target);
    world.senders[sender].engine.hold();
    world.run(1_000);
    sender
}

fn proceed(world: &mut World, sender: usize) {
    let now = world.now;
    world.senders[sender].engine.proceed(now);
    world.run(1_000);
}

#[test]
fn nobody_is_asked_before_the_person_decides() {
    let mut world = World::new(71);
    let target = Target::Link(world.link());
    let sender = held(&mut world, target);
    assert_eq!(world.senders[sender].engine.phase(), Phase::Reached);
    world.run(10 * MINUTE);
    assert_eq!(world.receiver.engine.prompt(), None);
    assert_eq!(world.senders[sender].approval(), None);

    proceed(&mut world, sender);
    assert!(matches!(
        world.senders[sender].approval(),
        Some(PairState::Pending { .. })
    ));
    let prompt = world.receiver.prompt();
    assert!(
        world
            .receiver
            .engine
            .answer(world.now, prompt.id, true, None)
    );
    world.run(1_000);
    assert!(world.senders[sender].is_ready());
}

/// The name of every device that the display remembers.
fn known(world: &World) -> Vec<String> {
    let devices = world.receiver.engine.devices();
    devices.into_iter().map(|device| device.name).collect()
}

fn rename(world: &mut World, sender: usize, name: &str) {
    let now = world.now;
    world.senders[sender].engine.rename(now, name);
    world.run(1_000);
}

#[test]
fn the_display_asks_about_the_name_that_the_person_has_chosen_since() {
    let mut world = World::new(77);
    let target = world.code_target(world.code());
    let sender = held(&mut world, target);
    rename(&mut world, sender, "Mia");
    assert_eq!(world.receiver.engine.prompt(), None);
    proceed(&mut world, sender);
    let prompt = world.receiver.prompt();
    assert_eq!(prompt.name, "Mia");

    // The question on the display stays as it is, and the answer is for the new name.
    rename(&mut world, sender, "Mia's laptop");
    assert_eq!(world.receiver.prompt().name, "Mia");
    let now = world.now;
    world.receiver.engine.answer(now, prompt.id, true, None);
    world.run(1_000);
    assert!(world.senders[sender].is_ready());
    assert_eq!(known(&world), ["Mia's laptop"]);
}

#[test]
fn a_display_that_knows_a_device_hears_of_its_new_name_at_once() {
    let mut world = World::new(78);
    let sender = world.paired_sender("phone");
    let said = world.log.len();
    rename(&mut world, sender, "Mia");
    assert_eq!(known(&world), ["Mia"]);
    assert!(world.senders[sender].is_ready());
    let after = world.log.len();
    assert!(after > said);
    rename(&mut world, sender, "Mia");
    assert_eq!(world.log.len(), after, "the same name is no news");
}

#[test]
fn everybody_who_is_connected_hears_when_the_display_is_renamed() {
    let mut world = World::new(79);
    let known = world.paired_sender("phone");
    let target = Target::Link(world.link());
    let new = world.sender("laptop", target);
    world.run(1_000);
    assert_eq!(world.receiver.prompt().name, "laptop");
    let now = world.now;
    world.receiver.engine.set_name(now, "Attic");
    world.run(1_000);
    let names = |world: &World, sender: usize| -> Vec<String> {
        let events = world.senders[sender].events.iter();
        events
            .filter_map(|event| match event {
                SenderEvent::Hello(hello) => Some(hello.name.clone()),
                _ => None,
            })
            .collect()
    };
    for sender in [known, new] {
        assert_eq!(names(&world, sender).last().unwrap(), "Attic");
    }
    assert!(world.senders[known].is_ready());
    let said = world.log.len();
    let now = world.now;
    world.receiver.engine.set_name(now, "Attic");
    world.run(1_000);
    assert_eq!(world.log.len(), said, "the same name is no news");
}

#[test]
fn a_typed_code_is_found_right_or_wrong_without_asking_anyone() {
    let mut world = World::new(72);
    let code = world.code();
    let target = world.code_target(code.clone());
    let right = held(&mut world, target);
    assert_eq!(world.senders[right].engine.phase(), Phase::Reached);

    let secret = if code.secret_half() == "2222" {
        "3333"
    } else {
        "2222"
    };
    let guess = TypedCode::parse(&format!("{}{secret}", code.public_half())).unwrap();
    let target = world.code_target(guess);
    let wrong = held(&mut world, target);
    assert_eq!(world.senders[wrong].failure(), Some(&Failure::BadCode));
    assert_eq!(world.receiver.engine.prompt(), None);
}

#[test]
fn a_paired_device_is_not_held_up() {
    let mut world = World::new(73);
    let target = Target::Link(world.link());
    let sender = held(&mut world, target);
    proceed(&mut world, sender);
    let prompt = world.receiver.prompt();
    world
        .receiver
        .engine
        .answer(world.now, prompt.id, true, None);
    world.run(1_000);
    world.senders[sender].engine.close(world.now);

    let again = world.link_again(sender);
    world.senders[again].engine.hold();
    world.run(1_000);
    assert!(world.senders[again].is_ready());
}

#[test]
fn a_person_may_take_their_time_after_typing_a_code() {
    let mut world = World::new(74);
    let target = world.code_target(world.code());
    let sender = held(&mut world, target);
    // Sockets come and go in the meantime.
    for _ in 0..10 {
        world.run(5 * MINUTE);
        world.cut_sender(sender, None);
        world.run(MINUTE);
        world.cut_receiver(None);
    }
    world.run(MINUTE);
    assert_eq!(world.senders[sender].engine.phase(), Phase::Reached);
    proceed(&mut world, sender);
    assert!(matches!(
        world.senders[sender].approval(),
        Some(PairState::Pending { .. })
    ));
}

#[test]
fn an_old_code_does_not_outlive_its_offer_for_long() {
    let mut world = World::new(75);
    let target = Target::Link(world.link());
    let early = held(&mut world, target.clone());
    let late = held(&mut world, target);
    world.run(60 * MINUTE);

    // The offer has just been replaced. This is what the grace is for.
    proceed(&mut world, early);
    assert!(matches!(
        world.senders[early].approval(),
        Some(PairState::Pending { .. })
    ));
    world.run(11 * MINUTE);
    assert_eq!(
        world.senders[late].failure(),
        Some(&Failure::Denied(DenyReason::Expired))
    );
}

#[test]
fn a_new_code_on_request_shuts_out_who_used_the_old_one() {
    let mut world = World::new(76);
    let target = Target::Link(world.link());
    let sender = held(&mut world, target);
    world.receiver.engine.rotate(world.now);
    world.run(1_000);
    assert_eq!(
        world.senders[sender].failure(),
        Some(&Failure::Denied(DenyReason::Expired))
    );
}

/// Someone photographs the QR code once, connects many times, and tries two numbers
/// around every change of the code, because the third wrong one would end it.
#[test]
fn one_photo_is_good_for_three_numbers() {
    let mut world = World::new(77);
    let target = Target::Link(world.link());
    let strangers: Vec<_> = (0..4).map(|_| held(&mut world, target.clone())).collect();
    let mut wrong = 0;
    for stranger in strangers {
        proceed(&mut world, stranger);
        for _ in 0..2 {
            let pending = matches!(
                world.senders[stranger].approval(),
                Some(PairState::Pending { .. })
            );
            if !pending || world.senders[stranger].failure().is_some() {
                break;
            }
            let shown = world.receiver.prompt().number.unwrap();
            let number = if shown == "00" { "11" } else { "00" }.to_owned();
            assert!(world.ask(stranger, Body::PairAnswer { number }).is_err());
            wrong += 1;
        }
        world.senders[stranger].engine.close(world.now);
        world.run(2_000);
        if wrong == 2 {
            world.run(60 * MINUTE);
        }
    }
    assert_eq!(wrong, 3);
}
