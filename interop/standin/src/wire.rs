//! CASTV2 messages, written out by hand and not with the code of the sender, so that the
//! two do not share a mistake.

use std::io;

use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Message {
    pub from: String,
    pub to: String,
    pub namespace: String,
    pub text: String,
}

fn varint(out: &mut Vec<u8>, mut value: usize) {
    while value > 0x7f {
        out.push(value as u8 & 0x7f | 0x80);
        value >>= 7;
    }
    out.push(value as u8);
}

fn take(bytes: &mut &[u8]) -> Option<usize> {
    let mut value = 0;
    for shift in (0..63).step_by(7) {
        let (first, rest) = bytes.split_first()?;
        *bytes = rest;
        value |= usize::from(first & 0x7f) << shift;
        if first & 0x80 == 0 {
            return Some(value);
        }
    }
    None
}

impl Message {
    fn encode(&self) -> Vec<u8> {
        let mut out = vec![0x08, 0];
        for (field, text) in [
            (2, &self.from),
            (3, &self.to),
            (4, &self.namespace),
            (6, &self.text),
        ] {
            if field == 6 {
                out.extend([0x28, 0]);
            }
            out.push(field << 3 | 2);
            varint(&mut out, text.len());
            out.extend(text.as_bytes());
        }
        out
    }

    fn decode(mut bytes: &[u8]) -> Option<Self> {
        let mut message = Self::default();
        let mut seen = 0_u8;
        while !bytes.is_empty() {
            let tag = take(&mut bytes)?;
            match tag & 7 {
                0 => {
                    take(&mut bytes)?;
                }
                2 => {
                    let length = take(&mut bytes)?;
                    let (value, rest) = bytes.split_at_checked(length)?;
                    bytes = rest;
                    let text = String::from_utf8_lossy(value).into_owned();
                    match tag >> 3 {
                        2 => message.from = text,
                        3 => message.to = text,
                        4 => message.namespace = text,
                        6 => message.text = text,
                        _ => {}
                    }
                }
                _ => return None,
            }
            seen |= 1 << (tag >> 3).min(7);
        }
        // Everything that the definition calls `required`.
        (seen & 0b11_1110 == 0b11_1110).then_some(message)
    }
}

pub async fn write(to: &mut (impl AsyncWrite + Unpin), message: &Message) -> io::Result<()> {
    let body = message.encode();
    to.write_all(&(body.len() as u32).to_be_bytes()).await?;
    to.write_all(&body).await?;
    to.flush().await
}

pub async fn read(from: &mut (impl AsyncRead + Unpin)) -> io::Result<Message> {
    let mut length = [0; 4];
    from.read_exact(&mut length).await?;
    let mut body = vec![0; u32::from_be_bytes(length).min(65_536) as usize];
    from.read_exact(&mut body).await?;
    Message::decode(&body).ok_or_else(|| io::ErrorKind::InvalidData.into())
}
