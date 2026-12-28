//! Fetches what a sender asks for and finds out how long it is. That is all the playing
//! that a stand-in does.

use std::time::Duration;

use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
    time::timeout,
};

/// Where the length of an MP4 file is looked for.
const ENOUGH: usize = 64 * 1024 * 1024;

/// What was at an address.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Film {
    /// Seconds.
    Lasts(f64),
    /// A picture, or a stream whose length is not known.
    Endless,
}

/// What a player says when there is no way to a film.
pub const NETWORK: u64 = 103;

/// Gives the number that a real player would give for its failure.
pub async fn fetch(url: &str, mime: &str) -> Result<Film, u64> {
    const FORMAT: u64 = 104;
    let bytes = match timeout(Duration::from_secs(20), get(url)).await {
        Ok(Some(bytes)) => bytes,
        _ => return Err(NETWORK),
    };
    match mime {
        "video/mp4" | "audio/mp4" => length(&bytes).map(Film::Lasts).ok_or(FORMAT),
        "application/vnd.apple.mpegurl" if !bytes.starts_with(b"#EXTM3U") => Err(FORMAT),
        _ if bytes.is_empty() => Err(FORMAT),
        _ => Ok(Film::Endless),
    }
}

async fn get(url: &str) -> Option<Vec<u8>> {
    // Real devices speak https too. Nothing that a test serves does.
    let rest = url.strip_prefix("http://")?;
    let (host, path) = rest.split_at_checked(rest.find('/')?)?;
    let address = if host.contains(':') && !host.ends_with(']') {
        host.to_owned()
    } else {
        format!("{host}:80")
    };
    let mut stream = TcpStream::connect(address).await.ok()?;
    let request = format!(
        "GET {path} HTTP/1.1\r\nHost: {host}\r\nRange: bytes=0-\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(request.as_bytes()).await.ok()?;
    let mut answer = Vec::new();
    stream
        .take(ENOUGH as u64)
        .read_to_end(&mut answer)
        .await
        .ok()?;
    let end = answer.windows(4).position(|part| part == b"\r\n\r\n")?;
    let head = String::from_utf8_lossy(&answer[..end]).into_owned();
    let status = head.split(' ').nth(1)?;
    ["200", "206"]
        .contains(&status)
        .then(|| answer.split_off(end + 4))
}

/// Reads the movie header of an MP4 file, wherever it is.
fn length(bytes: &[u8]) -> Option<f64> {
    let at = bytes.windows(4).position(|name| name == b"mvhd")? + 4;
    let number = |from: usize, size: usize| -> Option<u64> {
        let bytes = bytes.get(at + from..at + from + size)?;
        Some(
            bytes
                .iter()
                .fold(0, |sum, byte| sum << 8 | u64::from(*byte)),
        )
    };
    let (scale, length) = match number(0, 1)? {
        0 => (number(12, 4)?, number(16, 4)?),
        _ => (number(20, 4)?, number(24, 8)?),
    };
    (scale > 0).then(|| length as f64 / scale as f64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_movie_header_says_how_long_it_is() {
        let mut short = b"\0\0\0\x6cmvhd\0\0\0\0".to_vec();
        short.extend([0; 8]);
        short.extend([0, 0, 0x03, 0xe8, 0, 0, 0x0b, 0xb8]);
        assert_eq!(length(&short), Some(3.0));
        assert_eq!(length(b"mvhd\0"), None);
        assert_eq!(length(b"<html>"), None);
    }
}
