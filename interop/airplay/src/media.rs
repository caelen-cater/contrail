//! How a film is doing, as a device tells it in one of two ways, and its volume.

use contrail_core::{
    Millis,
    message::{ErrorCode, PlaybackState},
    text::clean,
};

use crate::plist::{Map, Value};

/// This close to its end, a film that stands still has come to it.
const END: Millis = 750;

/// In decibels, where 0 is as loud as it gets and -30 the quietest.
pub const SILENT: f64 = -144.0;
const QUIETEST: f64 = -30.0;

pub fn decibels(level: u8, muted: bool) -> f64 {
    match level.min(100) {
        0 => SILENT,
        _ if muted => SILENT,
        level => QUIETEST * (1.0 - f64::from(level) / 100.0),
    }
}

/// The level, and whether it is muted.
pub fn level(decibels: f64) -> (u8, bool) {
    let share = 1.0 - decibels.clamp(QUIETEST, 0.0) / QUIETEST;
    ((share * 100.0).round() as u8, decibels < QUIETEST)
}

#[derive(Clone, Debug, PartialEq)]
pub enum Said {
    /// It has the film and is getting it ready.
    Loading,
    /// Where it is.
    On {
        state: PlaybackState,
        position: Millis,
        duration: Option<Millis>,
    },
    /// It played to its end.
    Ended,
    /// Somebody stopped it, or it never came to be.
    Gone,
    Failed(ErrorCode),
}

/// A time as Apple's players count it: so many ticks, and how many make a second.
pub fn time(at: Millis) -> Value {
    Map::from([
        ("value", (at as i64).into()),
        ("timescale", 1000_i64.into()),
        ("flags", 1_i64.into()),
        ("epoch", 0_i64.into()),
    ])
    .into()
}

/// A hundred years. Live films may count from 1970, and nothing is further away.
const FURTHEST: f64 = 100.0 * 365.0 * 24.0 * 3600.0;

/// Never so much that something could not be added to it.
fn millis(seconds: f64) -> Millis {
    (seconds.clamp(0.0, FURTHEST) * 1000.0).round() as Millis
}

/// Such a time, or a plain number of seconds. A live film has a length that is no number.
fn read_time(from: &Map, name: &str) -> Option<Millis> {
    if let Some(seconds) = from.number(name) {
        return Some(millis(seconds));
    }
    let time = from.map(name)?;
    let (ticks, scale) = (time.number("value")?, time.number("timescale")?);
    let flags = time.whole("flags").unwrap_or(1);
    (scale > 0.0 && flags & 0x1d == 1).then(|| millis(ticks / scale))
}

/// The film that the device has in its queue, as it answers `playbackInfo`.
pub fn from_queue(info: &Map, item: &str) -> Said {
    // Until it has this one, it may speak of the one before.
    let of = info.map("item").and_then(|item| item.text("uuid"));
    if of.is_some_and(|of| !of.eq_ignore_ascii_case(item)) {
        return Said::Loading;
    }
    if let Some(code) = failure(info) {
        return Said::Failed(code);
    }
    let position = read_time(info, "position").unwrap_or(0);
    let duration = read_time(info, "duration").filter(|duration| *duration > 0);
    let is_at_end = duration.is_some_and(|end| position + END >= end);
    let state = info.text("playbackState").unwrap_or_default();
    let on = |state| Said::On {
        state,
        position,
        duration,
    };
    match state.to_ascii_lowercase().as_str() {
        "ended" => Said::Ended,
        "stopped" | "idle" if is_at_end => Said::Ended,
        "stopped" | "idle" => Said::Gone,
        // It says that it stands still, too, when the film does not come.
        _ if !info.is("readyToPlay") => Said::Loading,
        "playing" if info.is("playbackBufferEmpty") => on(PlaybackState::Buffering),
        "playing" => on(PlaybackState::Playing),
        "paused" if is_at_end => Said::Ended,
        "paused" => on(PlaybackState::Paused),
        // A film that was told to stand still before it was ready.
        _ if info.number("rate") == Some(0.0) => on(PlaybackState::Paused),
        _ => Said::Loading,
    }
}

/// The answer to the older question, `GET /playback-info`. It is empty both before a film
/// and after it, so `has_started` has to say which.
pub fn from_playback_info(info: &Map, has_started: bool) -> Said {
    if let Some(code) = failure(info) {
        return Said::Failed(code);
    }
    let duration = read_time(info, "duration").filter(|duration| *duration > 0);
    let position = read_time(info, "position").unwrap_or(0);
    let is_moving = info.number("rate").unwrap_or(0.0) > 0.0;
    let is_waiting = info.is("playbackBufferEmpty") && !info.is("playbackLikelyToKeepUp");
    let state = match duration {
        None if has_started => return Said::Ended,
        None => return Said::Loading,
        Some(_) if !info.is("readyToPlay") => return Said::Loading,
        Some(_) if is_moving && is_waiting => PlaybackState::Buffering,
        Some(_) if is_moving => PlaybackState::Playing,
        Some(end) if position + END >= end => return Said::Ended,
        Some(_) => PlaybackState::Paused,
    };
    Said::On {
        state,
        position,
        duration,
    }
}

/// The same in the player's own terms, for a report.
pub fn error(info: &Map) -> Option<String> {
    let error = info.map("error")?;
    let domain = clean(error.text("domain").unwrap_or("an error"), 64);
    Some(format!("{domain} {}", error.whole("code").unwrap_or(0)))
}

/// Why the player cannot play it: the errors of Apple's players, which its documentation
/// lists under `AVError` and `NSURLError`.
pub fn failure(info: &Map) -> Option<ErrorCode> {
    let error = match info.get("error")? {
        Value::Map(error) => error,
        _ => return Some(ErrorCode::LoadFailed),
    };
    Some(match error.whole("code") {
        // Content that is protected, or that this device is not allowed to have.
        Some(-11831 | -11835 | -11836) => ErrorCode::Drm,
        // The same from the player's lower half, for protected streams.
        Some(-42_999..=-42_000) => ErrorCode::Drm,
        // It cannot be decoded, recognised, parsed, or has no decoder here.
        Some(-11821 | -11822 | -11828 | -11829 | -11833 | -11838 | -11848) => ErrorCode::Format,
        _ => ErrorCode::LoadFailed,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_volume_goes_there_and_back() {
        for asked in 1..=100 {
            assert_eq!(level(decibels(asked, false)), (asked, false));
        }
        assert_eq!(level(decibels(40, true)), (0, true));
        assert_eq!(level(-0.0), (100, false));
        assert_eq!(level(3.0), (100, false));
        assert_eq!(decibels(0, false), SILENT);
    }

    fn queue(state: &str, position: f64, more: &[(&str, Value)]) -> Said {
        let mut info = Map::from([
            ("item", Map::from([("uuid", "A".into())]).into()),
            ("playbackState", state.into()),
            ("readyToPlay", true.into()),
            ("position", time(millis(position))),
            ("duration", time(60_000)),
        ]);
        for (name, value) in more {
            info.set(name, value.clone());
        }
        from_queue(&info, "A")
    }

    #[test]
    fn the_queue_says_how_its_film_is_doing() {
        let on = |state, position| Said::On {
            state,
            position,
            duration: Some(60_000),
        };
        assert_eq!(queue("playing", 3.0, &[]), on(PlaybackState::Playing, 3000));
        assert_eq!(queue("paused", 3.0, &[]), on(PlaybackState::Paused, 3000));
        assert_eq!(queue("paused", 59.9, &[]), Said::Ended);
        assert_eq!(queue("stopped", 59.9, &[]), Said::Ended);
        assert_eq!(queue("stopped", 3.0, &[]), Said::Gone);
        assert_eq!(queue("loading", 0.0, &[]), Said::Loading);
        assert_eq!(
            queue("playing", 3.0, &[("playbackBufferEmpty", true.into())]),
            on(PlaybackState::Buffering, 3000)
        );
        let other = Map::from([
            ("item", Map::from([("uuid", "B".into())]).into()),
            ("playbackState", "stopped".into()),
            ("error", Map::default().into()),
        ]);
        assert_eq!(from_queue(&other, "A"), Said::Loading);
        let not_yet = Map::from([
            ("playbackState", "paused".into()),
            ("readyToPlay", false.into()),
        ]);
        assert_eq!(from_queue(&not_yet, "A"), Said::Loading);
    }

    #[test]
    fn a_live_film_has_no_length() {
        let endless = Map::from([
            ("value", 0_i64.into()),
            ("timescale", 0_i64.into()),
            ("flags", 17_i64.into()),
        ]);
        let info = Map::from([
            ("playbackState", "playing".into()),
            ("readyToPlay", true.into()),
            ("position", 4.5.into()),
            ("duration", endless.into()),
        ]);
        let said = Said::On {
            state: PlaybackState::Playing,
            position: 4500,
            duration: None,
        };
        assert_eq!(from_queue(&info, "A"), said);
    }

    #[test]
    fn a_position_beyond_all_reason_does_no_harm() {
        for far in [1e300, f64::INFINITY, f64::NAN, -1e300] {
            let at = Map::from([("value", far.into()), ("timescale", 1e-300.into())]);
            for (position, duration) in [
                (far.into(), far.into()),
                (far.into(), 60.0.into()),
                (Value::from(at.clone()), Value::from(at)),
            ] {
                let info = Map::from([
                    ("playbackState", "playing".into()),
                    ("readyToPlay", true.into()),
                    ("rate", 1.0.into()),
                    ("position", position),
                    ("duration", duration),
                ]);
                for said in [from_queue(&info, "A"), from_playback_info(&info, true)] {
                    if let Said::On { position, .. } = said {
                        assert!(position <= millis(FURTHEST));
                    }
                }
            }
        }
        assert_eq!(millis(f64::NAN), 0);
    }

    #[test]
    fn the_older_answer_is_empty_before_and_after() {
        let nothing = Map::default();
        assert_eq!(from_playback_info(&nothing, false), Said::Loading);
        assert_eq!(from_playback_info(&nothing, true), Said::Ended);
        let info = Map::from([
            ("duration", 60.0.into()),
            ("position", 2.5.into()),
            ("rate", 1.0.into()),
            ("readyToPlay", true.into()),
        ]);
        let said = Said::On {
            state: PlaybackState::Playing,
            position: 2500,
            duration: Some(60_000),
        };
        assert_eq!(from_playback_info(&info, false), said);
    }

    #[test]
    fn protected_unreadable_and_missing_are_three_things() {
        let because = |code: i64| {
            let error = Map::from([("code", code.into()), ("domain", "D".into())]);
            failure(&Map::from([("error", error.into())]))
        };
        assert_eq!(because(-11835), Some(ErrorCode::Drm));
        assert_eq!(because(-42656), Some(ErrorCode::Drm));
        assert_eq!(because(-11828), Some(ErrorCode::Format));
        assert_eq!(because(-1100), Some(ErrorCode::LoadFailed));
        assert_eq!(failure(&Map::default()), None);
    }
}
