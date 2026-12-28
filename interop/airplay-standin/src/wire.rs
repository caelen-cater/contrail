//! Requests and answers, encrypted or not, with code that has nothing in common with the
//! sender's.

use std::{collections::BTreeMap, io};

use chacha20poly1305::{
    ChaCha20Poly1305, KeyInit,
    aead::{Aead, Payload},
};
use plist::{Dictionary, Value};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::tcp::{OwnedReadHalf, OwnedWriteHalf},
};

#[derive(Clone, Debug, Default)]
pub struct Message {
    pub start: String,
    /// By name, in small letters.
    pub headers: BTreeMap<String, String>,
    pub body: Vec<u8>,
}

impl Message {
    pub fn word(&self, number: usize) -> &str {
        self.start.split(' ').nth(number).unwrap_or_default()
    }

    pub fn list(&self) -> Dictionary {
        read_list(&self.body)
    }
}

pub fn read_list(bytes: &[u8]) -> Dictionary {
    let value = Value::from_reader(io::Cursor::new(bytes));
    let list = value.ok().and_then(Value::into_dictionary);
    list.unwrap_or_default()
}

pub fn write_list(list: Dictionary) -> Vec<u8> {
    let mut bytes = Vec::new();
    let value = Value::Dictionary(list);
    value.to_writer_binary(&mut bytes).expect("it is memory");
    bytes
}

pub struct Key(ChaCha20Poly1305, u64);

impl Key {
    pub fn new(key: [u8; 32]) -> Self {
        Self(ChaCha20Poly1305::new(&key.into()), 0)
    }

    fn nonce(&mut self) -> [u8; 12] {
        let mut nonce = [0; 12];
        nonce[4..].copy_from_slice(&self.1.to_le_bytes());
        self.1 += 1;
        nonce
    }
}

pub struct Reader {
    from: OwnedReadHalf,
    key: Option<Key>,
    plain: Vec<u8>,
}

impl Reader {
    pub fn new(from: OwnedReadHalf, key: Option<Key>) -> Self {
        Self {
            from,
            key,
            plain: Vec::new(),
        }
    }

    pub fn encrypt(&mut self, key: Key) {
        self.key = Some(key);
    }

    async fn more(&mut self) -> io::Result<()> {
        let Some(key) = &mut self.key else {
            return match self.from.read_buf(&mut self.plain).await? {
                0 => Err(io::ErrorKind::UnexpectedEof.into()),
                _ => Ok(()),
            };
        };
        let length = self.from.read_u16_le().await?;
        let mut frame = vec![0; usize::from(length) + 16];
        self.from.read_exact(&mut frame).await?;
        let payload = Payload {
            msg: &frame,
            aad: &length.to_le_bytes(),
        };
        let nonce = key.nonce();
        let plain = key.0.decrypt(&nonce.into(), payload);
        self.plain
            .extend(plain.map_err(|_| io::Error::other("it is encrypted with something else"))?);
        Ok(())
    }

    pub async fn read(&mut self) -> io::Result<Message> {
        loop {
            let text = String::from_utf8_lossy(&self.plain);
            if let Some((head, _)) = text.split_once("\r\n\r\n") {
                let mut lines = head.split("\r\n");
                let mut message = Message {
                    start: lines.next().unwrap_or_default().to_owned(),
                    ..Message::default()
                };
                for (name, value) in lines.filter_map(|line| line.split_once(": ")) {
                    let name = name.to_ascii_lowercase();
                    message.headers.insert(name, value.to_owned());
                }
                let length = message.headers.get("content-length");
                let length = length.map_or(Ok(0), |length| length.parse::<usize>());
                let length = length.map_err(io::Error::other)?;
                let start = head.len() + 4;
                if self.plain.len() >= start + length {
                    message.body = self.plain[start..start + length].to_vec();
                    self.plain.drain(..start + length);
                    return Ok(message);
                }
            }
            self.more().await?;
        }
    }
}

pub struct Writer {
    to: OwnedWriteHalf,
    key: Option<Key>,
}

impl Writer {
    pub fn new(to: OwnedWriteHalf, key: Option<Key>) -> Self {
        Self { to, key }
    }

    pub fn encrypt(&mut self, key: Key) {
        self.key = Some(key);
    }

    pub async fn write(
        &mut self,
        start: &str,
        headers: &[(&str, &str)],
        body: &[u8],
    ) -> io::Result<()> {
        let mut head = format!("{start}\r\n");
        for (name, value) in headers {
            head += &format!("{name}: {value}\r\n");
        }
        head += &format!("Content-Length: {}\r\n\r\n", body.len());
        let bytes = [head.as_bytes(), body].concat();
        let Some(key) = &mut self.key else {
            return self.to.write_all(&bytes).await;
        };
        for part in bytes.chunks(1024) {
            let length = (part.len() as u16).to_le_bytes();
            let payload = Payload {
                msg: part,
                aad: &length,
            };
            let nonce = key.nonce();
            let sealed = key.0.encrypt(&nonce.into(), payload).expect("short enough");
            self.to.write_all(&[&length[..], &sealed].concat()).await?;
        }
        Ok(())
    }
}
