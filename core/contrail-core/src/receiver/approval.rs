//! The part of [`Receiver`] that lets senders in or not (PROTOCOL.md section 8.4).

use super::*;

impl Receiver {
    pub(super) fn replace_offer(&mut self, now: Millis) {
        self.offers.replace(now, self.is_online());
        for channel in &mut self.channels {
            if channel.standing == Standing::Silent && channel.serial.is_some() {
                channel.silent_until.get_or_insert(now + SILENCE_KEPT);
            }
        }
    }

    /// Tells those who came in on an old offer, and waited too long, that it is over.
    pub(super) fn expire_silent(&mut self, now: Millis) {
        while let Some(at) = self
            .channels
            .iter()
            .position(|channel| channel.silent_until.is_some_and(|until| until <= now))
        {
            let reason = DenyReason::Expired;
            self.say(
                at,
                None,
                None,
                &Body::PairState(PairState::Denied { reason }),
            );
            self.close_channel(at, ByeReason::Done);
        }
    }

    pub(super) fn hello(
        &mut self,
        now: Millis,
        key: &ChannelKey,
        message: &RawMessage,
        hello: Hello,
    ) {
        let Some(at) = self.find(key) else { return };
        let name = clean(&hello.name, MAX_NAME);
        self.channels[at].greeted = true;
        self.channels[at].silent_until = None;
        self.channels[at].name.clone_from(&name);
        self.channels[at].kind = hello.kind.clone();
        if let Some(device) = self
            .stored
            .paired
            .iter_mut()
            .find(|device| device.keys.id() == key.0)
            && (device.name != name || device.kind != hello.kind)
        {
            device.name = name;
            device.kind = hello.kind;
            self.dirty = true;
            self.event(ReceiverEvent::Devices);
        }
        let answer = Body::Hello(self.profile.hello());
        self.say(at, None, message.id, &answer);
        self.introduce(now, key);
    }

    /// Decides about a sender that has said who it is, or says again what was decided.
    pub(super) fn introduce(&mut self, now: Millis, key: &ChannelKey) {
        let Some(at) = self.find(key) else { return };
        if self.grant(&key.0).is_some() {
            self.channels[at].standing = Standing::Accepted;
        }
        if self.channels[at].standing == Standing::Silent {
            let serial = self.channels[at].serial.unwrap_or(0);
            if serial < self.valid_from {
                return self.deny(now, &key.0, DenyReason::Expired);
            }
            match self.settings.policy.approval {
                Approval::Allowlist => return self.deny(now, &key.0, DenyReason::Policy),
                Approval::Open => return self.accept(now, &key.0, false),
                Approval::Onscreen => {}
            }
            // In this order, so that this channel hears once, and with the method if it
            // is its turn already.
            self.wait(key.0.clone(), serial);
            self.ask_next(now);
            self.channels[at].standing = Standing::Waiting;
        }
        self.say_standing(now, at);
        if self.channels[at].standing == Standing::Accepted {
            self.say(at, None, None, &Body::Caps(self.profile.caps.clone()));
            let status = self.status(now);
            self.say_status(at, None, &status);
        }
    }

    /// Puts a device in the queue. One that is there already keeps its place.
    pub(super) fn wait(&mut self, device: DeviceId, serial: u64) {
        let prompted = self.prompt.as_mut().map(|prompt| &mut prompt.waiting);
        if let Some(waiting) = prompted
            .into_iter()
            .chain(&mut self.queue)
            .find(|waiting| waiting.device == device)
        {
            waiting.serial = waiting.serial.max(serial);
            return;
        }
        let id = self.next_prompt;
        self.next_prompt += 1;
        self.queue.push_back(Waiting { device, id, serial });
    }

    pub(super) fn waiting_devices(&self) -> Vec<DeviceId> {
        let prompted = self.prompt.iter().map(|prompt| &prompt.waiting);
        prompted
            .chain(&self.queue)
            .map(|waiting| waiting.device.clone())
            .collect()
    }

    /// Shows the next prompt, if none is up and the pause between two is over.
    pub(super) fn ask_next(&mut self, now: Millis) {
        if self.prompt.is_some() || now < self.quiet_until {
            return;
        }
        let Some(waiting) = self.queue.pop_front() else {
            return;
        };
        let method = match self.settings.policy.ask_by {
            AskBy::Screen => ApprovalMethod::Screen,
            AskBy::Auto if self.input_seen => ApprovalMethod::Screen,
            AskBy::Auto | AskBy::Number => ApprovalMethod::Number,
        };
        let device = waiting.device.clone();
        let number = format!("{:02}", self.rng.below(100));
        self.prompt = Some(ActivePrompt {
            waiting,
            method,
            number,
            until: now + PROMPT_TIMEOUT,
        });
        for at in 0..self.channels.len() {
            if self.channels[at].secure.peer == device
                && self.channels[at].standing == Standing::Waiting
            {
                self.say_pending(now, at);
            }
        }
        if let Some(prompt) = self.prompt() {
            self.event(ReceiverEvent::Prompt(prompt));
        }
    }

    pub(super) fn close_prompt(&mut self, now: Millis) {
        if let Some(prompt) = self.prompt.take() {
            self.quiet_until = now + BETWEEN_PROMPTS;
            self.event(ReceiverEvent::PromptClosed {
                id: prompt.waiting.id,
            });
        }
    }

    /// Tells a channel how its approval stands.
    pub(super) fn say_standing(&mut self, now: Millis, at: usize) {
        match self.channels[at].standing {
            Standing::Silent => {}
            Standing::Waiting => self.say_pending(now, at),
            Standing::Accepted => {
                let remember = self.grant(&self.channels[at].secure.peer).unwrap_or(false);
                self.say(
                    at,
                    None,
                    None,
                    &Body::PairState(PairState::Accepted { remember }),
                );
            }
        }
    }

    pub(super) fn say_pending(&mut self, now: Millis, at: usize) {
        let prompt = self
            .prompt
            .as_ref()
            .filter(|p| p.waiting.device == self.channels[at].secure.peer);
        let state = PairState::Pending {
            method: prompt.map(|prompt| prompt.method),
            timeout: prompt.map(|prompt| prompt.until.saturating_sub(now).div_ceil(1000)),
        };
        self.say(at, None, None, &Body::PairState(state));
    }

    /// Lets a device in: for good, or as a guest.
    pub(super) fn accept(&mut self, now: Millis, device: &DeviceId, remember: bool) {
        let channels: Vec<ChannelKey> = self
            .channels
            .iter()
            .filter(|channel| channel.secure.peer == *device && channel.greeted)
            .map(|channel| (channel.secure.peer.clone(), channel.secure.ch))
            .collect();
        let (name, kind) = self.introduction(device);
        if let Some(keys) = self
            .channels
            .iter()
            .find(|c| c.secure.peer == *device)
            .map(|c| c.secure.keys)
        {
            if remember {
                self.pair(now, keys, name, kind);
            } else {
                self.welcome(now, keys, name, kind);
            }
        }
        self.queue.retain(|waiting| waiting.device != *device);
        if self
            .prompt
            .as_ref()
            .is_some_and(|prompt| prompt.waiting.device == *device)
        {
            self.close_prompt(now);
        }
        for key in channels {
            self.introduce(now, &key);
        }
    }

    pub(super) fn pair(&mut self, now: Millis, keys: PeerKeys, name: String, kind: DeviceKind) {
        if self.stored.paired.len() >= store::MAX_PAIRED {
            let oldest = self
                .stored
                .paired
                .iter()
                .enumerate()
                .min_by_key(|(_, device)| device.last_seen_at);
            if let Some((at, _)) = oldest {
                let id = self.stored.paired[at].keys.id();
                self.forget(&id);
            }
        }
        let seen = self.wall_clock(now);
        self.stored.paired.push(Paired {
            keys,
            name,
            kind,
            paired_at: seen,
            last_seen_at: seen,
        });
        self.dirty = true;
        self.event(ReceiverEvent::Devices);
    }

    pub(super) fn welcome(&mut self, now: Millis, keys: PeerKeys, name: String, kind: DeviceKind) {
        if self.guests.len() >= MAX_GUESTS {
            let idle = self
                .guests
                .iter()
                .filter(|guest| guest.idle_since.is_some());
            if let Some(oldest) = idle
                .min_by_key(|guest| guest.idle_since)
                .map(|guest| guest.keys.id())
            {
                self.end_grant(&oldest);
            }
        }
        self.guests.push(Guest {
            keys,
            name,
            kind,
            idle_since: Some(now),
        });
    }

    /// The name and kind that a device last gave.
    pub(super) fn introduction(&self, device: &DeviceId) -> (String, DeviceKind) {
        let latest = self
            .channels
            .iter()
            .filter(|channel| channel.secure.peer == *device && channel.greeted)
            .max_by_key(|channel| channel.heard_at)
            .map(|channel| (channel.name.clone(), channel.kind.clone()));
        let guest = self.guests.iter().find(|guest| guest.keys.id() == *device);
        latest
            .or_else(|| guest.map(|guest| (guest.name.clone(), guest.kind.clone())))
            .unwrap_or_else(|| (String::new(), DeviceKind::Other(String::new())))
    }

    /// Refuses a device and closes its channels.
    pub(super) fn deny(&mut self, now: Millis, device: &DeviceId, reason: DenyReason) {
        self.queue.retain(|waiting| waiting.device != *device);
        if self
            .prompt
            .as_ref()
            .is_some_and(|prompt| prompt.waiting.device == *device)
        {
            self.close_prompt(now);
        }
        while let Some(at) = self
            .channels
            .iter()
            .position(|channel| channel.secure.peer == *device)
        {
            self.say(
                at,
                None,
                None,
                &Body::PairState(PairState::Denied {
                    reason: reason.clone(),
                }),
            );
            self.close_channel(at, ByeReason::Done);
        }
    }

    /// Refuses the device on the screen. The offer goes with it, and so does everyone
    /// else who came in on it (section 8.4).
    pub(super) fn turn_down(&mut self, now: Millis, reason: DenyReason) {
        let Some(device) = self
            .prompt
            .as_ref()
            .map(|prompt| prompt.waiting.device.clone())
        else {
            return;
        };
        self.deny(now, &device, reason);
        for other in self.waiting_devices() {
            self.deny(now, &other, DenyReason::Expired);
        }
        self.exchanges.clear();
        self.handshakes.clear();
        self.replace_offer(now);
        self.valid_from = self.offers.serial;
    }

    /// `pair.answer`: a number typed on the sender.
    pub(super) fn number(
        &mut self,
        now: Millis,
        key: &ChannelKey,
        message: &RawMessage,
        number: &str,
    ) {
        let prompt = self.prompt.as_ref().filter(|prompt| {
            prompt.waiting.device == key.0 && prompt.method == ApprovalMethod::Number
        });
        let Some(prompt) = prompt else {
            let accepted = self.grant(&key.0).is_some();
            let refusal = Refusal::new(ErrorCode::NotSupported, "there is no number to give");
            return self.reply(
                key,
                message,
                if accepted {
                    Body::Ok
                } else {
                    Body::Error(refusal)
                },
            );
        };
        if prompt.number == number {
            self.reply(key, message, Body::Ok);
            return self.accept(now, &key.0, self.settings.policy.remember);
        }
        // Kept when the offer is replaced. Otherwise one photo of the QR code would be
        // good for two tries on every offer after it.
        if self.wrong_numbers.len() >= COUNTED_OFFERS {
            self.wrong_numbers.pop_first();
        }
        let tries = self.wrong_numbers.entry(prompt.waiting.serial).or_default();
        *tries += 1;
        let last = *tries >= NUMBER_TRIES;
        self.reply(
            key,
            message,
            Body::Error(Refusal::new(
                ErrorCode::WrongNumber,
                "that is not the number",
            )),
        );
        if last {
            self.turn_down(now, DenyReason::WrongNumber);
        }
    }
}
