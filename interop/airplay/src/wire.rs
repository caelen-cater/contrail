//! Messages to and from a device: HTTP and its sibling RTSP, over one connection that is
//! encrypted as soon as both sides know each other. What they carry is mostly Apple's
//! binary property lists.

use std::{io, net::SocketAddr, time::Duration};

use contrail_core::rng::Rng;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
    time::timeout,
};

use crate::{
    crypto::{Direction, derive},
    plist::{self, Map},
};

const MAX_HEAD: usize = 16 * 1024;
/// A device describes itself in a few kilobytes.
const MAX_BODY: usize = 1024 * 1024;
const WRITE: Duration = Duration::from_secs(10);

/// A request or an answer.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Message {
    /// The first line.
    pub start: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl Message {
    pub fn new(start: String) -> Self {
        Self {
            start,
            ..Self::default()
        }
    }

    pub fn with(mut self, name: &str, value: impl ToString) -> Self {
        self.headers.push((name.to_owned(), value.to_string()));
        self
    }

    pub fn body(self, kind: &str, body: Vec<u8>) -> Self {
        Self {
            body,
            ..self.with("Content-Type", kind)
        }
    }

    pub fn plist(self, map: &Map) -> Self {
        self.body("application/x-apple-binary-plist", plist::write(map))
    }

    pub fn header(&self, name: &str) -> Option<&str> {
        let mut headers = self.headers.iter();
        headers
            .find(|(found, _)| found.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.as_str())
    }

    /// Of an answer.
    pub fn status(&self) -> u16 {
        let number = self.start.split(' ').nth(1);
        number.and_then(|text| text.parse().ok()).unwrap_or(0)
    }

    pub fn map(&self) -> Option<Map> {
        plist::read(&self.body)
    }

    fn write(&self) -> Vec<u8> {
        let mut head = format!("{}\r\n", self.start);
        for (name, value) in &self.headers {
            head += &format!("{name}: {value}\r\n");
        }
        head += &format!("Content-Length: {}\r\n\r\n", self.body.len());
        [head.as_bytes(), &self.body].concat()
    }

    /// Takes the first whole message out of `bytes`, if there is one.
    fn read(bytes: &mut Vec<u8>) -> io::Result<Option<Self>> {
        let Some(end) = bytes.windows(4).position(|part| part == b"\r\n\r\n") else {
            return match bytes.len() {
                0..=MAX_HEAD => Ok(None),
                _ => Err(io::ErrorKind::InvalidData.into()),
            };
        };
        let head = String::from_utf8_lossy(&bytes[..end]).into_owned();
        let mut lines = head.split("\r\n");
        let mut message = Self::new(lines.next().unwrap_or_default().to_owned());
        for line in lines {
            if let Some((name, value)) = line.split_once(':') {
                message = message.with(name.trim(), value.trim());
            }
        }
        let length = match message.header("Content-Length") {
            None => 0,
            Some(text) => text.parse().unwrap_or(usize::MAX),
        };
        if length > MAX_BODY {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let whole = end + 4 + length;
        if bytes.len() < whole {
            return Ok(None);
        }
        message.body = bytes[end + 4..whole].to_vec();
        bytes.drain(..whole);
        Ok(Some(message))
    }
}

/// A connection to a device.
pub struct Channel {
    stream: TcpStream,
    keys: Option<(Direction, Direction)>,
    /// As it came, and after it was decrypted.
    sealed: Vec<u8>,
    plain: Vec<u8>,
}

impl Channel {
    pub fn new(stream: TcpStream) -> Self {
        // It only makes answers quicker.
        let _ = stream.set_nodelay(true);
        Self {
            stream,
            keys: None,
            sealed: Vec::new(),
            plain: Vec::new(),
        }
    }

    pub fn ends(&self) -> io::Result<(SocketAddr, SocketAddr)> {
        Ok((self.stream.local_addr()?, self.stream.peer_addr()?))
    }

    /// From here on everything is encrypted, under keys that both sides make from a
    /// secret. They have names as the device sees them, `write` for what this end writes.
    ///
    /// Fails if something is left that came before. The device has said all it had to, so
    /// that is from somebody in between, and would be taken for the device's own words.
    pub fn encrypt(
        &mut self,
        secret: &[u8],
        salt: &str,
        write: &str,
        read: &str,
    ) -> io::Result<()> {
        if !self.plain.is_empty() {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let key = |info| Direction::new(derive(secret, salt, info));
        self.keys = Some((key(write), key(read)));
        Ok(())
    }

    pub async fn send(&mut self, message: &Message) -> io::Result<()> {
        let bytes = message.write();
        let bytes = match &mut self.keys {
            Some((write, _)) => write.seal(&bytes),
            None => bytes,
        };
        timeout(WRITE, self.stream.write_all(&bytes)).await?
    }

    /// The next message. Nothing is lost when this is dropped before it is there.
    pub async fn receive(&mut self) -> io::Result<Message> {
        loop {
            if let Some(message) = Message::read(&mut self.plain)? {
                return Ok(message);
            }
            let into = match self.keys {
                Some(_) => &mut self.sealed,
                None => &mut self.plain,
            };
            if self.stream.read_buf(into).await? == 0 {
                return Err(io::ErrorKind::UnexpectedEof.into());
            }
            if let Some((_, read)) = &mut self.keys {
                let plain = read.open(&mut self.sealed);
                let plain = plain.ok_or(io::ErrorKind::InvalidData)?;
                self.plain.extend(plain);
            }
        }
    }
}

/// A random UUID.
pub fn uuid(rng: &mut Rng) -> String {
    let mut bytes: [u8; 16] = rng.bytes();
    bytes[6] = bytes[6] & 0x0f | 0x40;
    bytes[8] = bytes[8] & 0x3f | 0x80;
    let hex = |part: &[u8]| -> String { part.iter().map(|byte| format!("{byte:02X}")).collect() };
    [
        hex(&bytes[..4]),
        hex(&bytes[4..6]),
        hex(&bytes[6..8]),
        hex(&bytes[8..10]),
        hex(&bytes[10..]),
    ]
    .join("-")
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn a_message_is_taken_when_it_is_whole() {
        let message = Message::new("POST /command HTTP/1.1".to_owned())
            .with("CSeq", 4)
            .body("text/plain", b"abc".to_vec());
        let mut bytes = message.write();
        let all = [&bytes[..], b"GET"].concat();
        bytes.pop();
        assert_eq!(Message::read(&mut bytes).unwrap(), None);
        bytes = all;
        let read = Message::read(&mut bytes).unwrap().unwrap();
        assert_eq!(read.body, b"abc");
        assert_eq!(read.header("cseq"), Some("4"));
        assert_eq!(bytes, b"GET");
    }

    #[test]
    fn a_message_without_an_end_is_not_waited_for() {
        let mut long = vec![b'a'; MAX_HEAD + 1];
        assert!(Message::read(&mut long).is_err());
        for length in ["99999999", "-1", "x"] {
            let huge = format!("RTSP/1.0 200 OK\r\nContent-Length: {length}\r\n\r\n");
            assert!(Message::read(&mut huge.into_bytes()).is_err());
        }
        let mut answer = b"RTSP/1.0 470 Connection Authorization Required\r\n\r\n".to_vec();
        assert_eq!(Message::read(&mut answer).unwrap().unwrap().status(), 470);
    }

    #[test]
    fn a_uuid_looks_like_one() {
        let uuid = uuid(&mut Rng::system());
        let lengths: Vec<_> = uuid.split('-').map(str::len).collect();
        assert_eq!(lengths, [8, 4, 4, 4, 12]);
        assert_eq!(uuid.as_bytes()[14], b'4');
    }
}
