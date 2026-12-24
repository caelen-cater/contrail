//! The part of [`Receiver`] that keeps channels (PROTOCOL.md sections 9.4 to 9.6).

use super::*;

impl Receiver {
    pub(super) fn find(&self, (peer, ch): &ChannelKey) -> Option<usize> {
        self.channels
            .iter()
            .position(|channel| channel.secure.ch == *ch && channel.secure.peer == *peer)
    }

    pub(super) fn accepted_channels(&self) -> Vec<usize> {
        let accepted = |at: &usize| self.channels[*at].standing == Standing::Accepted;
        (0..self.channels.len()).filter(accepted).collect()
    }

    pub(super) fn close_channel(&mut self, at: usize, reason: ByeReason) {
        self.say(at, None, None, &Body::Bye { reason });
        self.channels.remove(at);
    }

    /// Removes a channel that is gone. A device that waited for approval and has no
    /// channel left waits no more.
    pub(super) fn drop_channel(&mut self, now: Millis, at: usize) {
        let peer = self.channels.remove(at).secure.peer;
        if self
            .channels
            .iter()
            .any(|channel| channel.secure.peer == peer)
        {
            return;
        }
        self.queue.retain(|waiting| waiting.device != peer);
        if self
            .prompt
            .as_ref()
            .is_some_and(|prompt| prompt.waiting.device == peer)
        {
            self.close_prompt(now);
        }
    }

    /// The channel that carries a mirror or a file cast, which is not closed to make
    /// room for another.
    pub(super) fn carries_media(&self, channel: &Channel) -> bool {
        self.stage.is_streaming()
            && self
                .rtc_channel
                .as_ref()
                .is_some_and(|(peer, ch)| channel.secure.peer == *peer && channel.secure.ch == *ch)
    }

    /// Closes channels until the limits of section 9.5 are kept. `newest` is the
    /// channel that has just opened. Without it, there has to be room for one more.
    pub(super) fn make_room(&mut self, now: Millis, newest: Option<&ChannelKey>) {
        let counts = |channel: &Channel| channel.half_open_until.is_none();
        if let Some(newest) = newest {
            let of_sender = |channel: &Channel| counts(channel) && channel.secure.peer == newest.0;
            while self
                .channels
                .iter()
                .filter(|channel| of_sender(channel))
                .count()
                > CHANNELS_PER_SENDER
            {
                let others = (0..self.channels.len()).filter(|at| {
                    let channel = &self.channels[*at];
                    of_sender(channel)
                        && channel.secure.ch != newest.1
                        && !self.carries_media(channel)
                });
                let Some(quietest) = others.min_by_key(|at| self.channels[*at].heard_at) else {
                    break;
                };
                self.evict(now, quietest);
            }
        }
        let limit = self.settings.max_channels - usize::from(newest.is_none());
        while self
            .channels
            .iter()
            .filter(|channel| counts(channel))
            .count()
            > limit
        {
            let others = (0..self.channels.len()).filter(|at| {
                let channel = &self.channels[*at];
                let is_newest = newest.is_some_and(|(peer, ch)| {
                    channel.secure.peer == *peer && channel.secure.ch == *ch
                });
                counts(channel) && !is_newest && !self.carries_media(channel)
            });
            let quietest = others.min_by_key(|at| {
                let channel = &self.channels[*at];
                (channel.standing == Standing::Accepted, channel.heard_at)
            });
            let Some(quietest) = quietest else { break };
            self.evict(now, quietest);
        }
    }

    pub(super) fn evict(&mut self, now: Millis, at: usize) {
        self.say(
            at,
            None,
            None,
            &Body::Bye {
                reason: ByeReason::Done,
            },
        );
        self.drop_channel(now, at);
    }

    /// Encrypts and sends a message, unless the sender's socket is gone.
    pub(super) fn say(&mut self, at: usize, id: Option<u64>, re: Option<u64>, body: &Body) {
        let channel = &mut self.channels[at];
        if channel.lost_at.is_some() {
            return;
        }
        let socket = channel.socket;
        if let Ok(envelope) = channel.secure.seal(id, re, body) {
            self.dispatch(socket, &envelope);
        }
    }

    /// Sends a `status`, with the poster only to the owner of the session.
    pub(super) fn say_status(&mut self, at: usize, re: Option<u64>, status: &Status) {
        let owner = status.session.as_ref().map(|session| &session.owner);
        let mut status = status.clone();
        if owner != Some(&self.channels[at].secure.peer)
            && let Some(media) = &mut status.media
        {
            media.poster = None;
        }
        self.say(at, None, re, &Body::Status(status));
    }

    pub(super) fn channel_hint(&mut self, now: Millis, key: &ChannelKey) {
        self.exchanges
            .retain(|exchange| (&exchange.from, &exchange.ch) != (&key.0, &key.1));
        self.handshakes
            .retain(|pending| (&pending.from, &pending.ch) != (&key.0, &key.1));
        // Anyone could have written this. The channel itself knows better.
        if let Some(at) = self.find(key)
            && !self.channels[at].fresh
            && self.channels[at].probe_by.is_none()
        {
            self.channels[at].probe_by = Some(now + PROBE_TIMEOUT);
            let id = self.channels[at].secure.new_request_id();
            self.say(at, Some(id), None, &Body::Ping);
        }
    }

    pub(super) fn msg(
        &mut self,
        now: Millis,
        socket: SocketId,
        from: DeviceId,
        ch: ChannelId,
        envelope: &Envelope,
    ) {
        let key = (from, ch);
        let Some(at) = self.find(&key) else {
            return self.hint_seldom(now, socket, &key.0, ch, HintReason::UnknownChannel);
        };
        let channel = &mut self.channels[at];
        let Ok(received) = channel.secure.open(envelope) else {
            return;
        };
        channel.socket = socket;
        channel.lost_at = None;
        channel.heard_at = now;
        channel.probe_by = None;
        channel.half_open_until = None;
        if std::mem::take(&mut channel.fresh) {
            self.seen(now, &key.0);
            self.make_room(now, Some(&key));
        }
        let Ok(message) = received.message else {
            return;
        };
        match message.typed() {
            Ok(body) => self.read(now, &key, &message, body),
            Err(field) => {
                let refusal = Refusal::new(ErrorCode::BadRequest, &field.to_string());
                self.reply(&key, &message, Body::Error(refusal));
            }
        }
    }

    /// A paired device has proven that it is there.
    pub(super) fn seen(&mut self, now: Millis, id: &DeviceId) {
        let wall_clock = self.wall_clock(now);
        if let Some(device) = self
            .stored
            .paired
            .iter_mut()
            .find(|device| device.keys.id() == *id)
        {
            device.last_seen_at = wall_clock;
            self.dirty = true;
            self.event(ReceiverEvent::Devices);
        }
    }
}
