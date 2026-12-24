//! The code changes as soon as a cast is over, at the same moment as the last status goes out.
#![allow(clippy::unwrap_used)]

use contrail_core::{
    ids::SessionId,
    message::{Body, CloseReason, Mode, SessionOpen},
    receiver::{Approval, Policy, Settings},
    sender::Target,
};
use contrail_testkit::{World, settings};

#[test]
fn a_new_code_comes_right_after_a_cast() {
    let policy = Policy {
        approval: Approval::Open,
        ..Policy::default()
    };
    let mut world = World::with_settings(
        5,
        Settings {
            policy,
            ..settings()
        },
    );
    let target = Target::Link(world.link());
    let sender = world.sender("Ana's laptop", target);
    world.run(1_000);
    let before = world.code();
    let sid = SessionId::parse("abcdefgh1").unwrap();
    world
        .ask(
            sender,
            Body::SessionOpen(SessionOpen {
                sid: sid.clone(),
                mode: Mode::Mirror,
                takeover: None,
                title: None,
            }),
        )
        .unwrap();
    let reason = CloseReason::Done;
    world
        .ask(sender, Body::SessionClose { sid, reason })
        .unwrap();
    let changed = world.run_until(1_000, |world| {
        let code = world.receiver.engine.offer().code;
        code.is_some_and(|code| code != before)
    });
    assert!(
        changed,
        "the old code or none is still there after a second"
    );
}
