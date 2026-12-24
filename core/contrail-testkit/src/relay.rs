//! A relay in memory: the rules of PROTOCOL.md section 5, without sockets.

use std::collections::{BTreeMap, VecDeque};

use contrail_core::{
    Millis,
    api::{HttpRequest, HttpResponse},
    cbor::{Map, Value, labelled},
    envelope::{Envelope, RELAY, VERSION, kind},
    identity,
    ids::DeviceId,
    pairing::ALPHABET,
    relay::{Frame, Role, close},
    rng::Rng,
};

const ABSENCE: Millis = 2_000;
const CODE_TTL: u64 = 600;
const TOKEN_TTL: Millis = 60 * 60 * 1000;

/// What the relay does. The numbers are its own names for connections.
#[derive(Debug)]
pub enum RelayAction {
    /// Write a frame.
    Send(u32, Frame),
    /// Close a connection.
    Close(u32, u16),
}

struct Socket {
    room: DeviceId,
    nonce: [u8; 32],
    device: Option<(DeviceId, Role)>,
}

struct Code {
    owner: DeviceId,
    until: Millis,
}

/// The relay.
pub struct MemoryRelay {
    host: String,
    rng: Rng,
    sockets: BTreeMap<u32, Socket>,
    /// Receivers that have left a moment ago, and when senders are told.
    leaving: BTreeMap<DeviceId, Millis>,
    codes: BTreeMap<String, Code>,
    tokens: BTreeMap<String, (DeviceId, Role, Millis)>,
    /// How far the relay's Unix clock is ahead of the test's clock.
    pub clock_offset: u64,
    /// How long tokens last.
    pub token_ttl: Millis,
    /// What a `pake.a` is answered with instead of being forwarded.
    pub refuse_pake: bool,
    /// The `iceServers` it gives, as JSON.
    pub ice_servers: String,
    actions: VecDeque<RelayAction>,
}

impl MemoryRelay {
    /// A relay with this host value.
    pub fn new(host: &str, rng: Rng) -> Self {
        Self {
            host: host.to_owned(),
            rng,
            sockets: BTreeMap::new(),
            leaving: BTreeMap::new(),
            codes: BTreeMap::new(),
            tokens: BTreeMap::new(),
            clock_offset: 1_700_000_000_000,
            token_ttl: TOKEN_TTL,
            refuse_pake: false,
            ice_servers: "[]".to_owned(),
            actions: VecDeque::new(),
        }
    }

    /// The next thing the relay does.
    pub fn poll(&mut self) -> Option<RelayAction> {
        self.actions.pop_front()
    }

    /// When [`MemoryRelay::tick`] is due.
    pub fn deadline(&self) -> Option<Millis> {
        self.leaving.values().min().copied()
    }

    /// Tells senders about receivers that stayed away.
    pub fn tick(&mut self, now: Millis) {
        let gone: Vec<_> = self
            .leaving
            .iter()
            .filter(|(_, at)| **at <= now)
            .map(|(id, _)| id.clone())
            .collect();
        for id in gone {
            self.leaving.remove(&id);
            self.tell_senders(&id, false);
        }
    }

    /// The devices that have signed in to a room, and as what.
    pub fn present(&self, room: &DeviceId) -> Vec<(DeviceId, Role)> {
        let in_room = self.sockets.values().filter(|socket| socket.room == *room);
        in_room.filter_map(|socket| socket.device.clone()).collect()
    }

    fn find(&self, room: &DeviceId, id: &DeviceId) -> Vec<u32> {
        let matches = |socket: &Socket| {
            socket.room == *room && socket.device.as_ref().is_some_and(|(d, _)| d == id)
        };
        self.sockets
            .iter()
            .filter(|(_, socket)| matches(socket))
            .map(|(name, _)| *name)
            .collect()
    }

    fn send(&mut self, socket: u32, to: &DeviceId, kind: &str, body: Map) {
        let envelope = Envelope {
            v: VERSION,
            from: RELAY.to_owned(),
            to: to.to_string(),
            kind: kind.to_owned(),
            seq: 0,
            ch: None,
            body: body.encode(),
        };
        if let Ok(bytes) = envelope.encode() {
            self.actions
                .push_back(RelayAction::Send(socket, Frame::Binary(bytes)));
        }
    }

    fn close(&mut self, now: Millis, socket: u32, code: u16) {
        self.actions.push_back(RelayAction::Close(socket, code));
        self.closed(now, socket);
    }

    fn tell_senders(&mut self, room: &DeviceId, online: bool) {
        for (name, id) in self.senders(room) {
            self.send(
                name,
                &id,
                "relay.peer",
                Map::new().with("id", room.as_str()).with("online", online),
            );
        }
    }

    fn senders(&self, room: &DeviceId) -> Vec<(u32, DeviceId)> {
        let sender = |(name, socket): (&u32, &Socket)| match &socket.device {
            Some((id, Role::Sender)) if socket.room == *room => Some((*name, id.clone())),
            _ => None,
        };
        self.sockets.iter().filter_map(sender).collect()
    }

    /// A device has connected to `/v1/ws?room=...`.
    pub fn opened(&mut self, now: Millis, socket: u32, room: DeviceId) {
        let nonce = self.rng.bytes();
        let body = Map::new()
            .with("nonce", &nonce)
            .with("host", self.host.as_str())
            .with("time", now + self.clock_offset)
            .with("proto", [VERSION].as_slice());
        self.sockets.insert(
            socket,
            Socket {
                room: room.clone(),
                nonce,
                device: None,
            },
        );
        self.send(socket, &room, "relay.challenge", body);
    }

    /// A connection is gone.
    pub fn closed(&mut self, now: Millis, socket: u32) {
        let Some(Socket {
            room,
            device: Some((id, role)),
            ..
        }) = self.sockets.remove(&socket)
        else {
            return;
        };
        if !self.find(&room, &id).is_empty() {
            return;
        }
        match role {
            Role::Receiver => {
                self.leaving.insert(room, now + ABSENCE);
            }
            Role::Sender => {
                for receiver in self.find(&room, &room) {
                    let news = Map::new().with("id", id.as_str()).with("online", false);
                    self.send(receiver, &room, "relay.peer", news);
                }
            }
        }
    }

    /// A connection has delivered a frame.
    pub fn frame(&mut self, now: Millis, socket: u32, frame: Frame) {
        let Some(entry) = self.sockets.get(&socket) else {
            return;
        };
        let bytes = match frame {
            Frame::Text(text) if text == "ping" => {
                return self
                    .actions
                    .push_back(RelayAction::Send(socket, Frame::Text("pong".into())));
            }
            Frame::Text(_) => return self.close(now, socket, close::BAD_REQUEST),
            Frame::Binary(bytes) => bytes,
        };
        let room = entry.room.clone();
        let device = entry.device.clone();
        let Ok(envelope) = Envelope::decode(&bytes) else {
            return self.close(now, socket, close::BAD_REQUEST);
        };
        match device {
            None => self.sign_in(now, socket, &envelope),
            Some((id, role)) => self.route(now, socket, &room, &id, role, envelope, bytes),
        }
    }

    fn sign_in(&mut self, now: Millis, name: u32, envelope: &Envelope) {
        let Some(socket) = self.sockets.get(&name) else {
            return;
        };
        let room = socket.room.clone();
        let read = || {
            let body = Map::decode(&envelope.body).ok()?;
            let role = [Role::Receiver, Role::Sender]
                .into_iter()
                .find(|role| body.text("role") == Ok(role.as_str()))?;
            let host = body.text("host").ok()?.to_owned();
            Some((
                body.array::<32>("key").ok()?,
                role,
                host,
                body.array::<64>("sig").ok()?,
            ))
        };
        let Some((key, role, host, sig)) = read().filter(|_| envelope.kind == "relay.auth") else {
            return self.close(now, name, close::BAD_REQUEST);
        };
        let id = DeviceId::of(&key);
        let signed = labelled(
            "contrail relay auth v1",
            &[
                Value::from(host.as_str()),
                room.as_str().into(),
                role.as_str().into(),
                (&socket.nonce).into(),
            ],
        );
        let fits = (role == Role::Receiver) == (id == room);
        if host != self.host
            || envelope.from != id.as_str()
            || !fits
            || !identity::verify(&key, &signed, &sig)
        {
            return self.close(now, name, close::SIGN_IN_FAILED);
        }

        let first = self.find(&room, &id).is_empty();
        let returned = self.leaving.contains_key(&room);
        if role == Role::Receiver {
            for old in self.find(&room, &id) {
                self.sockets.remove(&old);
                self.actions
                    .push_back(RelayAction::Close(old, close::REPLACED));
            }
        }
        if let Some(socket) = self.sockets.get_mut(&name) {
            socket.device = Some((id.clone(), role));
        }
        let (token, expires) = self.new_token(now, &id, role);
        let ready = Map::new()
            .with("id", id.as_str())
            .with(
                "online",
                role == Role::Receiver || returned || !self.find(&room, &room).is_empty(),
            )
            .with("token", token.as_str())
            .with("expires", expires)
            .with("ping", 30);
        match role {
            Role::Receiver => {
                let mut peers: Vec<String> = self
                    .senders(&room)
                    .into_iter()
                    .map(|(_, id)| id.to_string())
                    .collect();
                peers.dedup();
                self.send(
                    name,
                    &id,
                    "relay.ready",
                    ready.with("peers", peers.as_slice()),
                );
                if self.leaving.remove(&room).is_none() && first {
                    self.tell_senders(&room, true);
                }
            }
            Role::Sender => {
                self.send(name, &id, "relay.ready", ready);
                if first {
                    for receiver in self.find(&room, &room) {
                        let news = Map::new().with("id", id.as_str()).with("online", true);
                        self.send(receiver, &room, "relay.peer", news);
                    }
                }
            }
        }
    }

    fn new_token(&mut self, now: Millis, id: &DeviceId, role: Role) -> (String, u64) {
        let token = format!("token-{}", self.rng.below(u32::MAX));
        let until = now + self.token_ttl;
        self.tokens.insert(token.clone(), (id.clone(), role, until));
        (token, until + self.clock_offset)
    }

    #[allow(clippy::too_many_arguments)]
    fn route(
        &mut self,
        now: Millis,
        socket: u32,
        room: &DeviceId,
        id: &DeviceId,
        role: Role,
        envelope: Envelope,
        bytes: Vec<u8>,
    ) {
        if envelope.from != id.as_str() {
            return self.refuse(socket, id, "not_allowed", &envelope);
        }
        if envelope.to == RELAY {
            if envelope.kind == "relay.token" {
                let (token, expires) = self.new_token(now, id, role);
                let body = Map::new()
                    .with("token", token.as_str())
                    .with("expires", expires);
                self.send(socket, id, "relay.token", body);
            }
            return;
        }
        let to_room = envelope.to == room.as_str();
        if envelope.kind.starts_with("relay.") || to_room != (role == Role::Sender) {
            return self.refuse(socket, id, "not_allowed", &envelope);
        }
        if envelope.kind == kind::PAKE_A && self.refuse_pake {
            return self.refuse(socket, id, "rate_limited", &envelope);
        }
        let Ok(to) = DeviceId::parse(&envelope.to) else {
            return self.refuse(socket, id, "peer_offline", &envelope);
        };
        let addressees = self.find(room, &to);
        if addressees.is_empty() {
            return self.refuse(socket, id, "peer_offline", &envelope);
        }
        for addressee in addressees {
            self.actions
                .push_back(RelayAction::Send(addressee, Frame::Binary(bytes.clone())));
        }
    }

    fn refuse(&mut self, socket: u32, id: &DeviceId, code: &str, about: &Envelope) {
        let re = Map::new()
            .with("to", &about.to)
            .with("seq", about.seq)
            .with_some("ch", about.ch.as_ref().map(|ch| &ch.0));
        let body = Map::new()
            .with("code", code)
            .with("message", code)
            .with("re", re);
        self.send(socket, id, "relay.error", body);
    }

    /// Makes every token useless, as if the relay had a new key.
    pub fn revoke_tokens(&mut self) {
        self.tokens.clear();
    }

    /// Answers an HTTP request.
    pub fn http(&mut self, now: Millis, request: &HttpRequest) -> HttpResponse {
        let answer = |status, body: String| HttpResponse {
            status,
            retry_after: None,
            body: body.into_bytes(),
        };
        self.codes.retain(|_, code| code.until > now);
        let path = request.url.splitn(4, '/').nth(3).unwrap_or_default();
        if let Some(code) = path.strip_prefix("v1/pair/code/") {
            return match self.codes.get(code) {
                Some(code) => answer(200, format!(r#"{{"deviceId":"{}"}}"#, code.owner)),
                None => answer(404, String::new()),
            };
        }
        let holder = request
            .bearer
            .as_ref()
            .and_then(|token| self.tokens.get(token));
        let Some((id, role, _)) = holder.filter(|(_, _, until)| *until > now).cloned() else {
            return answer(401, String::new());
        };
        match path {
            "v1/pair/code" if role == Role::Receiver => {
                let renew = request
                    .body
                    .as_deref()
                    .unwrap_or_default()
                    .split('"')
                    .nth(3);
                let own = self
                    .codes
                    .iter()
                    .find(|(_, code)| code.owner == id)
                    .map(|(code, _)| code.clone());
                let code = match (renew, own) {
                    (Some(_), Some(own)) => own,
                    (_, own) => {
                        if let Some(own) = own {
                            self.codes.remove(&own);
                        }
                        self.free_code()
                    }
                };
                self.codes.insert(
                    code.clone(),
                    Code {
                        owner: id,
                        until: now + CODE_TTL * 1000,
                    },
                );
                answer(200, format!(r#"{{"code":"{code}","ttl":{CODE_TTL}}}"#))
            }
            "v1/turn" => answer(
                200,
                format!(r#"{{"iceServers":{},"ttl":3600}}"#, self.ice_servers),
            ),
            _ => answer(404, String::new()),
        }
    }

    fn free_code(&mut self) -> String {
        loop {
            let code: String = (0..2)
                .map(|_| char::from(self.rng.pick(ALPHABET)))
                .collect();
            if !self.codes.contains_key(&code) {
                return code;
            }
        }
    }
}
