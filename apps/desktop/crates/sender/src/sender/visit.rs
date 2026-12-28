//! A visit to one display: getting there, being let in, and hearing what it says.

use std::collections::HashMap;
use std::time::Duration;

use contrail_core::identity::Identity;
use contrail_core::ids::{DeviceId, SessionId};
use contrail_core::message::{
    ApprovalMethod, Body, ByeReason, Caps, DenyReason, ErrorCode, PairState, PlaybackState,
    Profile, Status,
};
use contrail_core::pairing::Pairing;
use contrail_core::sender::{CommandError, Failure as Ending, Phase, SenderEvent, Target};
use tokio::time::Instant;

use super::cast::Cast;
use super::{Desk, unix_time};
use crate::failure::{Failure, Reason};
use crate::link::{Link, Said};
use crate::view::{Note, Scene};

/// How long to look for a display before saying what is in the way.
const LOOK_FOR: Duration = Duration::from_secs(20);
/// The same once the relay has said that it is not there. It may be restarting.
const LOOK_FOR_ABSENT: Duration = Duration::from_secs(8);
/// How long to try to get a connection back that has worked. A computer that has slept or
/// a display that restarts is there again much sooner.
const LOST_FOR: Duration = Duration::from_secs(60);

/// A way to a display that does not need it to know us.
#[derive(Clone)]
pub(super) struct Way {
    pub target: Target,
    /// A link can be used again. A typed code cannot.
    pub scanned: bool,
}

/// What a request was for.
pub(super) enum Asked {
    Open(SessionId),
    Load(SessionId),
    /// The number of the media connection.
    Offer(u64),
    Number,
    Control,
    Nothing,
}

enum Approval {
    Waiting,
    Asking {
        number: bool,
        /// Unix milliseconds.
        until: u64,
    },
    Accepted,
}

pub(super) struct Visit {
    pub id: DeviceId,
    pub name: Option<String>,
    pub code: Option<String>,
    pub link: Option<Link>,
    /// Kept in case the display does not know us any more, and to try again.
    way: Option<Way>,
    /// Whether the link that is running came from a QR code.
    scanned: bool,
    pub found: bool,
    approval: Option<Approval>,
    pub checking_number: bool,
    pub number_wrong: bool,
    pub caps: Option<Caps>,
    /// With when it came, in Unix milliseconds.
    pub status: Option<(Status, u64)>,
    pub connected: bool,
    online: Option<bool>,
    give_up: Option<Instant>,
    pub asked: HashMap<u64, Asked>,
    pub cast: Option<Cast>,
}

impl Visit {
    pub fn is_accepted(&self) -> bool {
        matches!(self.approval, Some(Approval::Accepted))
    }

    pub fn is_waiting_for_its_turn(&self) -> bool {
        matches!(self.approval, Some(Approval::Waiting))
    }

    pub fn asking(&self) -> Option<Scene> {
        match self.approval {
            Some(Approval::Asking { number: true, .. }) => Some(Scene::Number),
            Some(Approval::Asking { number: false, .. }) => Some(Scene::Approve),
            _ => None,
        }
    }

    pub fn asked_until(&self) -> Option<u64> {
        match self.approval {
            Some(Approval::Asking { until, .. }) => Some(until),
            _ => None,
        }
    }

    pub fn is_playing(&self) -> bool {
        self.status.as_ref().is_some_and(|(status, _)| {
            status.session.is_some()
                && !matches!(status.state, PlaybackState::Idle | PlaybackState::Error)
        })
    }

    /// The running cast of somebody else.
    pub fn someone_elses(&self) -> Option<SessionId> {
        let (status, _) = self.status.as_ref()?;
        let session = status.session.as_ref()?;
        let over = matches!(
            status.state,
            PlaybackState::Idle | PlaybackState::Ended | PlaybackState::Error
        );
        let ours = self
            .cast
            .as_ref()
            .is_some_and(|cast| cast.sid == session.sid);
        (!over && !ours).then(|| session.sid.clone())
    }

    pub fn deadline(&self) -> Option<Instant> {
        let mend = self.cast.as_ref().and_then(Cast::deadline);
        [self.give_up, mend].into_iter().flatten().min()
    }

    /// How to come back after a goodbye. Not at all with a typed code.
    pub fn again(&self) -> Option<(DeviceId, Option<Way>)> {
        let way = self.way.clone().filter(|way| way.scanned);
        way.map(|way| (self.id.clone(), Some(way)))
    }

    pub fn request(&mut self, body: Body, asked: Asked) {
        if let Some(link) = &mut self.link {
            let id = link.send(body);
            self.asked.insert(id, asked);
        }
    }
}

impl Desk {
    pub(super) fn go_to(&mut self, id: DeviceId, way: Option<Way>, code: Option<String>) {
        self.leave();
        self.failure = None;
        self.code_failure = None;
        self.several.clear();
        self.visits += 1;
        let mut visit = Visit {
            id,
            name: None,
            code,
            link: None,
            way,
            scanned: false,
            found: false,
            approval: None,
            checking_number: false,
            number_wrong: false,
            caps: None,
            status: None,
            connected: true,
            online: None,
            give_up: None,
            asked: HashMap::new(),
            cast: None,
        };
        let connected = self.connect(&mut visit, true);
        self.visit = Some(visit);
        if let Err(failure) = connected {
            self.fail(failure);
        }
    }

    /// Opens the link, over what the display knows about us if it does.
    fn connect(&mut self, visit: &mut Visit, by_pairing: bool) -> Result<(), Failure> {
        let known = self.vault.get(&visit.id).filter(|_| by_pairing);
        let (target, hold) = match (known, &visit.way) {
            (Some(known), _) => {
                visit.name = Some(known.pairing.name.clone());
                let target = Target::Paired {
                    pairing: known.pairing.clone(),
                    direct: self.nearby.addresses(&visit.id),
                };
                (target, false)
            }
            (None, Some(way)) => (way.target.clone(), true),
            (None, None) => return Err(Failure::new(Reason::Forgotten)),
        };
        visit.scanned = hold && visit.way.as_ref().is_some_and(|way| way.scanned);
        // A code is good for one try, whatever comes of it.
        if hold && !visit.scanned {
            visit.way = None;
        }
        visit.give_up = (!hold).then(|| Instant::now() + LOOK_FOR);
        visit.approval = None;
        visit.asked.clear();
        let link = Link::new(self.identity.clone(), self.profile(), target, hold)
            .map_err(|error| Failure::new(Reason::Unexpected).because(error))?;
        visit.link = Some(link);
        if !hold {
            self.vault.used(&visit.id);
        }
        Ok(())
    }

    /// Ends the visit, and takes what we show off the display.
    pub(super) fn leave(&mut self) {
        self.failure = None;
        self.note = None;
        self.checking = false;
        self.pending_code = None;
        self.codes += 1;
        self.several.clear();
        if self
            .visit
            .as_ref()
            .is_some_and(|visit| visit.cast.as_ref().is_some_and(Cast::needs_us))
        {
            self.end_cast();
        }
        if let Some(mut visit) = self.visit.take()
            && let Some(link) = visit.link.take()
        {
            link.close();
        }
    }

    /// After trouble: a display that knows us is there again at once, so that people see
    /// what is on it.
    pub(super) fn reopen(&mut self) {
        let Some(mut visit) = self.visit.take() else {
            return;
        };
        if visit.link.is_some() {
            self.visit = Some(visit);
            return;
        }
        let known = self.vault.get(&visit.id).is_some();
        let result = if known || visit.way.is_some() {
            self.connect(&mut visit, known)
        } else {
            Err(Failure::new(Reason::LinkChanged))
        };
        self.visit = Some(visit);
        if let Err(failure) = result {
            self.fail(failure);
        }
    }

    pub(super) fn retry(&mut self) {
        self.failure = None;
        self.note = None;
        let Some(visit) = &self.visit else { return };
        if visit.link.is_none() && visit.way.is_none() && self.vault.get(&visit.id).is_none() {
            // A typed code cannot be used twice.
            self.leave();
            return;
        }
        self.reopen();
    }

    /// Time has run out for something.
    pub(super) fn late(&mut self) {
        let now = Instant::now();
        let Some(visit) = &mut self.visit else { return };
        if visit.give_up.is_some_and(|at| now >= at) {
            visit.give_up = None;
            if let Some(link) = visit.link.take() {
                link.close();
            }
            let reason = match visit.online {
                None => Reason::NoConnection,
                Some(true) => Reason::Timeout,
                Some(false) => Reason::Offline,
            };
            return self.fail(Failure::new(reason));
        }
        self.mend_if_due(now);
    }

    /// Hears what the link has to say, and goes on with what the person wants.
    pub(super) fn follow_up(&mut self) {
        self.hear_link();
        if self.failure.is_none() {
            self.go_on();
            // What that asks of the display has to go out now, not at the next event.
            self.hear_link();
        }
    }

    fn hear_link(&mut self) {
        while let Some(said) = self
            .visit
            .as_mut()
            .and_then(|visit| visit.link.as_mut())
            .and_then(Link::poll)
        {
            match said {
                Said::Save(pairing) => self.vault.save(pairing),
                Said::Forget => {
                    if let Some(visit) = &self.visit {
                        let id = visit.id.clone();
                        self.vault.forget(&id);
                    }
                }
                Said::Event(event) => self.event(event),
            }
        }
    }

    fn event(&mut self, event: SenderEvent) {
        let Some(visit) = &mut self.visit else { return };
        match event {
            SenderEvent::Phase(phase) => match phase {
                Phase::Reached => visit.found = true,
                Phase::Ready => {
                    visit.found = true;
                    visit.connected = true;
                    visit.give_up = None;
                }
                Phase::Reconnecting => {
                    visit.connected = false;
                    // What goes straight to the display does so without this connection.
                    if visit.cast.as_ref().is_none_or(|cast| !cast.needs_us()) {
                        visit.give_up = Some(Instant::now() + LOST_FOR);
                    }
                }
                Phase::Connecting | Phase::WaitingForApproval | Phase::Ended => {}
            },
            SenderEvent::Presence { online } => {
                visit.online = Some(online);
                if visit.give_up.is_some() && !visit.found {
                    let wait = if online { LOOK_FOR } else { LOOK_FOR_ABSENT };
                    visit.give_up = Some(Instant::now() + wait);
                }
            }
            SenderEvent::Path(path) => tracing::debug!(?path, "path"),
            SenderEvent::Hello(hello) => {
                visit.found = true;
                visit.give_up = None;
                if !hello.name.is_empty() {
                    visit.name = Some(hello.name);
                }
            }
            SenderEvent::Approval(state) => match state {
                PairState::Accepted { .. } => {
                    visit.approval = Some(Approval::Accepted);
                    // It has done its work, and would only be a wrong code later.
                    visit.code = None;
                }
                PairState::Pending { method, timeout } => {
                    let until = unix_time() + timeout.unwrap_or(60) * 1000;
                    visit.number_wrong = false;
                    visit.checking_number = false;
                    visit.approval = Some(match method {
                        Some(ApprovalMethod::Number) => Approval::Asking {
                            number: true,
                            until,
                        },
                        Some(ApprovalMethod::Screen) => Approval::Asking {
                            number: false,
                            until,
                        },
                        None => Approval::Waiting,
                    });
                }
                // The link ends as well, and says why.
                PairState::Denied { .. } => {}
            },
            SenderEvent::Caps(caps) => visit.caps = Some(caps),
            SenderEvent::Status(status) => self.status(status),
            SenderEvent::SessionClosed { sid, reason } => self.closed_by_display(&sid, &reason),
            SenderEvent::Answer { id, result } => {
                if let Some(asked) = visit.asked.remove(&id) {
                    self.answered(asked, result);
                }
            }
            SenderEvent::RtcIce(candidate) => self.remote_candidate(&candidate),
            SenderEvent::IceServers(servers) => self.ice_servers(servers),
            SenderEvent::SwitchedOff => {
                if let Some(link) = visit.link.take() {
                    link.close();
                }
                self.link_ended(Ending::Closed(ByeReason::Shutdown));
            }
            SenderEvent::Token(_) => {}
            SenderEvent::Ended(ending) => self.link_ended(ending),
        }
    }

    fn link_ended(&mut self, ending: Ending) {
        let Some(mut visit) = self.visit.take() else {
            return;
        };
        visit.link = None;
        visit.approval = None;
        visit.checking_number = false;
        visit.connected = true;
        visit.status = None;
        visit.caps = None;
        visit.give_up = None;
        let cast = visit.cast.take();
        if ending == Ending::Unpaired && visit.way.is_some() {
            // The display does not know us any more, but its code has just been read.
            self.vault.forget(&visit.id);
            let connected = self.connect(&mut visit, false);
            self.visit = Some(visit);
            if let Err(failure) = connected {
                self.fail(failure);
            }
            return;
        }
        let failure = failure_of(&ending, visit.scanned);
        // A link that has changed never works again.
        if matches!(failure.reason, Reason::LinkChanged | Reason::CodeReplaced) {
            visit.way = None;
        }
        self.visit = Some(visit);
        if let Some(cast) = cast {
            cast.let_go();
        }
        self.fail(failure);
    }

    fn answered(&mut self, asked: Asked, result: Result<Body, CommandError>) {
        match asked {
            Asked::Open(sid) => self.opened(&sid, result),
            Asked::Load(sid) => self.loaded(&sid, result),
            Asked::Offer(run) => self.offer_answered(run, result),
            Asked::Number => {
                let Some(visit) = &mut self.visit else { return };
                visit.checking_number = false;
                visit.number_wrong = matches!(&result, Err(CommandError::Refused(refusal)) if refusal.code == ErrorCode::WrongNumber);
            }
            Asked::Control => {
                let Err(error) = result else { return };
                self.note = match error {
                    // The status that follows shows that it is over.
                    CommandError::Refused(refusal) if refusal.code == ErrorCode::NoSession => None,
                    CommandError::Refused(refusal) if refusal.code == ErrorCode::NotSupported => {
                        Some(Note::NotPossible)
                    }
                    CommandError::Ended => None,
                    _ => Some(Note::NoReaction),
                };
            }
            Asked::Nothing => {}
        }
    }

    // ---------------------------------------------------------------- the remote control

    pub(super) fn answer(&mut self, number: String) {
        if let Some(visit) = &mut self.visit
            && !visit.checking_number
        {
            visit.checking_number = true;
            visit.number_wrong = false;
            visit.request(Body::PairAnswer { number }, Asked::Number);
        }
    }

    pub(super) fn control(&mut self, body: Body) {
        self.note = None;
        if let Some(visit) = &mut self.visit {
            visit.request(body, Asked::Control);
        }
    }

    pub(super) fn seek(&mut self, position: u64) {
        self.control(Body::Seek {
            position,
            sid: None,
        });
    }

    pub(super) fn volume(&mut self, level: Option<u8>, muted: Option<bool>) {
        let level = level.map(|level| level.min(100));
        self.control(Body::Volume { level, muted });
    }
}

fn failure_of(ending: &Ending, scanned: bool) -> Failure {
    let reason = match ending {
        Ending::BadCode if scanned => Reason::LinkChanged,
        Ending::BadCode => Reason::BadCode,
        Ending::RateLimited { retry_after } => {
            return Failure::new(Reason::TooManyCodes).retry_after(*retry_after);
        }
        Ending::Unpaired => Reason::Forgotten,
        Ending::Denied(reason) => match reason {
            DenyReason::Timeout => Reason::NoAnswer,
            DenyReason::Policy => Reason::NotAllowed,
            DenyReason::WrongNumber => Reason::TooManyNumbers,
            DenyReason::Expired => Reason::CodeReplaced,
            _ => Reason::Declined,
        },
        Ending::Offline => Reason::Offline,
        Ending::Relay => Reason::NoConnection,
        Ending::Timeout => Reason::Timeout,
        Ending::Busy => Reason::Crowded,
        Ending::Unsupported => Reason::OutOfDate,
        Ending::Identity => Reason::WrongDevice,
        Ending::Closed(reason) => match reason {
            ByeReason::Expired => Reason::VisitOver,
            ByeReason::Forgotten => Reason::Forgotten,
            _ => Reason::SwitchedOff,
        },
    };
    Failure::new(reason).because(ending)
}

/// Tells a display to forget us, if it is there.
pub(super) fn say_forget(
    identity: Identity,
    profile: Profile,
    pairing: Pairing,
    direct: Vec<String>,
) {
    let Ok(mut link) = Link::new(identity, profile, Target::Paired { pairing, direct }, false)
    else {
        return;
    };
    tokio::spawn(async move {
        let _ = tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                while let Some(said) = link.poll() {
                    match said {
                        Said::Event(SenderEvent::Phase(Phase::Ready)) => {
                            link.forget();
                        }
                        Said::Event(SenderEvent::Ended(_) | SenderEvent::Answer { .. }) => return,
                        _ => {}
                    }
                }
                link.turn().await;
            }
        })
        .await;
        link.close();
    });
}
