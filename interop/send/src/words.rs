//! What people read. It follows `apps/web/src/words.ts`: what went wrong, then what to do.

use contrail_core::{
    Millis,
    backend::{BackendError, Device, Playback},
    message::{ErrorCode, PlaybackState},
};

/// `83000` is `1:23`. Hours appear when `of`, the longest time next to it, has them.
pub fn clock(time: Millis, of: Millis) -> String {
    let seconds = time / 1000;
    let (hours, minutes, seconds) = (seconds / 3600, seconds / 60 % 60, seconds % 60);
    if of >= 3_600_000 {
        format!("{hours}:{minutes:02}:{seconds:02}")
    } else {
        format!("{minutes}:{seconds:02}")
    }
}

/// Reads `90`, `1:30` and `1:02:03` as milliseconds.
pub fn time(text: &str) -> Option<Millis> {
    let mut seconds: u64 = 0;
    for part in text.split(':') {
        seconds = seconds.checked_mul(60)?.checked_add(part.parse().ok()?)?;
    }
    seconds.checked_mul(1000)
}

pub fn kind_of(device: &Device) -> &'static str {
    match device.key.system.as_str() {
        "contrail" => "Contrail",
        "google-cast" => "Google Cast",
        "airplay" => "AirPlay",
        _ => "",
    }
}

pub fn abilities(device: &Device) -> String {
    let abilities = &device.abilities;
    let mut words = vec![];
    words.extend(abilities.url.then_some("links"));
    words.extend((abilities.url || abilities.file).then_some("files"));
    words.extend(abilities.mirror.then_some("live pictures"));
    words.join(", ")
}

pub fn state(playback: &Playback, position: Millis) -> String {
    let what = match playback.state {
        PlaybackState::Idle => return "Nothing is on".to_owned(),
        PlaybackState::Connecting => "Starting",
        PlaybackState::Loading => "Loading",
        PlaybackState::Playing => "Playing",
        PlaybackState::Paused => "Paused",
        PlaybackState::Buffering => "Waiting for data",
        PlaybackState::Ended => "Finished",
        PlaybackState::Error => "Stopped",
    };
    let mut words = what.to_owned();
    if let Some(title) = &playback.title {
        words += &format!("  {title}");
    }
    if let Some(duration) = playback.duration {
        words += &format!(
            "  {} of {}",
            clock(position, duration),
            clock(duration, duration)
        );
    }
    words += &format!("  volume {}", playback.volume.level);
    if playback.volume.muted {
        words += ", muted";
    }
    words
}

/// Why a film stopped.
pub fn failed(error: Option<&ErrorCode>, display: &str) -> String {
    let (what, next) = match error {
        Some(ErrorCode::Drm) => (
            "This video is protected.".to_owned(),
            "Its makers do not let it leave their own apps. Try their app on the TV itself.",
        ),
        Some(ErrorCode::Format) => (
            format!("{display} cannot play this format."),
            "MP4 videos, MP3 music and JPEG or PNG pictures nearly always work.",
        ),
        _ => (
            format!("{display} could not open that."),
            "The address may be wrong, or only work where you are signed in. Use one that leads straight to a video, a picture or music.",
        ),
    };
    format!("{what} {next}")
}

/// Why something else did not work.
pub fn refused(error: &BackendError, display: &str) -> String {
    match error {
        BackendError::NotFound | BackendError::Unreachable => {
            format!("{display} did not answer. Check that it is switched on and on the same network.")
        }
        BackendError::NotSupported => format!("{display} cannot do that."),
        BackendError::Code => {
            "That code did not work. Look at the display again: it may have changed since you read it.".to_owned()
        }
        BackendError::Refused => {
            format!("Someone said no on {display}. If that was a mistake, try again with its new code.")
        }
        BackendError::Busy { by } => format!(
            "{} is showing something on {display}. Yours can replace it with --replace.",
            by.as_deref().unwrap_or("Someone")
        ),
        #[cfg(feature = "airplay")]
        BackendError::Other(reason) if reason == contrail_interop_airplay::PRIVATE => format!(
            "{display} only takes the people in its Apple Home, or its owner. In the Home app, under Speakers & TV, or in its own settings for AirPlay, let in everybody on the same network."
        ),
        BackendError::Other(reason) => {
            format!("Something went wrong with {display}. Try again. ({reason})")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn times_are_read_and_written() {
        assert_eq!(clock(83_000, 83_000), "1:23");
        assert_eq!(clock(83_000, 3_600_000), "0:01:23");
        for (text, expected) in [
            ("90", Some(90_000)),
            ("1:30", Some(90_000)),
            ("1:02:03", Some(3_723_000)),
            ("", None),
            ("1:x", None),
            ("99999999999999999999", None),
        ] {
            assert_eq!(time(text), expected, "{text}");
        }
    }
}
