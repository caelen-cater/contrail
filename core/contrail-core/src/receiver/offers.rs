//! What a receiver shows to be paired with (PROTOCOL.md section 8.1).

use crate::{
    Millis,
    api::CodeGrant,
    pairing::{GUESSES_PER_CODE, PairingSecret, TypedCode, local_public_half},
    relay::{CodeRefused, RelayClient},
    rng::Rng,
};

const FIRST_BACKOFF: Millis = 1_000;
const LAST_BACKOFF: Millis = 60_000;
/// How long an app waits for the public half of a new code before it hears that there
/// is none.
const SETTLE: Millis = 2_000;
/// How long to leave a relay alone that has no typed codes.
const NO_CODES_HERE: Millis = 60 * 60 * 1000;

/// The pairing secret and the typed code of the moment, and the dealings with the
/// relay that keep the code alive.
pub(super) struct Offers {
    rng: Rng,
    /// Typed codes can be switched off.
    enabled: bool,
    pub secret: PairingSecret,
    /// Goes up with every whole new offer.
    pub serial: u64,
    pub made_at: Millis,
    code: Option<Code>,
    /// Goes up with every new typed code.
    pub code_serial: u64,
    replaced_at: Option<Millis>,
    /// The public half the relay gave this device last.
    pub registered: Option<String>,
    /// Whether the next request asks for a new public half.
    want_new: bool,
    /// Set while a request has no answer. `true` when it asked for a new one.
    in_flight: Option<bool>,
    /// When to make the next request, once signed in.
    at: Option<Millis>,
    backoff: Millis,
}

struct Code {
    typed: TypedCode,
    from_relay: bool,
    wrong: u8,
}

impl Offers {
    pub fn new(now: Millis, enabled: bool, registered: Option<String>, mut rng: Rng) -> Self {
        Self {
            secret: PairingSecret::random(&mut rng),
            rng,
            enabled,
            serial: 1,
            made_at: now,
            code: None,
            code_serial: 1,
            replaced_at: None,
            registered,
            want_new: false,
            in_flight: None,
            at: None,
            backoff: FIRST_BACKOFF,
        }
    }

    pub fn code(&self) -> Option<&TypedCode> {
        self.code.as_ref().map(|code| &code.typed)
    }

    /// Replaces everything.
    pub fn replace(&mut self, now: Millis, online: bool) {
        self.secret = PairingSecret::random(&mut self.rng);
        self.serial += 1;
        self.made_at = now;
        self.replace_code(now, online);
    }

    /// Replaces the typed code and keeps the secret for the QR code. With a relay, the
    /// new code is there when the relay has given its public half. That half changes
    /// too, so that a person with the old code is told at once, at no cost to the
    /// guess budget.
    pub fn replace_code(&mut self, now: Millis, online: bool) {
        self.code = None;
        self.code_serial += 1;
        self.replaced_at = Some(now);
        self.want_new = true;
        self.at = Some(now);
        if !online {
            self.make_local_code();
        }
    }

    /// Until when the relay may still be about to give the new code its public half.
    /// Showing a new link first and its code a moment later would only look nervous.
    pub fn settles_at(&self) -> Option<Millis> {
        let replaced_at = self
            .replaced_at
            .filter(|_| self.enabled && self.code.is_none())?;
        Some(replaced_at + SETTLE)
    }

    pub fn set_enabled(&mut self, now: Millis, enabled: bool, online: bool) {
        if self.enabled != enabled {
            self.enabled = enabled;
            self.replace_code(now, online);
        }
    }

    /// Makes a code without a relay, if there is none. Senders find its public half
    /// through local discovery.
    pub fn make_local_code(&mut self) {
        if self.enabled && self.code.is_none() {
            let typed = TypedCode::generate(local_public_half(&mut self.rng), &mut self.rng);
            self.code = Some(Code {
                typed,
                from_relay: false,
                wrong: 0,
            });
        }
    }

    /// Counts a wrong guess at the code with this serial. `true` when that was the
    /// last one it takes.
    pub fn wrong_guess(&mut self, code_serial: u64) -> bool {
        match &mut self.code {
            Some(code) if code_serial == self.code_serial => {
                code.wrong += 1;
                code.wrong >= GUESSES_PER_CODE
            }
            _ => false,
        }
    }

    /// Another relay: nothing the old one gave is worth anything.
    pub fn forget_relay(&mut self) {
        self.registered = None;
        self.in_flight = None;
        self.at = None;
    }

    pub fn signed_in(&mut self, now: Millis) {
        self.at = Some(now);
    }

    /// Asks the relay for a public half, or to keep the one there is, when it is time.
    pub fn register(&mut self, now: Millis, relay: &mut RelayClient) {
        let due = self.at.is_some_and(|at| at <= now);
        if self.enabled && due && self.in_flight.is_none() && relay.online().is_some() {
            let new = std::mem::take(&mut self.want_new);
            self.in_flight = Some(new);
            self.at = None;
            relay.register_code(now, self.registered.clone().filter(|_| !new));
        }
    }

    pub fn deadline(&self, online: bool) -> Option<Millis> {
        self.at
            .filter(|_| self.enabled && online && self.in_flight.is_none())
    }

    /// The relay has answered. `true` when there is something new to store.
    pub fn answered(&mut self, now: Millis, answer: Result<CodeGrant, CodeRefused>) -> bool {
        let Some(asked_for_new) = self.in_flight.take() else {
            return false;
        };
        let grant = match answer {
            Ok(grant) => grant,
            Err(refused) => {
                self.refused(now, asked_for_new, refused);
                return false;
            }
        };
        self.backoff = FIRST_BACKOFF;
        self.at = Some(now + (grant.ttl.saturating_mul(1000) / 2).clamp(500, NO_CODES_HERE));
        let news = self.registered.as_ref() != Some(&grant.code);
        self.registered = Some(grant.code.clone());
        if self.want_new {
            // The offer was replaced while this request was on its way.
            self.at = Some(now);
            return news;
        }
        let shown = self
            .code
            .as_ref()
            .is_some_and(|code| code.from_relay && code.typed.public_half() == grant.code);
        if !shown {
            let typed = TypedCode::generate(grant.code, &mut self.rng);
            if self.code.is_some() {
                self.code_serial += 1;
            }
            self.code = Some(Code {
                typed,
                from_relay: true,
                wrong: 0,
            });
        }
        news
    }

    fn refused(&mut self, now: Millis, asked_for_new: bool, refused: CodeRefused) {
        self.want_new |= asked_for_new;
        let wait = match refused.status {
            Some(429) => refused.retry_after.unwrap_or(60).clamp(1, 3600) * 1000,
            Some(403 | 404) => NO_CODES_HERE,
            _ => {
                let wait = self.backoff;
                self.backoff = (wait * 2).min(LAST_BACKOFF);
                wait
            }
        };
        self.at = Some(now + wait);
        self.make_local_code();
    }
}
