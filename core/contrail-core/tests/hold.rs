//! A sender that connects ahead of time and asks nobody until its person decides.
#![allow(clippy::unwrap_used)]

use contrail_core::{
    Millis,
    message::PairState,
    pairing::TypedCode,
    sender::{Failure, Phase, Target},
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
