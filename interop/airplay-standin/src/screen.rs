//! Takes a live screen: decrypts what comes and keeps it. Written from tvpipe's
//! description of the protocol (docs/airplay-mirroring.md there).

use std::{io, net::IpAddr, time::Duration};

use chacha20poly1305::{
    ChaCha20Poly1305, KeyInit,
    aead::{Aead, Payload},
};
use plist::{Dictionary, Value};
use tokio::{
    io::AsyncReadExt,
    net::{TcpListener, TcpStream, UdpSocket},
    time::timeout,
};

use crate::{Shared, list, lock, pairing::key};

/// One picture, or what a decoder has to know before it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Picture {
    /// The first bytes of an `avcC`, with SPS and PPS.
    Decoder(Vec<u8>),
    /// An access unit with the length in front of each part, in four bytes.
    Frame {
        is_key: bool,
        data: Vec<u8>,
        /// Seconds, in units of 2^-32.
        time: u64,
    },
}

fn number(list: &Dictionary, name: &str) -> Option<u64> {
    let value = list.get(name)?;
    let signed = || value.as_signed_integer().map(|number| number as u64);
    value.as_unsigned_integer().or_else(signed)
}

fn port(port: u16) -> Value {
    Value::from(u64::from(port))
}

pub async fn pictures(
    device: &Shared,
    here: IpAddr,
    secret: Option<&[u8]>,
    stream: &Dictionary,
) -> Option<Dictionary> {
    let id = number(stream, "streamConnectionID")?;
    let salt = format!("DataStream-Salt{id}");
    let key = key(secret?, &salt, "DataStream-Output-Encryption-Key");
    let listener = TcpListener::bind((here, 0)).await.ok()?;
    let at = listener.local_addr().ok()?.port();
    let device = device.clone();
    tokio::spawn(async move {
        if let Ok((stream, _)) = listener.accept().await {
            let _ = watch(&device, stream, key).await;
        }
    });
    Some(list([("dataPort", port(at))]))
}

async fn watch(device: &Shared, mut from: TcpStream, key: [u8; 32]) -> io::Result<()> {
    let cipher = ChaCha20Poly1305::new(&key.into());
    let mut count = 0_u64;
    loop {
        let mut head = [0; 128];
        from.read_exact(&mut head).await?;
        let size = u32::from_le_bytes([head[0], head[1], head[2], head[3]]);
        let mut body = vec![0; size as usize];
        from.read_exact(&mut body).await?;
        let picture = match head[4] {
            0 => {
                let mut nonce = [0; 12];
                nonce[4..].copy_from_slice(&count.to_le_bytes());
                count += 1;
                let payload = Payload {
                    msg: &body,
                    aad: &head,
                };
                let data = cipher.decrypt(&nonce.into(), payload);
                let time = head[8..16].try_into().expect("eight bytes");
                Picture::Frame {
                    is_key: head[5] == 0x10,
                    data: data.map_err(|_| io::Error::other("encrypted with something else"))?,
                    time: u64::from_le_bytes(time),
                }
            }
            1 => Picture::Decoder(body),
            _ => continue,
        };
        lock(device).pictures.push(picture);
    }
}

pub async fn sound(device: &Shared, here: IpAddr, stream: &Dictionary) -> Option<Dictionary> {
    let key: [u8; 32] = stream.get("shk")?.as_data()?.try_into().ok()?;
    let cipher = ChaCha20Poly1305::new(&key.into());
    let data = UdpSocket::bind((here, 0)).await.ok()?;
    let control = UdpSocket::bind((here, 0)).await.ok()?;
    let ports = [&data, &control].map(|socket| socket.local_addr().map_or(0, |at| at.port()));
    let device = device.clone();
    tokio::spawn(async move {
        let mut packet = [0; 2048];
        // Packets to the second port say when to play, which nothing here does.
        let _control = control;
        while let Ok(Ok(size)) = timeout(Duration::from_secs(10), data.recv(&mut packet)).await {
            let Some((head, rest)) = packet[..size].split_at_checked(12) else {
                continue;
            };
            // Of a packet that repeats earlier ones, how long those are is not a secret.
            let is_repeating = head[1] & 0x7f == 97;
            let blocks = rest.chunks(4).take_while(|block| block[0] & 0x80 != 0);
            let clear = if is_repeating {
                4 * blocks.count() + 1
            } else {
                0
            };
            let sealed = rest.get(clear..).and_then(<[u8]>::split_last_chunk::<8>);
            let Some((sealed, number)) = sealed else {
                continue;
            };
            let mut nonce = [0; 12];
            nonce[4..].copy_from_slice(number);
            let payload = Payload {
                msg: sealed,
                aad: &head[4..],
            };
            if cipher.decrypt(&nonce.into(), payload).is_ok() {
                lock(&device).sounds += 1;
            }
        }
    });
    let one = |at| Value::Dictionary(list([("streamConnectionKeyPort", port(at))]));
    let ways = list([
        ("streamConnectionTypeRTP", one(ports[0])),
        ("streamConnectionTypeRTCP", one(ports[1])),
    ]);
    Some(list([
        ("dataPort", port(ports[0])),
        ("controlPort", port(ports[1])),
        ("streamConnections", Value::Dictionary(ways)),
    ]))
}
