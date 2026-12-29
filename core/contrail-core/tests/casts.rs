//! Sessions: who may do what, takeover, states and timeouts.
#![allow(clippy::unwrap_used)]

use contrail_core::{
    Millis,
    ids::SessionId,
    message::{
        Body, CloseReason, ErrorCode, Hidden, MediaLoad, MediaSource, Mode, PlaybackState, Refusal,
        RtcDescription, RtcIce, SessionOpen, Status,
    },
    receiver::{PlayerOrder, PlayerState, PlayerUpdate, Policy, ReceiverEvent, Settings},
    sender::{CommandError, SenderEvent},
};
use contrail_testkit::{World, settings};

const SECOND: Millis = 1_000;
const MINUTE: Millis = 60 * SECOND;

fn sid(text: &str) -> SessionId {
    SessionId::parse(text).unwrap()
}

fn open(id: &str, mode: Mode, takeover: Option<&str>) -> Body {
    Body::SessionOpen(SessionOpen {
        sid: sid(id),
        mode,
        takeover: takeover.map(sid),
        title: None,
    })
}

fn film(id: &str) -> MediaLoad {
    MediaLoad {
        sid: sid(id),
        source: MediaSource::Url("https://media.example/film.mp4".to_owned()),
        mime: Some("video/mp4".to_owned()),
        title: Some("Film".to_owned()),
        poster: Some("https://media.example/film.jpg?token=1".to_owned()),
        start_at: None,
        paused: false,
    }
}

fn load(id: &str) -> Body {
    Body::MediaLoad(film(id))
}

fn close(id: &str) -> Body {
    Body::SessionClose {
        sid: sid(id),
        reason: CloseReason::Done,
    }
}

fn offer(id: &str, generation: u64) -> Body {
    Body::RtcOffer(RtcDescription {
        sid: sid(id),
        generation,
        sdp: format!("offer {generation}"),
    })
}

fn refused(result: Result<Body, CommandError>) -> Refusal {
    match result {
        Err(CommandError::Refused(refusal)) => refusal,
        other => panic!("{other:?} is not a refusal"),
    }
}

fn code(result: Result<Body, CommandError>) -> ErrorCode {
    refused(result).code
}

/// A receiver whose media plays by itself, and its paired senders.
fn stage(seed: u64, names: &[&str]) -> World {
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
    for name in names {
        world.paired_sender(name);
    }
    world
}

fn state(world: &World) -> PlaybackState {
    world.receiver.engine.status(world.now).state
}

fn closed(world: &World, sender: usize) -> Vec<(String, CloseReason)> {
    let event = |event: &SenderEvent| match event {
        SenderEvent::SessionClosed { sid, reason } => Some((sid.to_string(), reason.clone())),
        _ => None,
    };
    world.senders[sender]
        .events
        .iter()
        .filter_map(event)
        .collect()
}

fn agrees(world: &World, sender: usize) -> bool {
    let shown = world.receiver.engine.status(world.now);
    let seen = world.senders[sender].status().unwrap();
    let place = |status: &Status| {
        status
            .media
            .as_ref()
            .map(|media| (media.duration, media.live))
    };
    (seen.rev, seen.state, &seen.session, place(seen))
        == (shown.rev, shown.state, &shown.session, place(&shown))
}

#[test]
fn both_senders_see_the_same_cast_and_only_the_owner_its_poster() {
    let mut world = stage(1, &["Alice", "Bob"]);
    world.ask(0, open("alice-01", Mode::Url, None)).unwrap();
    assert_eq!(state(&world), PlaybackState::Connecting);
    world.ask(0, load("alice-01")).unwrap();
    for sender in [0, 1] {
        let status = world.senders[sender].status().unwrap();
        assert_eq!(status.state, PlaybackState::Playing);
        assert_eq!(status.session.as_ref().unwrap().owner_name, "Alice");
        let media = status.media.as_ref().unwrap();
        assert_eq!(
            (media.title.as_deref(), media.duration),
            (Some("Film"), Some(600_000))
        );
        assert_eq!(media.poster.is_some(), sender == 0);
        assert!(agrees(&world, sender));
    }

    // Either of them holds the remote control.
    world.ask(1, Body::Pause { sid: None }).unwrap();
    assert_eq!(
        world.senders[0].status().unwrap().state,
        PlaybackState::Paused
    );
    world
        .ask(
            0,
            Body::Seek {
                position: 5_000,
                sid: Some(sid("alice-01")),
            },
        )
        .unwrap();
    assert_eq!(
        world.senders[1]
            .status()
            .unwrap()
            .media
            .as_ref()
            .unwrap()
            .position,
        5_000
    );
    world
        .ask(
            1,
            Body::Volume {
                level: Some(30),
                muted: None,
            },
        )
        .unwrap();
    assert_eq!(world.senders[0].status().unwrap().volume.level, 30);
    world
        .ask(
            1,
            Body::Volume {
                level: None,
                muted: Some(true),
            },
        )
        .unwrap();
    let volume = world.senders[0].status().unwrap().volume;
    assert_eq!((volume.level, volume.muted), (30, true));

    world.ask(1, Body::Stop { sid: None }).unwrap();
    assert_eq!(
        closed(&world, 0),
        [("alice-01".to_owned(), CloseReason::Stopped)]
    );
    assert_eq!(state(&world), PlaybackState::Idle);
    assert!(agrees(&world, 0) && agrees(&world, 1));
}

#[test]
fn a_status_comes_often_enough_while_something_plays() {
    let mut world = stage(2, &["Alice"]);
    world.ask(0, open("alice-01", Mode::Url, None)).unwrap();
    world.ask(0, load("alice-01")).unwrap();
    let count = |world: &World| {
        world.senders[0]
            .events
            .iter()
            .filter(|event| matches!(event, SenderEvent::Status(_)))
            .count()
    };
    let before = count(&world);
    world.run(MINUTE);
    let playing = count(&world) - before;
    assert!((6..=8).contains(&playing), "{playing}");
    // A player that reports each second makes no more of them, as long as it is on time.
    for _ in 0..60 {
        world.run(900);
        let now = world
            .receiver
            .engine
            .status(world.now)
            .media
            .unwrap()
            .position;
        world.report(PlayerUpdate {
            position: Some(now + 80),
            ..PlayerUpdate::new(PlayerState::Playing)
        });
    }
    assert!(
        (12..=17).contains(&(count(&world) - before)),
        "{}",
        count(&world) - before
    );
    world.ask(0, Body::Pause { sid: None }).unwrap();
    let paused = count(&world);
    world.run(10 * MINUTE);
    assert_eq!(count(&world), paused);
}

#[test]
fn quick_changes_are_told_together_and_the_last_one_always() {
    let mut world = stage(23, &["Alice"]);
    let before = world.senders[0].events.len();
    for level in 0..=100 {
        world.senders[0].engine.send(
            world.now,
            Body::Volume {
                level: Some(level),
                muted: None,
            },
        );
        world.run(20);
    }
    world.run(300);
    let events = &world.senders[0].events[before..];
    let told = events
        .iter()
        .filter(|event| matches!(event, SenderEvent::Status(_)))
        .count();
    assert!((7..=10).contains(&told), "{told} in two seconds");
    assert_eq!(world.senders[0].status().unwrap().volume.level, 100);
}

#[test]
fn a_running_cast_is_only_replaced_on_purpose() {
    let mut world = stage(3, &["Alice", "Bob", "Carol"]);
    world.ask(0, open("alice-01", Mode::Url, None)).unwrap();
    let refusal = refused(world.ask(1, open("bobs-001", Mode::Url, None)));
    assert_eq!(
        (refusal.code, refusal.owner.as_deref()),
        (ErrorCode::Busy, Some("Alice"))
    );

    // Bob and Carol both agree to replace Alice. Only the first of them does.
    let bob = world.senders[1]
        .engine
        .send(world.now, open("bobs-001", Mode::Url, Some("alice-01")));
    let carol = world.senders[2]
        .engine
        .send(world.now, open("carol-01", Mode::Url, Some("alice-01")));
    world.run(SECOND);
    assert_eq!(world.senders[1].answer(bob), Some(&Ok(Body::Ok)));
    let refusal = refused(world.senders[2].answer(carol).unwrap().clone());
    assert_eq!(
        (refusal.code, refusal.owner.as_deref()),
        (ErrorCode::Busy, Some("Bob"))
    );
    assert_eq!(
        closed(&world, 0),
        [("alice-01".to_owned(), CloseReason::Replaced)]
    );
    assert_eq!(closed(&world, 1), []);
    for sender in 0..3 {
        assert!(agrees(&world, sender));
    }

    // The same request again changes nothing, and an own cast is replaced unasked.
    let orders = world.receiver.orders().len();
    assert_eq!(
        world.ask(1, open("bobs-001", Mode::Url, None)),
        Ok(Body::Ok)
    );
    assert_eq!(world.receiver.orders().len(), orders);
    assert_eq!(
        world.ask(1, open("bobs-002", Mode::Url, None)),
        Ok(Body::Ok)
    );
    assert_eq!(closed(&world, 1), [], "it knows what it did");
    // With nothing running, `takeover` means nothing.
    world.ask(1, close("bobs-002")).unwrap();
    assert_eq!(
        world.ask(2, open("carol-02", Mode::Url, Some("nothing-1"))),
        Ok(Body::Ok)
    );
}

#[test]
fn requests_are_checked_by_session_first_and_by_owner_second() {
    let mut world = stage(4, &["Alice", "Bob"]);
    assert_eq!(code(world.ask(0, load("alice-01"))), ErrorCode::NoSession);
    assert_eq!(
        code(world.ask(0, Body::Stop { sid: None })),
        ErrorCode::NoSession
    );
    assert_eq!(
        code(world.ask(0, Body::Play { sid: None })),
        ErrorCode::NoSession
    );
    world.ask(0, open("alice-01", Mode::Url, None)).unwrap();
    for request in [load("another-1"), close("another-1"), offer("another-1", 1)] {
        assert_eq!(code(world.ask(1, request)), ErrorCode::NoSession);
    }
    for request in [load("alice-01"), close("alice-01"), offer("alice-01", 1)] {
        let refusal = refused(world.ask(1, request));
        assert_eq!(
            (refusal.code, refusal.owner.as_deref()),
            (ErrorCode::Busy, Some("Alice"))
        );
    }
    for request in [
        Body::Play { sid: None },
        Body::Pause {
            sid: Some(sid("another-1")),
        },
        Body::Seek {
            position: 1,
            sid: None,
        },
        Body::Stop {
            sid: Some(sid("another-1")),
        },
    ] {
        assert_eq!(code(world.ask(1, request)), ErrorCode::NoSession);
    }
    let future = Body::Unknown {
        kind: "teleport".to_owned(),
        body: Default::default(),
    };
    assert_eq!(code(world.ask(0, future)), ErrorCode::Unsupported);
    assert_eq!(world.ask(0, Body::Ping), Ok(Body::Ok));
    assert!(matches!(world.ask(0, Body::StatusGet), Ok(Body::Status(_))));
}

#[test]
fn what_cannot_be_played_is_refused_at_once() {
    let mut world = stage(5, &["Alice"]);
    let hologram = Mode::Other("hologram".to_owned());
    assert_eq!(
        code(world.ask(0, open("alice-01", hologram, None))),
        ErrorCode::NotSupported
    );
    world.ask(0, open("alice-01", Mode::Url, None)).unwrap();
    for url in [
        "file:///etc/passwd",
        "ftp://a/b",
        "javascript:alert(1)",
        "https://",
        "http://a b",
        "",
    ] {
        let source = MediaSource::Url(url.to_owned());
        let request = Body::MediaLoad(MediaLoad {
            source,
            ..film("alice-01")
        });
        assert_eq!(code(world.ask(0, request)), ErrorCode::BadRequest, "{url}");
    }
    let long = MediaSource::Url(format!("https://a/{}", "x".repeat(8192)));
    let request = Body::MediaLoad(MediaLoad {
        source: long,
        ..film("alice-01")
    });
    assert_eq!(code(world.ask(0, request)), ErrorCode::BadRequest);
    let poster = Some("data:image/png,x".to_owned());
    let request = Body::MediaLoad(MediaLoad {
        poster,
        ..film("alice-01")
    });
    assert_eq!(code(world.ask(0, request)), ErrorCode::BadRequest);
    let file = MediaSource::File {
        id: 1,
        name: "a".to_owned(),
        size: 1,
    };
    let request = Body::MediaLoad(MediaLoad {
        source: file,
        ..film("alice-01")
    });
    assert_eq!(code(world.ask(0, request)), ErrorCode::BadRequest);
    let mime = Some("video/x-ancient".to_owned());
    let request = Body::MediaLoad(MediaLoad {
        mime,
        ..film("alice-01")
    });
    assert_eq!(code(world.ask(0, request)), ErrorCode::Format);
    let mime = Some("Video/MP4; codecs=\"avc1\"".to_owned());
    let request = Body::MediaLoad(MediaLoad {
        mime,
        ..film("alice-01")
    });
    assert_eq!(world.ask(0, request), Ok(Body::Ok));
    assert_eq!(
        code(world.ask(0, offer("alice-01", 1))),
        ErrorCode::NotSupported
    );
    assert_eq!(
        code(world.ask(
            0,
            Body::Volume {
                level: None,
                muted: None
            }
        )),
        ErrorCode::BadRequest
    );
}

#[test]
fn a_live_stream_does_not_seek() {
    let mut world = stage(6, &["Alice"]);
    world.autoplay = false;
    world.ask(0, open("alice-01", Mode::Url, None)).unwrap();
    world.ask(0, load("alice-01")).unwrap();
    world.report(PlayerUpdate {
        live: Some(true),
        duration: Some(5),
        ..PlayerUpdate::new(PlayerState::Playing)
    });
    let media = world.senders[0].status().unwrap().media.clone().unwrap();
    assert_eq!(
        (media.live, media.seekable, media.duration),
        (true, false, None)
    );
    let seek = Body::Seek {
        position: 1,
        sid: None,
    };
    assert_eq!(code(world.ask(0, seek)), ErrorCode::NotSupported);
}

#[test]
fn orders_given_while_loading_are_kept_until_they_can_be_done() {
    let mut world = stage(7, &["Alice"]);
    world.autoplay = false;
    world.ask(0, open("alice-01", Mode::Url, None)).unwrap();
    world.ask(0, load("alice-01")).unwrap();
    assert_eq!(state(&world), PlaybackState::Loading);
    for request in [
        Body::Seek {
            position: 1_000,
            sid: None,
        },
        Body::Pause { sid: None },
        Body::Play { sid: None },
        Body::Pause { sid: None },
        Body::Seek {
            position: 90_000,
            sid: None,
        },
    ] {
        assert_eq!(world.ask(0, request), Ok(Body::Ok));
    }
    let before = world.receiver.orders().len();
    world.report(PlayerUpdate {
        duration: Some(600_000),
        ..PlayerUpdate::new(PlayerState::Playing)
    });
    assert_eq!(
        world.receiver.orders()[before..],
        [PlayerOrder::Seek { position: 90_000 }, PlayerOrder::Pause]
    );
    // The player has not done it yet. Asking for the same gives no second order, and
    // asking for the opposite does.
    let before = world.receiver.orders().len();
    world.ask(0, Body::Pause { sid: None }).unwrap();
    assert_eq!(world.receiver.orders().len(), before);
    world.ask(0, Body::Play { sid: None }).unwrap();
    assert_eq!(world.receiver.orders()[before..], [PlayerOrder::Play]);

    // While buffering as well.
    world.player(PlayerState::Buffering);
    let before = world.receiver.orders().len();
    world.ask(0, Body::Pause { sid: None }).unwrap();
    assert_eq!(world.receiver.orders().len(), before);
    world.player(PlayerState::Playing);
    assert_eq!(world.receiver.orders()[before..], [PlayerOrder::Pause]);
}

#[test]
fn the_displays_own_controls_count_too() {
    let mut world = stage(8, &["Alice"]);
    world.autoplay = false;
    world.ask(0, open("alice-01", Mode::Url, None)).unwrap();
    world.ask(0, load("alice-01")).unwrap();
    world.player(PlayerState::Playing);
    let before = world.receiver.orders().len();
    world.player(PlayerState::Paused);
    assert_eq!(
        world.receiver.orders().len(),
        before,
        "nobody starts it again"
    );
    assert_eq!(
        world.senders[0].status().unwrap().state,
        PlaybackState::Paused
    );
}

/// On a slow network, whoever holds the remote mostly presses it while the film loads.
#[test]
fn the_displays_own_controls_count_while_the_film_loads() {
    let mut world = stage(8, &["Alice"]);
    world.autoplay = false;
    world.ask(0, open("alice-01", Mode::Url, None)).unwrap();
    world.ask(0, load("alice-01")).unwrap();
    world.player(PlayerState::Playing);
    let before = world.receiver.orders().len();
    let mut undone = |state: PlayerState, words: &str| {
        world.player(PlayerState::Buffering);
        world.player(state);
        assert_eq!(world.receiver.orders().len(), before, "{words}");
    };
    undone(PlayerState::Paused, "a pause is not taken back");
    undone(PlayerState::Playing, "nor is going on");
    undone(PlayerState::Playing, "and more loading changes nothing");
}

#[test]
fn a_sender_that_pauses_while_the_film_loads_gets_its_pause() {
    let mut world = stage(8, &["Alice"]);
    world.autoplay = false;
    world.ask(0, open("alice-01", Mode::Url, None)).unwrap();
    world.ask(0, load("alice-01")).unwrap();
    world.player(PlayerState::Playing);
    world.player(PlayerState::Buffering);
    world.ask(0, Body::Pause { sid: None }).unwrap();
    world.player(PlayerState::Playing);
    assert!(matches!(
        world.receiver.orders().last(),
        Some(PlayerOrder::Pause)
    ));
    world.player(PlayerState::Paused);
    let paused = world.receiver.orders().len();
    // And the other way round.
    world.player(PlayerState::Buffering);
    world.ask(0, Body::Play { sid: None }).unwrap();
    world.player(PlayerState::Paused);
    assert_eq!(world.receiver.orders().len(), paused + 1);
    assert!(matches!(
        world.receiver.orders().last(),
        Some(PlayerOrder::Play)
    ));
}

#[test]
fn a_late_report_about_the_last_film_says_nothing_about_this_one() {
    let mut world = stage(9, &["Alice"]);
    world.autoplay = false;
    world.ask(0, open("alice-01", Mode::Url, None)).unwrap();
    world.ask(0, load("alice-01")).unwrap();
    world.ask(0, load("alice-01")).unwrap();
    let loads: Vec<u64> = world
        .receiver
        .orders()
        .iter()
        .filter_map(|order| {
            if let PlayerOrder::Load(load) = order {
                Some(load.load)
            } else {
                None
            }
        })
        .collect();
    world.report(PlayerUpdate {
        load: Some(loads[0]),
        ..PlayerUpdate::new(PlayerState::Ended)
    });
    assert_eq!(state(&world), PlaybackState::Loading);
    world.report(PlayerUpdate {
        load: Some(loads[1]),
        ..PlayerUpdate::new(PlayerState::Playing)
    });
    assert_eq!(state(&world), PlaybackState::Playing);
}

#[test]
fn an_ended_cast_stays_for_a_moment_and_can_be_carried_on() {
    let mut world = stage(10, &["Alice", "Bob"]);
    world.ask(0, open("alice-01", Mode::Url, None)).unwrap();
    world.ask(0, load("alice-01")).unwrap();
    world.player(PlayerState::Ended);
    assert_eq!(
        world.senders[1].status().unwrap().state,
        PlaybackState::Ended
    );
    assert_eq!(
        code(world.ask(0, Body::Play { sid: None })),
        ErrorCode::NoSession
    );
    world.ask(0, load("alice-01")).unwrap();
    world.run(10 * SECOND);
    assert_eq!(state(&world), PlaybackState::Playing);

    world.player(PlayerState::Ended);
    assert_eq!(
        world.ask(1, open("bobs-001", Mode::Url, None)),
        Ok(Body::Ok),
        "nobody is asked"
    );
    assert_eq!(
        closed(&world, 0),
        [("alice-01".to_owned(), CloseReason::Replaced)]
    );
    world.ask(1, load("bobs-001")).unwrap();
    world.player(PlayerState::Ended);
    world.run(3 * SECOND);
    assert_eq!(
        closed(&world, 1),
        [("bobs-001".to_owned(), CloseReason::Ended)]
    );
    assert_eq!(state(&world), PlaybackState::Idle);
}

#[test]
fn a_failed_cast_says_why_for_ten_seconds() {
    let mut world = stage(11, &["Alice"]);
    world.ask(0, open("alice-01", Mode::Url, None)).unwrap();
    world.ask(0, load("alice-01")).unwrap();
    world.player(PlayerState::Error {
        code: ErrorCode::Drm,
        message: "protected".to_owned(),
    });
    let status = world.senders[0].status().unwrap();
    assert_eq!(status.error, Some((ErrorCode::Drm, "protected".to_owned())));
    world.run(9 * SECOND);
    assert_eq!(state(&world), PlaybackState::Error);
    world.run(SECOND);
    assert_eq!(
        closed(&world, 0),
        [("alice-01".to_owned(), CloseReason::Error)]
    );
}

#[test]
fn a_url_without_data_fails_after_half_a_minute() {
    let mut world = stage(12, &["Alice"]);
    world.autoplay = false;
    world.ask(0, open("alice-01", Mode::Url, None)).unwrap();
    world.ask(0, load("alice-01")).unwrap();
    // A slow stream is not a dead one.
    for _ in 0..50 {
        world.run(SECOND);
        world.receiver.engine.player_data(world.now);
    }
    assert_eq!(state(&world), PlaybackState::Loading);
    world.run(31 * SECOND);
    let status = world.receiver.engine.status(world.now);
    assert_eq!(status.error.unwrap().0, ErrorCode::LoadFailed);
    let halted = PlayerOrder::Halt {
        code: ErrorCode::LoadFailed,
    };
    assert!(world.receiver.orders().contains(&halted));
    world.player(PlayerState::Playing);
    assert_eq!(
        state(&world),
        PlaybackState::Error,
        "the player was told to stop"
    );
}

#[test]
fn a_cast_ends_by_itself_when_nothing_happens() {
    let mut world = stage(13, &["Alice"]);
    world.ask(0, open("alice-01", Mode::Url, None)).unwrap();
    world.run(28 * SECOND);
    assert_eq!(state(&world), PlaybackState::Connecting);
    world.run(2 * SECOND);
    assert_eq!(state(&world), PlaybackState::Idle);

    world.ask(0, open("alice-02", Mode::Url, None)).unwrap();
    world.ask(0, load("alice-02")).unwrap();
    world.ask(0, Body::Pause { sid: None }).unwrap();
    world.run(58 * MINUTE);
    assert_eq!(state(&world), PlaybackState::Paused);
    world.run(2 * MINUTE);
    assert_eq!(state(&world), PlaybackState::Idle);

    // A film may take all night.
    world.ask(0, open("alice-03", Mode::Url, None)).unwrap();
    world.ask(0, load("alice-03")).unwrap();
    world.run(500 * MINUTE);
    assert_eq!(state(&world), PlaybackState::Playing);

    let mime = Some("image/png".to_owned());
    world
        .ask(
            0,
            Body::MediaLoad(MediaLoad {
                mime,
                ..film("alice-03")
            }),
        )
        .unwrap();
    world.run(59 * MINUTE);
    assert_eq!(state(&world), PlaybackState::Playing);
    world.run(2 * MINUTE);
    assert_eq!(state(&world), PlaybackState::Idle);
    let reasons: Vec<_> = closed(&world, 0)
        .into_iter()
        .map(|(_, reason)| reason)
        .collect();
    assert_eq!(
        reasons,
        [
            CloseReason::Timeout,
            CloseReason::Timeout,
            CloseReason::Timeout
        ]
    );
}

/// The web sender does not know what is behind a link.
#[test]
fn a_picture_is_known_by_its_address() {
    let mut world = stage(15, &["Alice"]);
    world.ask(0, open("alice-01", Mode::Url, None)).unwrap();
    let source = MediaSource::Url("https://a.test/plan.PNG?size=large".into());
    let picture = MediaLoad {
        source,
        mime: None,
        ..film("alice-01")
    };
    world.ask(0, Body::MediaLoad(picture)).unwrap();
    world.run(1_000);
    let media = world.senders[0].status().unwrap().media.clone().unwrap();
    assert_eq!(media.mime.as_deref(), Some("image/png"));
    assert_eq!((media.position, media.live), (0, false));
    world.run(61 * MINUTE);
    assert_eq!(state(&world), PlaybackState::Idle);
}

#[test]
fn a_still_image_has_no_end_and_no_controls() {
    let mut world = stage(14, &["Alice"]);
    world.ask(0, open("alice-01", Mode::Url, None)).unwrap();
    let mime = Some("image/png".to_owned());
    world
        .ask(
            0,
            Body::MediaLoad(MediaLoad {
                mime,
                ..film("alice-01")
            }),
        )
        .unwrap();
    world.run(30 * SECOND);
    let status = world.senders[0].status().unwrap();
    let media = status.media.as_ref().unwrap();
    assert_eq!(status.state, PlaybackState::Playing);
    assert_eq!(
        (media.position, media.live, media.seekable, media.duration),
        (0, false, false, None)
    );
    assert_eq!(
        code(world.ask(0, Body::Pause { sid: None })),
        ErrorCode::NotSupported
    );
    assert_eq!(world.ask(0, Body::Play { sid: None }), Ok(Body::Ok));
}

#[test]
fn a_page_covers_a_cast_and_gives_it_back() {
    let mut world = stage(15, &["Alice"]);
    world.ask(0, open("alice-01", Mode::Url, None)).unwrap();
    world.ask(0, load("alice-01")).unwrap();
    world.receiver.engine.cover(world.now, true);
    world.run(SECOND);
    let status = world.senders[0].status().unwrap();
    assert_eq!(
        (status.state, &status.hidden),
        (PlaybackState::Paused, &Some(Hidden::Page))
    );
    // Hours under a page are not hours of a paused film.
    world.run(300 * MINUTE);
    world.receiver.engine.cover(world.now, false);
    world.run(SECOND);
    let status = world.senders[0].status().unwrap();
    assert_eq!(
        (status.state, &status.hidden),
        (PlaybackState::Playing, &None)
    );

    // A film that was paused stays paused, unless someone sends `play`.
    world.ask(0, Body::Pause { sid: None }).unwrap();
    world.receiver.engine.cover(world.now, true);
    world.run(300 * MINUTE);
    world.receiver.engine.cover(world.now, false);
    world.run(SECOND);
    assert_eq!(state(&world), PlaybackState::Paused);
    world.receiver.engine.cover(world.now, true);
    world.ask(0, Body::Play { sid: None }).unwrap();
    assert_eq!(state(&world), PlaybackState::Paused);
    world.receiver.engine.cover(world.now, false);
    world.run(SECOND);
    assert_eq!(state(&world), PlaybackState::Playing);

    // What is loaded under a page waits for the page to go.
    world.receiver.engine.cover(world.now, true);
    world.ask(0, load("alice-01")).unwrap();
    assert_eq!(state(&world), PlaybackState::Paused);
    world.receiver.engine.cover(world.now, false);
    world.run(SECOND);
    assert_eq!(state(&world), PlaybackState::Playing);
    world.receiver.engine.display(world.now, false);
    world.run(SECOND);
    assert_eq!(
        world.senders[0].status().unwrap().hidden,
        Some(Hidden::DisplayOff)
    );
}

#[test]
fn a_mirror_is_offered_answered_and_offered_again() {
    let mut world = stage(16, &["Alice", "Bob"]);
    world.ask(0, open("alice-01", Mode::Mirror, None)).unwrap();
    assert_eq!(
        code(world.ask(0, load("alice-01"))),
        ErrorCode::NotSupported
    );
    let answer = world.ask(0, offer("alice-01", 1));
    let Ok(Body::RtcAnswer(answer)) = answer else {
        panic!("{answer:?}")
    };
    assert_eq!(
        (answer.generation, answer.sdp.as_str()),
        (1, "answer to offer 1")
    );
    assert_eq!(state(&world), PlaybackState::Playing);
    assert!(
        world.senders[1]
            .status()
            .unwrap()
            .media
            .as_ref()
            .unwrap()
            .live
    );
    for request in [
        Body::Play { sid: None },
        Body::Seek {
            position: 0,
            sid: None,
        },
    ] {
        assert_eq!(code(world.ask(1, request)), ErrorCode::NotSupported);
    }
    for generation in [0, 1] {
        assert_eq!(
            code(world.ask(0, offer("alice-01", generation))),
            ErrorCode::BadRequest
        );
    }
    assert!(matches!(
        world.ask(0, offer("alice-01", 2)),
        Ok(Body::RtcAnswer(_))
    ));

    // Candidates go both ways, but only those of the current offer, and only from
    // the owner.
    let ice = |generation, candidate: &str| {
        Body::RtcIce(RtcIce {
            sid: sid("alice-01"),
            generation,
            candidate: candidate.to_owned(),
            mid: Some("0".to_owned()),
            mline: None,
        })
    };
    let before = world.receiver.orders().len();
    world.senders[0]
        .engine
        .send(world.now, ice(1, "candidate:old"));
    world.senders[1]
        .engine
        .send(world.now, ice(2, "candidate:bob"));
    world.senders[0]
        .engine
        .send(world.now, ice(2, "candidate:new"));
    world.run(SECOND);
    let orders = world.receiver.orders()[before..].to_vec();
    assert!(
        matches!(&orders[..], [PlayerOrder::RtcIce(ice)] if ice.candidate == "candidate:new"),
        "{orders:?}"
    );
    let now = world.now;
    world
        .receiver
        .engine
        .rtc_ice(now, 1, "candidate:old".to_owned(), None, Some(0));
    world
        .receiver
        .engine
        .rtc_ice(now, 2, "candidate:tv".to_owned(), None, Some(0));
    world.run(SECOND);
    let candidates = |sender: usize| {
        let event = |event: &SenderEvent| match event {
            SenderEvent::RtcIce(ice) => Some(ice.candidate.clone()),
            _ => None,
        };
        world.senders[sender]
            .events
            .iter()
            .filter_map(event)
            .collect::<Vec<_>>()
    };
    assert_eq!(candidates(0), ["candidate:tv"]);
    assert!(candidates(1).is_empty());
}

#[test]
fn candidates_wait_for_the_answer_they_belong_to() {
    let mut world = stage(17, &["Alice"]);
    world.autoplay = false;
    world.ask(0, open("alice-01", Mode::Mirror, None)).unwrap();
    let id = world.senders[0]
        .engine
        .send(world.now, offer("alice-01", 1));
    world.run(100);
    world
        .receiver
        .engine
        .rtc_ice(world.now, 1, "candidate:early".to_owned(), None, Some(0));
    world.run(SECOND);
    let early = |world: &World| {
        world.senders[0]
            .events
            .iter()
            .position(|event| matches!(event, SenderEvent::RtcIce(_)))
    };
    assert_eq!(early(&world), None);
    world
        .receiver
        .engine
        .rtc_answer(world.now, 1, "answer".to_owned());
    world.run(SECOND);
    let answered = world.senders[0]
        .events
        .iter()
        .position(|event| matches!(event, SenderEvent::Answer { id: i, .. } if *i == id));
    assert!(answered.unwrap() < early(&world).unwrap());
}

#[test]
fn a_mirror_that_does_not_connect_or_stays_away_fails() {
    let mut world = stage(18, &["Alice"]);
    world.autoplay = false;
    world.ask(0, open("alice-01", Mode::Mirror, None)).unwrap();
    let id = world.senders[0]
        .engine
        .send(world.now, offer("alice-01", 1));
    world.run(SECOND);
    world
        .receiver
        .engine
        .rtc_refuse(world.now, 1, "no codec in common");
    world.run(SECOND);
    let answer = world.senders[0].answer(id).unwrap().clone();
    assert_eq!(code(answer), ErrorCode::RtcFailed);
    world.run(29 * SECOND);
    let error = |world: &World| {
        world
            .receiver
            .engine
            .status(world.now)
            .error
            .map(|(code, _)| code)
    };
    assert_eq!(error(&world), Some(ErrorCode::RtcFailed));

    world.ask(0, open("alice-02", Mode::Mirror, None)).unwrap();
    world.senders[0]
        .engine
        .send(world.now, offer("alice-02", 1));
    world.run(SECOND);
    world.receiver.engine.rtc_connected(world.now, true);
    world.run(10 * MINUTE);
    assert_eq!(state(&world), PlaybackState::Playing);
    world.receiver.engine.rtc_connected(world.now, false);
    world.run(14 * SECOND);
    assert_eq!(state(&world), PlaybackState::Buffering);
    world.receiver.engine.rtc_connected(world.now, true);
    world.run(MINUTE);
    assert_eq!(state(&world), PlaybackState::Playing);
    world.receiver.engine.rtc_connected(world.now, false);
    world.run(16 * SECOND);
    assert_eq!(error(&world), Some(ErrorCode::RtcFailed));
}

/// A mirror that has been up for a while, whose sender then makes another offer.
fn offered_again(seed: u64, second_answer: &str) -> World {
    let mut world = stage(seed, &["Alice"]);
    world.autoplay = false;
    world.ask(0, open("alice-01", Mode::Mirror, None)).unwrap();
    for (generation, answer) in [
        (1, "v=0\r\no=- 7001 2 IN IP4 0.0.0.0\r\n"),
        (2, second_answer),
    ] {
        world.senders[0]
            .engine
            .send(world.now, offer("alice-01", generation));
        world.run(SECOND);
        let now = world.now;
        let engine = &mut world.receiver.engine;
        engine.rtc_answer(now, generation, answer.to_owned());
        if generation == 1 {
            engine.rtc_connected(now, true);
            world.player(PlayerState::Playing);
            world.run(MINUTE);
        }
    }
    world
}

#[test]
fn a_mirror_whose_second_connection_never_comes_up_fails() {
    let second = "v=0\r\no=- 7002 2 IN IP4 0.0.0.0\r\n";
    let mut world = offered_again(26, second);
    world.cut_sender(0, None);
    world.run(28 * SECOND);
    assert_eq!(state(&world), PlaybackState::Playing);
    world.run(2 * SECOND);
    let status = world.receiver.engine.status(world.now);
    assert_eq!(status.state, PlaybackState::Error);
    assert_eq!(status.error.unwrap().0, ErrorCode::RtcFailed);
    world.run(MINUTE);
    assert_eq!(state(&world), PlaybackState::Idle);

    // One that does come up plays on.
    let mut world = offered_again(27, second);
    world.run(20 * SECOND);
    world.receiver.engine.rtc_connected(world.now, true);
    world.run(10 * MINUTE);
    assert_eq!(state(&world), PlaybackState::Playing);
    // It was down for 10 seconds when the next offer came, so 5 are left.
    world.receiver.engine.rtc_connected(world.now, false);
    world.run(10 * SECOND);
    world.senders[0]
        .engine
        .send(world.now, offer("alice-01", 3));
    world.run(4 * SECOND);
    assert_eq!(state(&world), PlaybackState::Buffering);
    world.run(2 * SECOND);
    assert_eq!(state(&world), PlaybackState::Error);
}

#[test]
fn a_connection_that_is_only_renewed_does_not_have_to_come_up_again() {
    let mut world = offered_again(28, "v=0\r\no=- 7001 3 IN IP4 0.0.0.0\r\n");
    world.run(10 * MINUTE);
    assert_eq!(state(&world), PlaybackState::Playing);
    world.receiver.engine.rtc_connected(world.now, false);
    world.run(16 * SECOND);
    assert_eq!(state(&world), PlaybackState::Error);
}

#[test]
fn a_file_cast_needs_its_connection() {
    let mut world = stage(19, &["Alice"]);
    world.autoplay = false;
    world.ask(0, open("alice-01", Mode::File, None)).unwrap();
    let source = MediaSource::File {
        id: 1,
        name: "film.mp4".to_owned(),
        size: 9,
    };
    let file = MediaLoad {
        source,
        poster: None,
        ..film("alice-01")
    };
    // The file may come before the data channel.
    world.ask(0, Body::MediaLoad(file.clone())).unwrap();
    assert_eq!(state(&world), PlaybackState::Loading);
    world.senders[0]
        .engine
        .send(world.now, offer("alice-01", 1));
    world.run(SECOND);
    world
        .receiver
        .engine
        .rtc_answer(world.now, 1, "answer".to_owned());
    world.receiver.engine.rtc_connected(world.now, true);
    world.player(PlayerState::Playing);
    world.run(10 * MINUTE);
    assert_eq!(state(&world), PlaybackState::Playing);
    world.ask(0, Body::MediaLoad(file)).unwrap();
    assert_eq!(state(&world), PlaybackState::Loading);
}

#[test]
fn a_film_from_a_file_does_not_outlive_its_connection() {
    let mut world = stage(29, &["Alice"]);
    world.autoplay = false;
    world.ask(0, open("alice-01", Mode::File, None)).unwrap();
    let source = MediaSource::File {
        id: 1,
        name: "film.mp4".to_owned(),
        size: 9,
    };
    let file = MediaLoad {
        source,
        poster: None,
        ..film("alice-01")
    };
    world.ask(0, Body::MediaLoad(file)).unwrap();
    world.senders[0]
        .engine
        .send(world.now, offer("alice-01", 1));
    world.run(SECOND);
    world.receiver.engine.rtc_connected(world.now, true);
    let plays = |world: &mut World, seconds: u64| {
        for _ in 0..seconds {
            world.player(PlayerState::Playing);
            world.run(SECOND);
        }
    };
    plays(&mut world, 60);

    // It plays on from what the player has read ahead, and that says nothing about the sender.
    world.receiver.engine.rtc_connected(world.now, false);
    plays(&mut world, 10);
    assert_eq!(state(&world), PlaybackState::Playing);
    world.receiver.engine.rtc_connected(world.now, true);
    plays(&mut world, 60);
    assert_eq!(state(&world), PlaybackState::Playing);
    world.receiver.engine.rtc_connected(world.now, false);
    plays(&mut world, 16);
    let status = world.receiver.engine.status(world.now);
    assert_eq!(status.error.unwrap().0, ErrorCode::RtcFailed);
}

#[test]
fn a_url_cast_outlives_its_sender() {
    let mut world = stage(20, &["Alice", "Bob"]);
    world.ask(0, open("alice-01", Mode::Url, None)).unwrap();
    world.ask(0, load("alice-01")).unwrap();
    world.senders[0].engine.close(world.now);
    world.run(30 * MINUTE);
    assert_eq!(state(&world), PlaybackState::Playing);
    // It comes back in another tab, and is still the owner.
    let tab = world.link_again(0);
    world.run(SECOND);
    assert!(
        world.senders[tab]
            .status()
            .unwrap()
            .media
            .as_ref()
            .unwrap()
            .poster
            .is_some()
    );
    assert_eq!(world.ask(tab, close("alice-01")), Ok(Body::Ok));
    assert_eq!(state(&world), PlaybackState::Idle);
}

#[test]
fn an_answer_comes_before_the_status_that_shows_it() {
    let mut world = stage(21, &["Alice"]);
    world.ask(0, open("alice-01", Mode::Url, None)).unwrap();
    let from = world.senders[0].events.len();
    let id = world.senders[0].engine.send(world.now, load("alice-01"));
    world.run(SECOND);
    let events = &world.senders[0].events[from..];
    let answer = events
        .iter()
        .position(|e| matches!(e, SenderEvent::Answer { id: i, .. } if *i == id));
    let status = events
        .iter()
        .position(|e| matches!(e, SenderEvent::Status(_)));
    assert!(answer.unwrap() < status.unwrap());
}

/// Someone with an iPhone, say. Senders see it like any other cast.
#[test]
fn a_cast_from_another_system_is_a_cast_like_any_other() {
    let mut world = stage(23, &["Alice"]);
    let shown = |world: &World| {
        let status = world.senders[0].status().unwrap();
        let session = status.session.as_ref()?;
        let title = status.media.as_ref().map(|media| media.live);
        Some((session.owner_name.clone(), session.sid.clone(), title))
    };
    assert!(world.receiver.engine.other_cast(world.now, "AirPlay"));
    world.run(SECOND);
    let (owner, other, live) = shown(&world).unwrap();
    assert_eq!((owner.as_str(), live), ("AirPlay", Some(true)));
    assert_eq!(state(&world), PlaybackState::Playing);
    let first = world.receiver.orders().pop();
    assert!(matches!(
        first,
        Some(PlayerOrder::Open { owner, .. }) if owner == *world.receiver.engine.id()
    ));
    // It lasts, whatever a mirror of a sender would need by now.
    world.run(120 * SECOND);
    assert_eq!(state(&world), PlaybackState::Playing);

    let refusal = refused(world.ask(0, open("alice-01", Mode::Url, None)));
    assert_eq!(
        (refusal.code, refusal.owner.as_deref()),
        (ErrorCode::Busy, Some("AirPlay"))
    );
    let replace = open("alice-01", Mode::Url, Some(other.as_str()));
    world.ask(0, replace).unwrap();
    // It cannot ask whether it may replace something, so it may not.
    assert!(!world.receiver.engine.other_cast(world.now, "AirPlay"));
    world.receiver.engine.other_cast_over(world.now);
    world.run(SECOND);
    assert_eq!(shown(&world).unwrap().1, sid("alice-01"));
    world.ask(0, close("alice-01")).unwrap();

    assert!(world.receiver.engine.other_cast(world.now, "AirPlay"));
    world.run(SECOND);
    assert_eq!(world.ask(0, Body::Stop { sid: None }), Ok(Body::Ok));
    assert_eq!(shown(&world), None);

    assert!(world.receiver.engine.other_cast(world.now, "AirPlay"));
    world.receiver.engine.other_cast_over(world.now);
    world.run(SECOND);
    assert_eq!(shown(&world), None);
    assert!(matches!(
        world.receiver.orders().pop(),
        Some(PlayerOrder::Close {
            reason: CloseReason::Ended,
            ..
        })
    ));
}

#[test]
fn ending_a_cast_on_the_receiver_is_told_to_its_owner() {
    let mut world = stage(22, &["Alice", "Bob"]);
    world.ask(0, open("alice-01", Mode::Url, None)).unwrap();
    world.receiver.engine.end_session(world.now);
    world.run(SECOND);
    assert_eq!(
        closed(&world, 0),
        [("alice-01".to_owned(), CloseReason::Receiver)]
    );
    assert_eq!(closed(&world, 1), []);
    assert!(world.senders[0].is_ready(), "a paired sender stays");
    let last = world.receiver.orders().pop();
    assert!(matches!(
        last,
        Some(PlayerOrder::Close {
            reason: CloseReason::Receiver,
            ..
        })
    ));
    assert!(matches!(
        world.receiver.events.last(),
        Some(ReceiverEvent::Status(_) | ReceiverEvent::Offer(_))
    ));
}
