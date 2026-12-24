//! The part of [`Receiver`] that meets devices: codes, links and stored keys
//! (PROTOCOL.md sections 8 and 9).

use super::*;

impl Receiver {
    pub(super) fn in_use(&self, from: &DeviceId, ch: ChannelId) -> bool {
        self.handshakes
            .iter()
            .any(|pending| pending.ch == ch && pending.from == *from)
            || self
                .channels
                .iter()
                .any(|channel| channel.secure.ch == ch && channel.secure.peer == *from)
    }

    pub(super) fn rate_limited(&self, now: Millis) -> Hint {
        let wait = self.stored.budget.until_refill(now).div_ceil(1000);
        Hint {
            retry_after: Some(wait),
            ..Hint::new(HintReason::RateLimited)
        }
    }

    pub(super) fn pake_a(
        &mut self,
        now: Millis,
        socket: SocketId,
        from: DeviceId,
        ch: ChannelId,
        body: &[u8],
    ) {
        let exchanging = self
            .exchanges
            .iter()
            .any(|exchange| exchange.ch == ch && exchange.from == from);
        if exchanging || self.in_use(&from, ch) {
            return;
        }
        let Ok(PakeBody {
            share,
            code: Some(public_half),
        }) = PakeBody::decode(body)
        else {
            return;
        };
        if self.stored.budget.is_empty() {
            let hint = self.rate_limited(now);
            return self.hint(socket, &from, ch, hint);
        }
        let Some(code) = self
            .offers
            .code()
            .filter(|code| code.public_half() == public_half)
        else {
            return self.hint(socket, &from, ch, Hint::new(HintReason::BadCode));
        };
        let inputs = cpace::Inputs {
            password: code.secret_half().as_bytes().to_vec().into(),
            session: ch.0.to_vec(),
            channel: cpace::channel_input(&from, self.identity.id(), &public_half),
            associated: Default::default(),
        };
        // A share that CPace refuses is no guess, and gets no answer (section 8.3).
        let Ok((share, key)) = cpace::respond(&inputs, &share, &mut self.rng) else {
            return;
        };
        if self.exchanges.len() >= MAX_EXCHANGES {
            self.exchanges.remove(0);
        }
        self.exchanges.push(Exchange {
            from: from.clone(),
            ch,
            psk: Psk::from_code(&key),
            serial: self.offers.serial,
            code_serial: self.offers.code_serial,
            until: now + HANDSHAKE_TIMEOUT,
        });
        self.send_to(
            socket,
            &from,
            kind::PAKE_B,
            ch,
            PakeBody { share, code: None }.encode(),
        );
    }

    pub(super) fn hs_1(
        &mut self,
        now: Millis,
        socket: SocketId,
        from: DeviceId,
        ch: ChannelId,
        body: &[u8],
    ) {
        if self.in_use(&from, ch) {
            return;
        }
        let Ok(HandshakeBody {
            noise,
            pattern: Some(pattern),
        }) = HandshakeBody::decode(body)
        else {
            return;
        };
        match Pattern::parse(&pattern) {
            Some(Pattern::Qr) => {
                let psk = Psk::from_link(&self.offers.secret);
                let serial = self.offers.serial;
                if !self.first_contact(now, socket, &from, ch, Pattern::Qr, &psk, &noise, serial) {
                    self.hint(socket, &from, ch, Hint::new(HintReason::BadCode));
                }
            }
            Some(Pattern::Code) => self.guess(now, socket, &from, ch, &noise),
            Some(Pattern::Ik) => self.recognise(now, socket, &from, ch, &noise),
            None => self.hint(socket, &from, ch, Hint::new(HintReason::Unsupported)),
        }
    }

    /// An `hs.1` with `p` `code` tests one guess (section 8.3).
    pub(super) fn guess(
        &mut self,
        now: Millis,
        socket: SocketId,
        from: &DeviceId,
        ch: ChannelId,
        noise: &[u8],
    ) {
        let at = self
            .exchanges
            .iter()
            .position(|exchange| exchange.ch == ch && exchange.from == *from);
        let Some(at) = at else {
            return self.hint(socket, from, ch, Hint::new(HintReason::BadCode));
        };
        // Whatever comes of it, the exchange is used up.
        let exchange = self.exchanges.remove(at);
        if !self.stored.budget.take(now) {
            let hint = self.rate_limited(now);
            return self.hint(socket, from, ch, hint);
        }
        // Stored as a wrong guess first. A power cut now must not make it a free one.
        self.store(now);
        if self.first_contact(
            now,
            socket,
            from,
            ch,
            Pattern::Code,
            &exchange.psk,
            noise,
            exchange.serial,
        ) {
            self.stored.budget.was_right(now);
            self.store(now);
            return;
        }
        if self.offers.wrong_guess(exchange.code_serial) {
            self.exchanges
                .retain(|other| other.code_serial != exchange.code_serial);
            self.offers.replace_code(now, self.is_online());
        }
        self.hint(socket, from, ch, Hint::new(HintReason::BadCode));
    }

    /// Reads an `hs.1` and answers it. `false` when it does not decrypt.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn first_contact(
        &mut self,
        now: Millis,
        socket: SocketId,
        from: &DeviceId,
        ch: ChannelId,
        pattern: Pattern,
        psk: &Psk,
        noise: &[u8],
        serial: u64,
    ) -> bool {
        let Some((mut handshake, _)) = self.respond(from, ch, pattern, Some(psk), noise) else {
            return false;
        };
        let Ok(noise) = handshake.write(&self.identity.payload()) else {
            return false;
        };
        if self.handshakes.len() >= MAX_HANDSHAKES {
            self.handshakes.remove(0);
        }
        let until = now + HANDSHAKE_TIMEOUT;
        self.handshakes.push(PendingHandshake {
            from: from.clone(),
            ch,
            handshake,
            serial,
            until,
        });
        self.send_to(
            socket,
            from,
            kind::HS_2,
            ch,
            HandshakeBody {
                noise,
                pattern: None,
            }
            .encode(),
        );
        true
    }

    pub(super) fn respond(
        &mut self,
        from: &DeviceId,
        ch: ChannelId,
        pattern: Pattern,
        psk: Option<&Psk>,
        noise: &[u8],
    ) -> Option<(Handshake, Vec<u8>)> {
        let prologue = prologue(pattern, from, self.identity.id(), &ch);
        let local = Local {
            static_key: self.identity.static_key(),
            ephemeral_for_tests: None,
        };
        let mut handshake =
            Handshake::responder(pattern, &prologue, &local, psk, &mut self.rng).ok()?;
        let payload = handshake.read(noise).ok()?;
        Some((handshake, payload))
    }

    pub(super) fn hs_3(
        &mut self,
        now: Millis,
        socket: SocketId,
        from: DeviceId,
        ch: ChannelId,
        body: &[u8],
    ) {
        let pending = self
            .handshakes
            .iter()
            .position(|pending| pending.ch == ch && pending.from == from);
        let (Some(at), Ok(body)) = (pending, HandshakeBody::decode(body)) else {
            return;
        };
        // Right or wrong, this is the end of the handshake (section 9.2).
        let PendingHandshake {
            mut handshake,
            serial,
            ..
        } = self.handshakes.remove(at);
        let Ok(payload) = handshake.read(&body.noise) else {
            return;
        };
        let stored = self.known_keys(&from);
        let Some(keys) = handshake
            .remote_static()
            .and_then(|xpk| check_payload(&payload, xpk, &from, stored.as_ref()).ok())
        else {
            return;
        };
        let Ok(transport) = handshake.into_transport() else {
            return;
        };
        self.make_room(now, None);
        self.channels.push(Channel {
            secure: SecureChannel::new(ch, self.identity.id().clone(), keys, transport),
            socket,
            lost_at: None,
            heard_at: now,
            fresh: true,
            half_open_until: None,
            serial: Some(serial),
            silent_until: (serial != self.offers.serial).then_some(now + SILENCE_KEPT),
            standing: Standing::Silent,
            greeted: false,
            name: String::new(),
            kind: DeviceKind::Other(String::new()),
            probe_by: None,
        });
    }

    /// The keys that this device has to have, if it is paired or a guest.
    pub(super) fn known_keys(&self, id: &DeviceId) -> Option<PeerKeys> {
        let paired = self.stored.paired.iter().map(|device| device.keys);
        paired
            .chain(self.guests.iter().map(|guest| guest.keys))
            .find(|keys| keys.id() == *id)
    }

    /// Whether a device may cast, and if so whether it is paired.
    pub(super) fn grant(&self, id: &DeviceId) -> Option<bool> {
        if self
            .stored
            .paired
            .iter()
            .any(|device| device.keys.id() == *id)
        {
            Some(true)
        } else {
            self.guests
                .iter()
                .any(|guest| guest.keys.id() == *id)
                .then_some(false)
        }
    }

    /// An `hs.1` with `p` `ik`. It may be a replay, so nothing but a half-open channel
    /// comes of it (section 9.3).
    pub(super) fn recognise(
        &mut self,
        now: Millis,
        socket: SocketId,
        from: &DeviceId,
        ch: ChannelId,
        noise: &[u8],
    ) {
        let Some(keys) = self.known_keys(from) else {
            return self.hint(socket, from, ch, Hint::new(HintReason::Unpaired));
        };
        let Some((mut handshake, payload)) = self.respond(from, ch, Pattern::Ik, None, noise)
        else {
            return;
        };
        let xpk = handshake.remote_static().unwrap_or_default();
        if check_payload(&payload, xpk, from, Some(&keys)).is_err() {
            return;
        }
        let Ok(noise) = handshake.write(b"") else {
            return;
        };
        let Ok(transport) = handshake.into_transport() else {
            return;
        };
        let half_open = |channel: &Channel| channel.half_open_until.is_some();
        if self
            .channels
            .iter()
            .filter(|channel| half_open(channel))
            .count()
            >= MAX_HALF_OPEN
            && let Some(oldest) = self.channels.iter().position(half_open)
        {
            self.channels.remove(oldest);
        }
        self.channels.push(Channel {
            secure: SecureChannel::new(ch, self.identity.id().clone(), keys, transport),
            socket,
            lost_at: None,
            heard_at: now,
            fresh: true,
            half_open_until: Some(now + HALF_OPEN_KEPT),
            serial: None,
            silent_until: None,
            standing: Standing::Silent,
            greeted: false,
            name: String::new(),
            kind: DeviceKind::Other(String::new()),
            probe_by: None,
        });
        self.send_to(
            socket,
            from,
            kind::HS_2,
            ch,
            HandshakeBody {
                noise,
                pattern: None,
            }
            .encode(),
        );
    }

    pub(super) fn forget(&mut self, id: &DeviceId) {
        self.stored.paired.retain(|device| device.keys.id() != *id);
        self.guests.retain(|guest| guest.keys.id() != *id);
        self.dirty = true;
        self.event(ReceiverEvent::Devices);
        self.disconnect(id, ByeReason::Forgotten);
    }

    pub(super) fn end_grant(&mut self, id: &DeviceId) {
        if let Some(at) = self.guests.iter().position(|guest| guest.keys.id() == *id) {
            self.guests.remove(at);
            self.disconnect(id, ByeReason::Expired);
        }
    }

    /// Closes every channel of a device.
    pub(super) fn disconnect(&mut self, id: &DeviceId, reason: ByeReason) {
        while let Some(at) = self
            .channels
            .iter()
            .position(|channel| channel.secure.peer == *id)
        {
            self.close_channel(at, reason.clone());
        }
    }
}
