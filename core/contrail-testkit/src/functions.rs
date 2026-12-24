//! The functions of `spec/conformance/DRIVER.md`, which hold no state. The test
//! vectors in `spec/vectors` run through them.

use contrail_core::{
    address::{RelayAddress, direct_address},
    cbor::Value as Cbor,
    cpace,
    envelope::Envelope,
    identity::{Identity, verify_proof},
    ids::{ChannelId, DeviceId},
    message::RawMessage,
    noise::{Handshake, Local, Pattern, prologue},
    pairing::{PairingLink, PairingSecret, Psk, TypedCode},
    rng::Rng,
};
use serde_json::{Value, json};

use crate::json::{Problem, array, bytes, from_cbor, text, to_hex, to_map};

/// Every function, by its `do`.
pub const NAMES: [&str; 16] = [
    "identity",
    "verify_proof",
    "relay_auth",
    "envelope.encode",
    "envelope.decode",
    "message.encode",
    "message.decode",
    "code.parse",
    "link.parse",
    "link.build",
    "relay.host_value",
    "psk",
    "cpace",
    "cpace.ci",
    "noise",
    "hello",
];

/// Calls a function. `None` when there is none with that name.
pub fn call(name: &str, request: &Value) -> Option<Result<Value, Problem>> {
    Some(match name {
        "hello" => Ok(json!({
            "name": "contrail-core",
            "version": env!("CARGO_PKG_VERSION"),
            "roles": ["sender", "receiver"],
            "vectors": true,
        })),
        "identity" => identity(request),
        "verify_proof" => proof(request),
        "relay_auth" => relay_auth(request),
        "envelope.encode" => encode_envelope(request),
        "envelope.decode" => decode_envelope(request),
        "message.encode" => encode_message(request),
        "message.decode" => decode_message(request),
        "code.parse" => parse_code(request),
        "link.parse" => parse_link(request),
        "link.build" => build_link(request),
        "relay.host_value" => host_value(request),
        "psk" => psk(request),
        "cpace" => cpace(request),
        "cpace.ci" => cpace_ci(request),
        "noise" => noise(request),
        _ => return None,
    })
}

fn say(error: impl ToString) -> Problem {
    error.to_string()
}

fn device(request: &Value, field: &str) -> Result<DeviceId, Problem> {
    DeviceId::parse(text(request, field)?).map_err(say)
}

fn identity(request: &Value) -> Result<Value, Problem> {
    let identity = Identity::from_keys(&array(request, "idSeed")?, &array(request, "staticKey")?);
    let keys = identity.public();
    Ok(json!({
        "idk": to_hex(&keys.idk),
        "xpk": to_hex(&keys.xpk),
        "deviceId": identity.id().as_str(),
        "fingerprint": keys.fingerprint(),
        "proof": to_hex(&identity.proof()),
    }))
}

fn proof(request: &Value) -> Result<Value, Problem> {
    let sound = match (
        array(request, "idk"),
        array(request, "xpk"),
        array(request, "proof"),
    ) {
        (Ok(idk), Ok(xpk), Ok(proof)) => verify_proof(&idk, &xpk, &proof),
        _ => false,
    };
    Ok(json!({ "valid": sound }))
}

fn relay_auth(request: &Value) -> Result<Value, Problem> {
    // The static key has no part in it.
    let identity = Identity::from_keys(&array(request, "idSeed")?, &[1; 32]);
    let sig = identity.sign_relay_auth(
        text(request, "host")?,
        &device(request, "room")?,
        text(request, "role")?,
        &array(request, "nonce")?,
    );
    Ok(json!({ "sig": to_hex(&sig) }))
}

fn encode_envelope(request: &Value) -> Result<Value, Problem> {
    let map = to_map(&request["envelope"])?;
    let read = || {
        Ok::<_, contrail_core::cbor::BadField>(Envelope {
            v: map.uint("v")?,
            from: map.text("from")?.to_owned(),
            to: map.text("to")?.to_owned(),
            kind: map.text("type")?.to_owned(),
            seq: map.uint("seq")?,
            ch: match map.get("ch") {
                Some(_) => Some(ChannelId(map.array("ch")?)),
                None => None,
            },
            body: map.bytes("body")?.to_vec(),
        })
    };
    Ok(json!({ "bytes": to_hex(&read().map_err(say)?.encode().map_err(say)?) }))
}

fn decode_envelope(request: &Value) -> Result<Value, Problem> {
    let envelope = Envelope::decode(&bytes(request, "bytes")?).map_err(say)?;
    let mut out = json!({
        "v": envelope.v,
        "from": envelope.from,
        "to": envelope.to,
        "type": envelope.kind,
        "seq": envelope.seq,
        "body": { "$bytes": to_hex(&envelope.body) },
    });
    if let Some(ch) = envelope.ch {
        out["ch"] = json!({ "$bytes": to_hex(&ch.0) });
    }
    Ok(json!({ "envelope": out }))
}

fn encode_message(request: &Value) -> Result<Value, Problem> {
    let raw = RawMessage::decode(&to_map(&request["message"])?.encode()).map_err(say)?;
    raw.typed().map_err(say)?;
    Ok(json!({ "bytes": to_hex(&raw.encode()) }))
}

fn decode_message(request: &Value) -> Result<Value, Problem> {
    let raw = RawMessage::decode(&bytes(request, "bytes")?).map_err(say)?;
    raw.typed().map_err(say)?;
    let mut out = json!({ "type": raw.kind, "body": from_cbor(&Cbor::Map(raw.body)) });
    for (field, value) in [("id", raw.id), ("re", raw.re)] {
        if let Some(value) = value {
            out[field] = json!(value);
        }
    }
    Ok(json!({ "message": out }))
}

fn parse_code(request: &Value) -> Result<Value, Problem> {
    let code = TypedCode::parse(text(request, "text")?).map_err(say)?;
    Ok(json!({ "public": code.public_half(), "secret": code.secret_half() }))
}

fn parse_link(request: &Value) -> Result<Value, Problem> {
    let link = PairingLink::parse(text(request, "url")?).map_err(say)?;
    Ok(json!({
        "deviceId": link.receiver.as_str(),
        "relay": link.relay.map(|relay| relay.to_string()),
        "direct": link.direct,
        "secret": to_hex(link.secret.as_bytes()),
    }))
}

fn build_link(request: &Value) -> Result<Value, Problem> {
    let addresses = request["direct"].as_array().cloned().unwrap_or_default();
    let link = PairingLink {
        receiver: device(request, "deviceId")?,
        relay: match request["relay"].as_str() {
            Some(relay) => Some(RelayAddress::parse(relay).map_err(say)?),
            None => None,
        },
        direct: addresses
            .iter()
            .map(|address| direct_address(address.as_str().unwrap_or_default()).map_err(say))
            .collect::<Result<_, _>>()?,
        secret: PairingSecret::from_bytes(array(request, "secret")?),
    };
    Ok(json!({ "url": link.to_url() }))
}

fn host_value(request: &Value) -> Result<Value, Problem> {
    let relay = RelayAddress::parse(text(request, "relay")?).map_err(say)?;
    Ok(json!({ "host": relay.host_value() }))
}

fn psk(request: &Value) -> Result<Value, Problem> {
    let kind = text(request, "kind")?;
    if !matches!(kind, "qr" | "code") {
        return Err(format!("{kind} is not a kind of key"));
    }
    Ok(json!({ "psk": to_hex(Psk::derive(&bytes(request, "ikm")?, kind).as_bytes()) }))
}

fn cpace(request: &Value) -> Result<Value, Problem> {
    let associated = |field| match request.get(field) {
        Some(_) => bytes(request, field),
        None => Ok(Vec::new()),
    };
    let inputs = cpace::Inputs {
        password: bytes(request, "prs")?.into(),
        session: bytes(request, "sid")?,
        channel: bytes(request, "ci")?,
        associated: [associated("ada")?, associated("adb")?],
    };
    let (scalar, peer) = (array(request, "scalar")?, bytes(request, "peer")?);
    let (share, key) = match text(request, "role")? {
        "a" => {
            let (initiator, share) = cpace::Initiator::with_scalar_for_tests(&inputs, &scalar)
                .ok_or("the scalar is not one")?;
            (share, initiator.finish(&peer).map_err(say)?)
        }
        "b" => cpace::respond_with_scalar_for_tests(&inputs, &peer, &scalar)
            .ok_or("the scalar is not one")?
            .map_err(say)?,
        role => return Err(format!("{role} is not a role")),
    };
    Ok(json!({ "share": to_hex(&share), "isk": to_hex(key.as_bytes()) }))
}

fn cpace_ci(request: &Value) -> Result<Value, Problem> {
    let (sender, receiver) = (device(request, "sender")?, device(request, "receiver")?);
    Ok(json!({ "ci": to_hex(&cpace::channel_input(&sender, &receiver, text(request, "public")?)) }))
}

struct Side {
    static_key: [u8; 32],
    ephemeral: [u8; 32],
    payloads: std::vec::IntoIter<Vec<u8>>,
}

impl Side {
    fn read(request: &Value) -> Result<Self, Problem> {
        let payloads = request["payloads"].as_array().cloned().unwrap_or_default();
        let payloads: Vec<Vec<u8>> = payloads
            .iter()
            .map(|payload| crate::json::from_hex(payload.as_str().ok_or("a payload is text")?))
            .collect::<Result<_, _>>()?;
        Ok(Self {
            static_key: array(request, "static")?,
            ephemeral: array(request, "ephemeral")?,
            payloads: payloads.into_iter(),
        })
    }

    fn local(&self) -> Local<'_> {
        Local {
            static_key: &self.static_key,
            ephemeral_for_tests: Some(&self.ephemeral),
        }
    }
}

fn noise(request: &Value) -> Result<Value, Problem> {
    let pattern = Pattern::parse(text(request, "p")?).ok_or("there is no such handshake")?;
    let ch = ChannelId(array(request, "ch")?);
    let prologue = prologue(
        pattern,
        &device(request, "sender")?,
        &device(request, "receiver")?,
        &ch,
    );
    let psk = match request.get("psk") {
        Some(_) => Some(Psk::from_bytes(array(request, "psk")?)),
        None => None,
    };
    let mut a = Side::read(&request["initiator"])?;
    let mut b = Side::read(&request["responder"])?;
    let mut rng = Rng::system();
    let remote = Identity::from_keys(&[1; 32], &b.static_key).public().xpk;
    let remote = (pattern == Pattern::Ik).then_some(&remote);
    let mut initiator = Handshake::initiator(
        pattern,
        &prologue,
        &a.local(),
        remote,
        psk.as_ref(),
        &mut rng,
    )
    .map_err(say)?;
    let mut responder =
        Handshake::responder(pattern, &prologue, &b.local(), psk.as_ref(), &mut rng)
            .map_err(say)?;

    let mut messages = Vec::new();
    for turn in 0..if pattern == Pattern::Ik { 2 } else { 3 } {
        let (writer, reader, side) = if turn % 2 == 0 {
            (&mut initiator, &mut responder, &mut a)
        } else {
            (&mut responder, &mut initiator, &mut b)
        };
        let message = writer
            .write(&side.payloads.next().unwrap_or_default())
            .map_err(say)?;
        reader.read(&message).map_err(say)?;
        messages.push(to_hex(&message));
    }
    let hash = initiator.hash();
    if hash != responder.hash() {
        return Err("the two sides do not agree".to_owned());
    }
    let (mut initiator, mut responder) = (
        initiator.into_transport().map_err(say)?,
        responder.into_transport().map_err(say)?,
    );
    let (_, there) = initiator.seal(b"hello").map_err(say)?;
    let (_, back) = responder.seal(b"hello").map_err(say)?;
    responder.open(0, &there).map_err(say)?;
    initiator.open(0, &back).map_err(say)?;
    Ok(json!({
        "messages": messages,
        "hash": to_hex(&hash),
        "transport": [to_hex(&there), to_hex(&back)],
    }))
}
