//! One finished Noise channel, as either side uses it.

use crate::{
    envelope::{Envelope, VERSION, kind},
    identity::PeerKeys,
    ids::{ChannelId, DeviceId},
    message::{Body, MessageError, RawMessage},
    noise::{NoiseError, Transport},
};

pub(crate) struct SecureChannel {
    pub ch: ChannelId,
    pub peer: DeviceId,
    pub keys: PeerKeys,
    me: DeviceId,
    transport: Transport,
    next_id: u64,
}

pub(crate) struct Received {
    pub message: Result<RawMessage, MessageError>,
    /// Whether messages before this one never came.
    pub gap: bool,
}

impl SecureChannel {
    pub fn new(ch: ChannelId, me: DeviceId, keys: PeerKeys, transport: Transport) -> Self {
        Self {
            ch,
            peer: keys.id(),
            keys,
            me,
            transport,
            next_id: 1,
        }
    }

    pub fn new_request_id(&mut self) -> u64 {
        self.next_id += 1;
        self.next_id - 1
    }

    pub fn seal(
        &mut self,
        id: Option<u64>,
        re: Option<u64>,
        body: &Body,
    ) -> Result<Envelope, NoiseError> {
        let message = RawMessage {
            kind: body.kind().to_owned(),
            id,
            re,
            body: body.to_map(),
        };
        let (seq, sealed) = self.transport.seal(&message.encode())?;
        Ok(envelope(
            &self.me,
            &self.peer,
            kind::MSG,
            seq,
            self.ch,
            sealed,
        ))
    }

    /// Opens a `msg`. An error means that it was dropped and nothing changed.
    pub fn open(&mut self, envelope: &Envelope) -> Result<Received, NoiseError> {
        let opened = self.transport.open(envelope.seq, &envelope.body)?;
        Ok(Received {
            message: RawMessage::decode(&opened.plaintext),
            gap: opened.gap,
        })
    }
}

pub(crate) fn envelope(
    from: &DeviceId,
    to: &DeviceId,
    kind: &str,
    seq: u64,
    ch: ChannelId,
    body: Vec<u8>,
) -> Envelope {
    Envelope {
        v: VERSION,
        from: from.as_str().to_owned(),
        to: to.as_str().to_owned(),
        kind: kind.to_owned(),
        seq,
        ch: Some(ch),
        body,
    }
}
