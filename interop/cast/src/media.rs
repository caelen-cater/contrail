//! What a player has to be told about a film, and what it says when it cannot play it.

use contrail_core::message::ErrorCode;

/// The type of what is at an address, from its ending. The player asks for one, and looks
/// at the film itself when it is wrong.
pub fn guess(url: &str) -> &'static str {
    let path = url.split(['?', '#']).next().unwrap_or(url);
    let name = path.rsplit('/').next().unwrap_or(path);
    let ending = name.rsplit_once('.').map_or("", |(_, ending)| ending);
    match ending.to_ascii_lowercase().as_str() {
        "m3u8" => "application/vnd.apple.mpegurl",
        "mpd" => "application/dash+xml",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "mp3" => "audio/mpeg",
        "m4a" | "aac" => "audio/mp4",
        "ogg" | "oga" | "opus" => "audio/ogg",
        "flac" => "audio/flac",
        "wav" => "audio/wav",
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        _ => "video/mp4",
    }
}

/// The player's error numbers, as `pychromecast` (MIT) lists them.
pub fn error(code: u64) -> ErrorCode {
    match code {
        200..=203 => ErrorCode::Drm,
        // The first two are a decoder's, the third a buffer that did not take the film,
        // and the rest segments and playlists that make no sense.
        102 | 104 | 110 | 315 | 316 | 322 | 332 | 411 | 412 | 421..=423 | 431 => ErrorCode::Format,
        _ => ErrorCode::LoadFailed,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_type_follows_from_the_end_of_the_address() {
        for (url, mime) in [
            ("https://a.example/film.MP4?t=1.mp3", "video/mp4"),
            (
                "https://a.example/live/index.m3u8#x",
                "application/vnd.apple.mpegurl",
            ),
            ("https://a.example/photo.jpeg", "image/jpeg"),
            ("https://a.example", "video/mp4"),
            ("https://a.example/watch", "video/mp4"),
        ] {
            assert_eq!(guess(url), mime, "{url}");
        }
    }

    #[test]
    fn protected_unreadable_and_missing_are_three_things() {
        assert_eq!(error(202), ErrorCode::Drm);
        assert_eq!(error(104), ErrorCode::Format);
        assert_eq!(error(103), ErrorCode::LoadFailed);
        assert_eq!(error(905), ErrorCode::LoadFailed);
    }
}
