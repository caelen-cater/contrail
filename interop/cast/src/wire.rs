//! The messages of CASTV2 and how they lie in the TLS stream: four bytes of length, big
//! endian, then one protobuf message. The definition is
//! `cast/common/channel/proto/cast_channel.proto` in Open Screen.

use std::io;

use prost::Message as _;
use serde_json::Value;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

/// The two ends that every connection has.
pub const PLATFORM: &str = "receiver-0";
/// To everyone who listens.
pub const EVERYONE: &str = "*";

pub const CONNECTION: &str = "urn:x-cast:com.google.cast.tp.connection";
pub const HEARTBEAT: &str = "urn:x-cast:com.google.cast.tp.heartbeat";
pub const RECEIVER: &str = "urn:x-cast:com.google.cast.receiver";
pub const MEDIA: &str = "urn:x-cast:com.google.cast.media";
pub const WEBRTC: &str = "urn:x-cast:com.google.cast.webrtc";

/// Devices send and take no more than this in one message.
const MAX_LENGTH: usize = 64 * 1024;

#[derive(Clone, PartialEq, prost::Message)]
struct CastMessage {
    #[prost(int32, required, tag = "1")]
    protocol_version: i32,
    #[prost(string, required, tag = "2")]
    source_id: String,
    #[prost(string, required, tag = "3")]
    destination_id: String,
    #[prost(string, required, tag = "4")]
    namespace: String,
    #[prost(int32, required, tag = "5")]
    payload_type: i32,
    #[prost(string, optional, tag = "6")]
    payload_utf8: Option<String>,
    #[prost(bytes = "vec", optional, tag = "7")]
    payload_binary: Option<Vec<u8>>,
}

/// One message, with JSON in it.
#[derive(Clone, Debug, PartialEq)]
pub struct Message {
    /// Who wrote it.
    pub from: String,
    /// Who should read it.
    pub to: String,
    /// What it is about.
    pub namespace: String,
    /// What it says. `null` for the few that are not JSON.
    pub body: Value,
}

impl Message {
    /// What kind of message it is.
    pub fn kind(&self) -> &str {
        // The specification of Open Screen says `responseType` for answers. Devices, and
        // Open Screen's own receiver, say `type`.
        let kind = self
            .body
            .get("type")
            .or_else(|| self.body.get("responseType"));
        kind.and_then(Value::as_str).unwrap_or_default()
    }

    fn encode(&self) -> Vec<u8> {
        CastMessage {
            protocol_version: 0,
            source_id: self.from.clone(),
            destination_id: self.to.clone(),
            namespace: self.namespace.clone(),
            payload_type: 0,
            payload_utf8: Some(self.body.to_string()),
            payload_binary: None,
        }
        .encode_to_vec()
    }

    fn decode(bytes: &[u8]) -> Result<Self, prost::DecodeError> {
        let message = CastMessage::decode(bytes)?;
        let text = message.payload_utf8.unwrap_or_default();
        Ok(Self {
            from: message.source_id,
            to: message.destination_id,
            namespace: message.namespace,
            body: serde_json::from_str(&text).unwrap_or(Value::Null),
        })
    }
}

/// Writes one message.
pub async fn write(stream: &mut (impl AsyncWrite + Unpin), message: &Message) -> io::Result<()> {
    let body = message.encode();
    let length = u32::try_from(body.len())
        .ok()
        .filter(|_| body.len() <= MAX_LENGTH)
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "the message is too long"))?;
    let mut frame = length.to_be_bytes().to_vec();
    frame.extend(body);
    stream.write_all(&frame).await?;
    stream.flush().await
}

/// Reads one message. A stream that has ended is an error like any other.
pub async fn read(stream: &mut (impl AsyncRead + Unpin)) -> io::Result<Message> {
    let length = stream.read_u32().await? as usize;
    if length > MAX_LENGTH {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "the message is too long",
        ));
    }
    let mut body = vec![0; length];
    stream.read_exact(&mut body).await?;
    Message::decode(&body).map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use serde_json::json;

    use super::*;

    fn ping() -> Message {
        Message {
            from: "a".into(),
            to: "b".into(),
            namespace: "n".into(),
            body: json!({ "type": "PING" }),
        }
    }

    #[tokio::test]
    async fn a_message_has_the_bytes_that_the_definition_says() {
        let mut bytes = Vec::new();
        write(&mut bytes, &ping()).await.unwrap();
        // Written by hand from the definition: field number times eight, plus 0 for a
        // number and 2 for text.
        let mut expected = vec![0, 0, 0, 30];
        expected.extend([0x08, 0]);
        expected.extend([0x12, 1, b'a', 0x1a, 1, b'b', 0x22, 1, b'n']);
        expected.extend([0x28, 0, 0x32, 15]);
        expected.extend(br#"{"type":"PING"}"#);
        assert_eq!(bytes, expected);
        assert_eq!(read(&mut bytes.as_slice()).await.unwrap(), ping());
    }

    #[tokio::test]
    async fn what_is_not_json_is_still_a_message() {
        let message = CastMessage {
            payload_type: 1,
            payload_binary: Some(vec![1, 2, 3]),
            namespace: "urn:x-cast:com.google.cast.tp.deviceauth".into(),
            ..CastMessage::default()
        };
        let body = message.encode_to_vec();
        let mut bytes = (body.len() as u32).to_be_bytes().to_vec();
        bytes.extend(body);
        let read = read(&mut bytes.as_slice()).await.unwrap();
        assert_eq!((read.body, read.from.as_str()), (Value::Null, ""));
    }

    #[tokio::test]
    async fn nonsense_is_an_error_and_not_a_lot_of_memory() {
        for bytes in [
            &[0xff, 0xff, 0xff, 0xff, 1][..],
            &[0, 0, 0, 2, 0xff, 0xff],
            &[0, 0, 0, 9, 1],
            &[],
        ] {
            assert!(read(&mut &bytes[..]).await.is_err());
        }
        let mut long = ping();
        long.body = json!({ "type": "x".repeat(MAX_LENGTH) });
        assert!(write(&mut Vec::new(), &long).await.is_err());
    }
}
