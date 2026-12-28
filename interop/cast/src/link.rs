//! One connection to one device, without sockets or a clock of its own, like the engines
//! of the core. What the device says goes in, and what to do about it comes out.
//!
//! It keeps to the sessions of PROTOCOL.md section 11 where a Cast device knows nothing
//! of them: a film that has ended leaves the display after three seconds, a failure after
//! ten, and what is on belongs to whoever started it.

use std::collections::VecDeque;

use contrail_core::{
    Millis,
    backend::{BackendError, BackendEvent, Cast, Command, Connection, ConnectionState, Playback},
    message::{ErrorCode, MAX_URL, PlaybackState, Volume},
};
use serde_json::{Value, json};

use crate::{
    media::{self, guess},
    wire::{CONNECTION, EVERYONE, HEARTBEAT, MEDIA, Message, PLATFORM, RECEIVER, WEBRTC},
};

/// The player for links that every device has.
const PLAYER: &str = "CC1AD845";
/// The app for live screens.
const SCREEN: &str = "0F5096E8";
/// What a device shows when nobody casts. Newer ones also say `isIdleScreen`.
const IDLE_SCREEN: &str = "E8C28D3C";

/// How long a device may take to answer, as in PROTOCOL.md section 16.
const ANSWER: Millis = 10_000;
/// Starting an app takes an old device many seconds.
const LAUNCH: Millis = 30_000;
/// Some televisions ask the person in front of them first.
const PERMISSION: Millis = 60_000;
/// How long a film may take to start.
const LOAD: Millis = 30_000;
/// After this much silence, ask whether the device is still there.
const PING_AFTER: Millis = 5_000;
/// After this much silence, it is not.
const SILENCE: Millis = 15_000;
/// How long to look for a device that has gone.
const AWAY: Millis = 60_000;
const FIRST_BACKOFF: Millis = 500;
const LAST_BACKOFF: Millis = 8_000;
/// While something plays, its position is told at least this often.
const STATUS_EVERY: Millis = 10_000;
const ENDED_FOR: Millis = 3_000;
const ERROR_FOR: Millis = 10_000;
/// A position that is off by more than this is a jump, and less is only the network.
const JUMP: Millis = 1_500;
/// A hundred years, in seconds. Live films may count from 1970, and nothing is further
/// away. With this, something can be added to every time that a device names.
const FURTHEST: f64 = 100.0 * 365.0 * 24.0 * 3600.0;
/// Players go up to twice the speed. Nobody would notice more than this.
const FASTEST: f64 = 100.0;

/// What to do.
#[derive(Clone, Debug, PartialEq)]
pub enum Output {
    /// Open a connection, and report `opened` or `lost`.
    Dial,
    /// Write a message.
    Send(Message),
    /// Close the connection when everything is written. The link has come to its end.
    Finish,
    /// Tell the app.
    Event(BackendEvent),
    /// The device has taken the offer of a mirror, and this is its answer. Or it has not.
    Answer(Option<Value>),
    /// The mirror is over, and no more frames are wanted.
    MirrorOver,
}

enum Stage {
    /// The first connection is being made.
    Dialling,
    /// The device is there and has not said yet what it is showing.
    Greeting {
        by: Millis,
    },
    Ready,
    /// The connection broke. Nothing is lost if it comes back soon.
    Away {
        dial_at: Option<Millis>,
    },
    Over,
}

/// The app that a device runs.
#[derive(Clone, Debug, PartialEq)]
struct App {
    id: String,
    session: String,
    transport: String,
    name: Option<String>,
    status: Option<String>,
    has_media: bool,
}

/// What an app plays.
#[derive(Clone, Debug)]
struct Playing {
    id: i64,
    url: Option<String>,
    title: Option<String>,
    state: PlaybackState,
    idle_reason: Option<String>,
    position: Millis,
    rate: f64,
    duration: Option<Millis>,
    is_picture: bool,
    can_pause: bool,
    can_seek: bool,
    at: Millis,
}

impl Playing {
    fn position(&self, now: Millis) -> Millis {
        if self.state != PlaybackState::Playing || self.is_picture {
            return self.position;
        }
        let gone = (now.saturating_sub(self.at) as f64 * self.rate) as Millis;
        let position = self.position + gone;
        self.duration.map_or(position, |end| position.min(end))
    }
}

/// What this link has put on, or is about to.
struct Own {
    what: Show,
    title: Option<String>,
    step: Step,
    /// What was asked for before it could be done.
    paused: Option<bool>,
    seek: Option<Millis>,
    /// What was on in the same player before, which is not to be taken for this.
    before: Option<i64>,
    /// When it has to be on.
    by: Option<Millis>,
}

enum Show {
    /// A link, and the message that loads it.
    Film { url: String, load: Value },
    /// A live screen, and the number of the offer that has been made for it.
    Screen { offer: Option<u64> },
}

impl Own {
    fn app(&self) -> &'static str {
        match self.what {
            Show::Film { .. } => PLAYER,
            Show::Screen { .. } => SCREEN,
        }
    }

    fn is_screen(&self) -> bool {
        matches!(self.what, Show::Screen { .. })
    }
}

enum Step {
    Launching,
    Loading {
        session: String,
    },
    On {
        session: String,
        media: i64,
    },
    Ended {
        session: String,
        at: Millis,
    },
    Failed {
        session: String,
        code: ErrorCode,
        at: Millis,
    },
}

impl Step {
    fn session(&self) -> Option<&str> {
        match self {
            Self::Launching => None,
            Self::Loading { session }
            | Self::On { session, .. }
            | Self::Ended { session, .. }
            | Self::Failed { session, .. } => Some(session),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum What {
    Launch,
    Load,
    Media,
    /// Something whose failure nobody needs to hear of.
    Status,
    Volume,
    Stop,
}

struct Request {
    id: u64,
    what: What,
    by: Millis,
}

/// See the [module](self).
pub struct Link {
    connection: Connection,
    me: String,
    stage: Stage,
    /// When to give up on a device that has gone.
    away_until: Option<Millis>,
    backoff: Millis,
    told: Option<ConnectionState>,
    heard_at: Millis,
    pinged: bool,
    volume: Volume,
    fixed_volume: bool,
    app: Option<App>,
    /// The app that this link has introduced itself to. Others do not listen.
    joined: Option<String>,
    playing: Option<Playing>,
    /// Why the last film did not work, from a message that comes before the one that says
    /// that it did not.
    reason: Option<ErrorCode>,
    own: Option<Own>,
    /// What can be sent of a live screen, until the device is asked.
    offer: Option<Value>,
    is_mirroring: bool,
    /// The session of an app that has been told to stop.
    stopped: Option<String>,
    waiting: Vec<(Command, Millis)>,
    requests: Vec<Request>,
    next_request: u64,
    status_at: Millis,
    shown: Option<(Playback, Millis)>,
    out: VecDeque<Output>,
}

impl Link {
    /// `me` is the name that this end goes by, different for every link.
    pub fn new(connection: Connection, me: String, now: Millis) -> Self {
        let mut link = Self {
            connection,
            me,
            stage: Stage::Dialling,
            away_until: None,
            backoff: FIRST_BACKOFF,
            told: None,
            heard_at: now,
            pinged: false,
            volume: Volume {
                level: 100,
                muted: false,
            },
            fixed_volume: false,
            app: None,
            joined: None,
            playing: None,
            reason: None,
            own: None,
            offer: None,
            is_mirroring: false,
            stopped: None,
            waiting: Vec::new(),
            requests: Vec::new(),
            next_request: 1,
            status_at: now,
            shown: None,
            out: VecDeque::from([Output::Dial]),
        };
        link.tell(ConnectionState::Connecting);
        link
    }

    pub fn poll(&mut self) -> Option<Output> {
        self.out.pop_front()
    }

    pub fn is_over(&self) -> bool {
        matches!(self.stage, Stage::Over)
    }

    // ------------------------------------------------------------ the connection

    pub fn opened(&mut self, now: Millis) {
        if self.is_over() {
            return;
        }
        self.stage = Stage::Greeting { by: now + ANSWER };
        (self.heard_at, self.pinged, self.joined) = (now, false, None);
        self.join(PLATFORM.to_owned());
        self.ask(now, What::Status, RECEIVER, PLATFORM.to_owned(), {
            json!({ "type": "GET_STATUS" })
        });
    }

    /// The connection could not be made, or broke.
    pub fn lost(&mut self, now: Millis) {
        self.requests.clear();
        // Nobody would be there to say when a live screen is over.
        self.own.take_if(|own| own.is_screen());
        self.notice_the_end();
        match self.stage {
            Stage::Over => {}
            // It has never been there.
            Stage::Dialling | Stage::Greeting { .. } if self.away_until.is_none() => {
                self.end(BackendError::Unreachable);
            }
            Stage::Ready => {
                self.away_until = Some(now + AWAY);
                self.look_again_at(now + self.backoff);
                self.tell(ConnectionState::Connecting);
            }
            _ => {
                self.backoff = (self.backoff * 2).min(LAST_BACKOFF);
                self.look_again_at(now + self.backoff);
            }
        }
    }

    fn look_again_at(&mut self, at: Millis) {
        self.stage = Stage::Away { dial_at: Some(at) };
    }

    /// Ends the connection. What is playing goes on.
    pub fn close(&mut self) {
        if self.is_over() {
            return;
        }
        if self.own.as_ref().is_some_and(Own::is_screen) {
            self.stop(0);
        }
        self.own = None;
        self.notice_the_end();
        // Not to the player: some take the last goodbye as a reason to stop.
        self.send(CONNECTION, PLATFORM.to_owned(), json!({ "type": "CLOSE" }));
        self.stage = Stage::Over;
        self.out.push_back(Output::Finish);
    }

    fn end(&mut self, error: BackendError) {
        if !self.is_over() {
            self.stage = Stage::Over;
            self.own = None;
            self.notice_the_end();
            self.tell(ConnectionState::Ended(error));
            self.out.push_back(Output::Finish);
        }
    }

    fn tell(&mut self, state: ConnectionState) {
        if self.told.as_ref() != Some(&state) {
            self.told = Some(state.clone());
            let event = BackendEvent::Connection(self.connection.clone(), state);
            self.out.push_back(Output::Event(event));
        }
    }

    fn refuse(&mut self, error: BackendError) {
        let event = BackendEvent::Refused(self.connection.clone(), error);
        self.out.push_back(Output::Event(event));
    }

    fn send(&mut self, namespace: &str, to: String, body: Value) {
        self.out.push_back(Output::Send(Message {
            from: self.me.clone(),
            to,
            namespace: namespace.to_owned(),
            body,
        }));
    }

    fn ask(&mut self, now: Millis, what: What, namespace: &str, to: String, mut body: Value) {
        let id = self.next_request;
        self.next_request += 1;
        body["requestId"] = id.into();
        let time = match what {
            What::Launch => LAUNCH + PERMISSION,
            What::Load => LOAD,
            _ => ANSWER,
        };
        self.requests.push(Request {
            id,
            what,
            by: now + time,
        });
        self.send(namespace, to, body);
    }

    fn join(&mut self, whom: String) {
        let agent = concat!("Contrail/", env!("CARGO_PKG_VERSION"));
        let hello = json!({ "type": "CONNECT", "origin": {}, "userAgent": agent });
        self.send(CONNECTION, whom, hello);
    }

    // ------------------------------------------------------------ time

    pub fn deadline(&self) -> Option<Millis> {
        let stage = match self.stage {
            Stage::Over | Stage::Dialling => return None,
            Stage::Greeting { by } => Some(by),
            Stage::Ready => Some(self.heard_at + if self.pinged { SILENCE } else { PING_AFTER }),
            Stage::Away { dial_at } => dial_at,
        };
        let own = self.own.as_ref().and_then(|own| match own.step {
            Step::Ended { at, .. } => Some(at + ENDED_FOR),
            Step::Failed { at, .. } => Some(at + ERROR_FOR),
            _ => own.by,
        });
        let own = own.filter(|_| matches!(self.stage, Stage::Ready));
        let status = self.is_moving().then_some(self.status_at + STATUS_EVERY);
        stage
            .into_iter()
            .chain(self.requests.iter().map(|request| request.by))
            .chain(self.waiting.iter().map(|(_, by)| *by))
            .chain(own)
            .chain(status)
            .chain(self.away_until)
            .min()
    }

    fn is_moving(&self) -> bool {
        let moves = |playing: &Playing| {
            matches!(
                playing.state,
                PlaybackState::Playing | PlaybackState::Buffering
            )
        };
        matches!(self.stage, Stage::Ready) && self.playing.as_ref().is_some_and(moves)
    }

    pub fn tick(&mut self, now: Millis) {
        if self.away_until.is_some_and(|until| until <= now) {
            self.end(BackendError::Unreachable);
        }
        match self.stage {
            Stage::Over => return,
            Stage::Greeting { by } if by <= now => {
                self.end(BackendError::Unreachable);
                return;
            }
            Stage::Ready if self.pinged && self.heard_at + SILENCE <= now => {
                self.lost(now);
                self.dial();
            }
            Stage::Ready if !self.pinged && self.heard_at + PING_AFTER <= now => {
                self.pinged = true;
                self.send(HEARTBEAT, PLATFORM.to_owned(), json!({ "type": "PING" }));
            }
            Stage::Away { dial_at: Some(at) } if at <= now => self.dial(),
            _ => {}
        }
        while let Some(at) = self.requests.iter().position(|request| request.by <= now) {
            let request = self.requests.remove(at);
            self.unanswered(request.what);
        }
        while let Some(at) = self.waiting.iter().position(|(_, by)| *by <= now) {
            self.waiting.remove(at);
            self.refuse(BackendError::Unreachable);
        }
        if matches!(self.stage, Stage::Ready) {
            self.clear_away(now);
            if self.is_moving() && self.status_at + STATUS_EVERY <= now {
                self.ask_for_media(now);
            }
        }
        self.show(now);
    }

    /// Lets go of the old connection, if there is one, and tries a new one.
    fn dial(&mut self) {
        self.stage = Stage::Away { dial_at: None };
        self.out.push_back(Output::Dial);
    }

    fn unanswered(&mut self, what: What) {
        match what {
            // An `Own` counts its own time.
            What::Launch | What::Load | What::Status => {}
            What::Stop => {
                self.stopped = None;
                self.refuse(BackendError::Unreachable);
            }
            What::Media | What::Volume => self.refuse(BackendError::Unreachable),
        }
    }

    /// Takes a cast of this link off the display when its time has come.
    fn clear_away(&mut self, now: Millis) {
        let Some(own) = &self.own else { return };
        match own.step {
            Step::Ended { at, .. } if at + ENDED_FOR <= now => self.stop(now),
            Step::Failed { at, .. } if at + ERROR_FOR <= now => self.stop(now),
            Step::Launching if own.by.is_some_and(|by| by <= now) => {
                self.own = None;
                self.tell(ConnectionState::Ready);
                self.refuse(BackendError::Unreachable);
            }
            Step::Loading { .. } | Step::On { .. } if own.by.is_some_and(|by| by <= now) => {
                self.fail(now, ErrorCode::LoadFailed);
            }
            _ => {}
        }
    }

    // ------------------------------------------------------------ what the device says

    pub fn message(&mut self, now: Millis, message: &Message) {
        if self.is_over() {
            return;
        }
        (self.heard_at, self.pinged) = (now, false);
        if message.namespace == HEARTBEAT {
            // Those go between the ends of the wire, which have names of their own.
            if message.kind() == "PING" {
                let from = match message.to.as_str() {
                    EVERYONE => "transport-0",
                    itself => itself,
                };
                self.out.push_back(Output::Send(Message {
                    from: from.to_owned(),
                    to: message.from.clone(),
                    namespace: HEARTBEAT.to_owned(),
                    body: json!({ "type": "PONG" }),
                }));
            }
            return;
        }
        if message.to != self.me && message.to != EVERYONE {
            return;
        }
        let id = |name: &str| message.body.get(name).and_then(Value::as_u64);
        let answered = id("requestId").or_else(|| id("launchRequestId"));
        let request = self
            .requests
            .iter()
            .position(|request| Some(request.id) == answered);
        match (message.namespace.as_str(), message.kind()) {
            (CONNECTION, "CLOSE") => self.closed(&message.from),
            (RECEIVER, "LAUNCH_STATUS") => self.launch_status(now, &message.body),
            (RECEIVER, kind) => {
                let what = request.map(|at| self.requests.remove(at).what);
                self.receiver_says(now, kind, &message.body, what);
            }
            (WEBRTC, "ANSWER") if self.is_from_app(&message.from) => {
                self.answered(now, &message.body);
            }
            (MEDIA, kind) if self.is_from_app(&message.from) => {
                let what = request.map(|at| self.requests.remove(at).what);
                self.player_says(now, kind, &message.body, what);
            }
            _ => {}
        }
        self.show(now);
    }

    fn is_from_app(&self, from: &str) -> bool {
        self.app.as_ref().is_some_and(|app| app.transport == from)
    }

    fn closed(&mut self, whom: &str) {
        self.joined.take_if(|joined| joined == whom);
        if self.is_from_app(whom) {
            // If it has ended, the next status of the device says so.
            self.playing = None;
        }
    }

    fn launch_status(&mut self, now: Millis, body: &Value) {
        let own = self.own.as_mut();
        let Some(own) = own.filter(|own| matches!(own.step, Step::Launching)) else {
            return;
        };
        let state = match body.get("status").and_then(Value::as_str) {
            Some("USER_PENDING_AUTHORIZATION") => {
                own.by = Some(now + PERMISSION);
                ConnectionState::WaitingForApproval { number: false }
            }
            _ => {
                own.by = Some(now + LAUNCH);
                ConnectionState::Ready
            }
        };
        self.tell(state);
    }

    fn receiver_says(&mut self, now: Millis, kind: &str, body: &Value, what: Option<What>) {
        match kind {
            "RECEIVER_STATUS" => {
                let status = body.get("status").unwrap_or(&Value::Null);
                self.device_status(now, status, what == Some(What::Launch));
            }
            "LAUNCH_ERROR" => {
                self.tell(ConnectionState::Ready);
                if self
                    .own
                    .take_if(|own| matches!(own.step, Step::Launching))
                    .is_some()
                {
                    let text = |name: &str| body.get(name).and_then(Value::as_str);
                    let refused = matches!(
                        text("extendedError"),
                        Some("USER_NOT_ALLOWED" | "USER_NOT_AUTHORIZED")
                    );
                    self.refuse(match text("reason") {
                        _ if refused => BackendError::Refused,
                        Some("NOT_FOUND" | "NOT_ALLOWED") => BackendError::NotSupported,
                        reason => BackendError::Other(format!(
                            "the device did not start its player: {}",
                            reason.unwrap_or("no reason given")
                        )),
                    });
                }
            }
            "INVALID_REQUEST" => {
                match what {
                    None | Some(What::Status) => return,
                    Some(What::Launch) => self.own = None,
                    Some(What::Stop) => self.stopped = None,
                    _ => {}
                }
                self.refuse(BackendError::NotSupported);
            }
            _ => {}
        }
    }

    fn device_status(&mut self, now: Millis, status: &Value, launched: bool) {
        if let Some(volume) = status.get("volume") {
            if let Some(level) = volume.get("level").and_then(Value::as_f64) {
                self.volume.level = (level.clamp(0.0, 1.0) * 100.0).round() as u8;
            }
            if let Some(muted) = volume.get("muted").and_then(Value::as_bool) {
                self.volume.muted = muted;
            }
            self.fixed_volume = volume.get("controlType").and_then(Value::as_str) == Some("fixed");
        }
        let app = status
            .get("applications")
            .and_then(Value::as_array)
            .and_then(|apps| apps.iter().find_map(app));
        let is_same = match (&self.app, &app) {
            (Some(old), Some(new)) => old.session == new.session,
            _ => false,
        };
        self.app = app;
        if !is_same {
            self.playing = None;
            self.reason = None;
        }
        // A cast whose app is gone has been ended by someone at the device or elsewhere.
        let session = self.app.as_ref().map(|app| app.session.clone());
        self.own.take_if(|own| {
            own.step
                .session()
                .is_some_and(|its| Some(its) != session.as_deref())
        });

        self.stopped.take_if(|its| Some(&*its) != session.as_ref());

        if matches!(self.stage, Stage::Greeting { .. }) {
            self.stage = Stage::Ready;
            self.away_until = None;
            self.backoff = FIRST_BACKOFF;
            self.join_app(now);
            self.tell(ConnectionState::Ready);
            for (command, _) in std::mem::take(&mut self.waiting) {
                self.command(now, command);
            }
        } else {
            // Some apps say only a moment after they have started that they play media.
            self.join_app(now);
        }
        // The answer to a launch may come before the player is in the status.
        if (launched || !is_same) && self.app_is(&[PLAYER, SCREEN]) {
            match &self.own {
                Some(own) if matches!(own.step, Step::Launching) => {
                    if self.app_is(&[own.app()]) {
                        self.tell(ConnectionState::Ready);
                        self.begin(now);
                    }
                }
                // Stopped while it was starting.
                None if launched => self.stop(now),
                _ => {}
            }
        }
    }

    /// Whether one of these is running, and not about to go.
    fn app_is(&self, ids: &[&str]) -> bool {
        let app = self.app.as_ref().filter(|_| !self.is_stopping());
        app.is_some_and(|app| ids.contains(&app.id.as_str()))
    }

    fn is_stopping(&self) -> bool {
        let session = self.app.as_ref().map(|app| &app.session);
        self.stopped.is_some() && self.stopped.as_ref() == session
    }

    fn join_app(&mut self, now: Millis) {
        let app = self.app.as_ref().filter(|app| app.has_media);
        if app.is_some_and(|app| self.joined.as_ref() != Some(&app.transport)) {
            self.ask_for_media(now);
        }
    }

    /// Where to write to the app that is on, which knows this link from here on.
    fn meet_app(&mut self) -> Option<String> {
        let transport = self.app.as_ref()?.transport.clone();
        if self.joined.as_ref() != Some(&transport) {
            self.join(transport.clone());
            self.joined = Some(transport.clone());
        }
        Some(transport)
    }

    fn ask_for_media(&mut self, now: Millis) {
        self.status_at = now;
        self.requests.retain(|request| request.what != What::Status);
        self.ask_player(now, What::Status, json!({ "type": "GET_STATUS" }));
    }

    fn ask_player(&mut self, now: Millis, what: What, body: Value) {
        if let Some(to) = self.meet_app() {
            self.ask(now, what, MEDIA, to, body);
        }
    }

    // ------------------------------------------------------------ what the player says

    fn player_says(&mut self, now: Millis, kind: &str, body: &Value, what: Option<What>) {
        let code = body.get("detailedErrorCode").and_then(Value::as_u64);
        let code = code.map(media::error);
        match kind {
            "MEDIA_STATUS" => {
                let status = body.get("status").and_then(Value::as_array);
                match status.and_then(|list| list.first()) {
                    Some(status) => self.media_status(now, status, what == Some(What::Load)),
                    None => self.nothing_on(now),
                }
                self.status_at = now;
            }
            "ERROR" => self.reason = code.or(self.reason.take()),
            "LOAD_FAILED" if what == Some(What::Load) => {
                let code = code.or(self.reason.take());
                self.fail(now, code.unwrap_or(ErrorCode::LoadFailed));
            }
            // Somebody else was quicker.
            "LOAD_CANCELLED" if what == Some(What::Load) => self.own = None,
            "INVALID_REQUEST" | "INVALID_PLAYER_STATE" => match what {
                Some(What::Load) => self.fail(now, ErrorCode::Format),
                Some(What::Status) | None => {}
                Some(_) => self.refuse(BackendError::NotSupported),
            },
            _ => {}
        }
    }

    fn media_status(&mut self, now: Millis, status: &Value, is_answer: bool) {
        // Some devices give a live screen a status too, and there is nothing in it.
        if self.own.as_ref().is_some_and(Own::is_screen) {
            return;
        }
        let Some(playing) = read_playing(status, self.playing.as_ref(), now) else {
            return;
        };
        let session = self.app.as_ref().map(|app| app.session.clone());
        if let (Some(own), Some(session)) = (&mut self.own, session) {
            let id = playing.id;
            match &own.step {
                Step::Loading { .. } => {
                    let url = match &own.what {
                        Show::Film { url, .. } => Some(url),
                        Show::Screen { .. } => None,
                    };
                    let is_mine = playing.url.as_ref() == url && own.before != Some(id);
                    if is_answer || is_mine {
                        own.step = Step::On { session, media: id };
                    }
                }
                Step::On { media, .. } if id > *media => self.own = None,
                _ => {}
            }
        }
        let is_mine = |own: &Own| matches!(own.step, Step::On { media, .. } if media == playing.id);
        let is_mine = self.own.as_ref().is_some_and(is_mine);
        let is_old = matches!(
            &self.own,
            Some(Own {
                step: Step::Loading { .. },
                ..
            })
        );
        if is_old {
            return;
        }
        let reason = playing.idle_reason.clone();
        let state = playing.state;
        self.playing = Some(playing);
        if !is_mine {
            return;
        }
        match (state, reason.as_deref()) {
            (PlaybackState::Idle, Some("FINISHED")) => self.finished(now),
            (PlaybackState::Idle, Some("ERROR")) => {
                let code = self.reason.take().unwrap_or(ErrorCode::LoadFailed);
                self.fail(now, code);
            }
            // Somebody has stopped the film and left the player open.
            (PlaybackState::Idle, Some("CANCELLED")) => self.stop(now),
            (PlaybackState::Idle, Some("INTERRUPTED")) => self.own = None,
            (PlaybackState::Playing | PlaybackState::Paused, _) => {
                if let Some(own) = &mut self.own {
                    own.by = None;
                }
                self.catch_up(now);
            }
            (PlaybackState::Buffering, _) => self.catch_up(now),
            _ => {}
        }
    }

    /// Does what was asked for while the film was loading.
    fn catch_up(&mut self, now: Millis) {
        let Some(own) = &mut self.own else { return };
        let (seek, paused) = (own.seek.take(), own.paused.take());
        if let Some(position) = seek {
            self.command(now, Command::Seek(position));
        }
        if let Some(paused) = paused {
            self.command(
                now,
                if paused {
                    Command::Pause
                } else {
                    Command::Play
                },
            );
        }
    }

    /// The player has no film. It forgets one that has ended.
    fn nothing_on(&mut self, now: Millis) {
        self.playing = None;
        let was_on = |own: &Own| matches!(own.step, Step::On { .. }) && !own.is_screen();
        if self.own.as_ref().is_some_and(was_on) {
            self.finished(now);
        }
    }

    fn finished(&mut self, now: Millis) {
        if let Some(own) = &mut self.own
            && let Some(session) = own.step.session().map(str::to_owned)
        {
            own.step = Step::Ended { session, at: now };
            own.by = None;
        }
    }

    fn fail(&mut self, now: Millis, code: ErrorCode) {
        self.requests.retain(|request| request.what != What::Load);
        if let Some(own) = &mut self.own
            && let Some(session) = own.step.session().map(str::to_owned)
        {
            own.step = Step::Failed {
                session,
                code,
                at: now,
            };
        }
    }

    // ------------------------------------------------------------ what the person wants

    pub fn command(&mut self, now: Millis, command: Command) {
        match self.stage {
            Stage::Over => return,
            Stage::Ready => {}
            _ => {
                self.waiting.push((command, now + ANSWER));
                return;
            }
        }
        match command {
            Command::Cast { cast, replace } => self.cast(now, cast, replace),
            Command::Play => self.play(now, false),
            Command::Pause => self.play(now, true),
            Command::Seek(position) => self.seek(now, position),
            Command::Volume { level, muted } => self.set_volume(now, level, muted),
            Command::Stop => self.stop(now),
            Command::ApprovalNumber(_)
            | Command::RtcOffer { .. }
            | Command::RtcCandidate { .. } => self.refuse(BackendError::NotSupported),
        }
        self.show(now);
    }

    fn cast(&mut self, now: Millis, cast: Cast, replace: bool) {
        let (what, title) = match cast {
            Cast::Url {
                url,
                mime,
                title,
                poster,
                start_at,
            } => {
                if !is_link(&url) {
                    return self.refuse(BackendError::NotSupported);
                }
                let poster = poster.filter(|poster| is_link(poster));
                let title = title.map(|title| shorten(&title));
                let load = load(&url, mime, title.as_deref(), poster, start_at);
                (Show::Film { url, load }, title)
            }
            Cast::Mirror { title } => (Show::Screen { offer: None }, title),
        };
        if !replace && self.own.is_none() && self.is_busy() {
            let by = self.shown_by();
            return self.refuse(BackendError::Busy { by });
        }
        self.requests.retain(|request| request.what != What::Load);
        let own = Own {
            what,
            title,
            step: Step::Launching,
            paused: None,
            seek: None,
            before: None,
            by: Some(now + LAUNCH),
        };
        let app = own.app();
        // Somebody else's live screen has to go first, and starting the app does that.
        let can_go_on = app == PLAYER || self.own.as_ref().is_some_and(Own::is_screen);
        let before = self.own.replace(own);
        self.notice_the_end();
        if can_go_on && self.app_is(&[app]) {
            self.begin(now);
        } else if !before.is_some_and(|own| matches!(own.step, Step::Launching) && own.app() == app)
        {
            let launch = json!({ "type": "LAUNCH", "appId": app });
            self.ask(now, What::Launch, RECEIVER, PLATFORM.to_owned(), launch);
        }
    }

    /// The app is there. Now it gets what it is for.
    fn begin(&mut self, now: Millis) {
        let (Some(app), Some(own)) = (&self.app, &mut self.own) else {
            return;
        };
        own.step = Step::Loading {
            session: app.session.clone(),
        };
        own.by = Some(now + LOAD);
        match &own.what {
            Show::Film { load, .. } => {
                let mut load = load.clone();
                load["sessionId"] = app.session.as_str().into();
                own.before = self.playing.take().map(|playing| playing.id);
                self.reason = None;
                self.ask_player(now, What::Load, load);
            }
            Show::Screen { .. } => self.make_offer(),
        }
    }

    // ------------------------------------------------------------ a live screen

    /// What can be sent. The device is asked as soon as it has started its app.
    #[cfg_attr(not(feature = "mirror"), allow(dead_code))]
    pub fn offer(&mut self, offer: Value) {
        self.offer = Some(offer);
        self.make_offer();
    }

    fn make_offer(&mut self) {
        let is_time = |own: &Own| own.is_screen() && matches!(own.step, Step::Loading { .. });
        if !self.own.as_ref().is_some_and(is_time) {
            return;
        }
        let (Some(offer), Some(to)) = (self.offer.take(), self.meet_app()) else {
            return;
        };
        let number = self.next_request;
        self.next_request += 1;
        if let Some(own) = &mut self.own {
            own.what = Show::Screen {
                offer: Some(number),
            };
        }
        let body = json!({ "type": "OFFER", "seqNum": number, "offer": offer });
        self.send(WEBRTC, to, body);
    }

    fn answered(&mut self, now: Millis, body: &Value) {
        let number = body.get("seqNum").and_then(Value::as_u64);
        let Some(own) = self.own.as_mut() else { return };
        let is_mine =
            matches!(own.what, Show::Screen { offer } if offer.is_some() && offer == number);
        let Step::Loading { session } = &own.step else {
            return;
        };
        if !is_mine {
            return;
        }
        let is_ok = body.get("result").and_then(Value::as_str) == Some("ok");
        let answer = body.get("answer").filter(|_| is_ok).cloned();
        if answer.is_some() {
            own.step = Step::On {
                session: session.clone(),
                media: 0,
            };
            own.by = None;
            self.is_mirroring = true;
        } else {
            self.fail(now, ErrorCode::RtcFailed);
        }
        self.out.push_back(Output::Answer(answer));
    }

    /// No more frames come from the app, or nothing more from the device.
    pub fn mirror_ended(&mut self, now: Millis, by_app: bool) {
        if self.own.as_ref().is_some_and(Own::is_screen) {
            if by_app {
                self.stop(now);
            } else {
                self.fail(now, ErrorCode::RtcFailed);
            }
        }
        self.show(now);
    }

    /// Whatever has ended a live screen, its frames have to stop.
    fn notice_the_end(&mut self) {
        let is_on = |own: &Own| own.is_screen() && matches!(own.step, Step::On { .. });
        if self.is_mirroring && !self.own.as_ref().is_some_and(is_on) {
            self.is_mirroring = false;
            self.out.push_back(Output::MirrorOver);
        }
    }

    /// Whether something is on that is not from here.
    fn is_busy(&self) -> bool {
        let playing = self.playing.as_ref();
        let is_idle = playing.is_none_or(|playing| playing.state == PlaybackState::Idle);
        let app = self.app.as_ref().filter(|_| !self.is_stopping());
        app.is_some_and(|app| app.id != PLAYER || !is_idle)
    }

    /// Cast devices do not say who is casting, only with what.
    fn shown_by(&self) -> Option<String> {
        self.app
            .as_ref()
            .filter(|app| app.id != PLAYER)
            .and_then(|app| app.name.clone())
    }

    /// The film that a command is for.
    fn target(&self) -> Option<&Playing> {
        let playing = self.playing.as_ref().filter(|_| self.app.is_some());
        playing.filter(|playing| playing.state != PlaybackState::Idle)
    }

    fn own_loading(&mut self) -> Option<&mut Own> {
        let own = self.own.as_mut().filter(|own| !own.is_screen());
        own.filter(|own| matches!(own.step, Step::Launching | Step::Loading { .. }))
    }

    fn play(&mut self, now: Millis, pause: bool) {
        if let Some(own) = self.own_loading() {
            own.paused = Some(pause);
            return;
        }
        match self.target() {
            Some(playing) if playing.can_pause && !playing.is_picture => {
                let kind = if pause { "PAUSE" } else { "PLAY" };
                let body = json!({ "type": kind, "mediaSessionId": playing.id });
                self.ask_player(now, What::Media, body);
            }
            _ => self.refuse(BackendError::NotSupported),
        }
    }

    fn seek(&mut self, now: Millis, position: Millis) {
        if let Some(own) = self.own_loading() {
            own.seek = Some(position);
            return;
        }
        match self.target() {
            Some(playing) if playing.can_seek => {
                let body = json!({
                    "type": "SEEK",
                    "mediaSessionId": playing.id,
                    "currentTime": position as f64 / 1000.0,
                });
                self.ask_player(now, What::Media, body);
            }
            _ => self.refuse(BackendError::NotSupported),
        }
    }

    fn set_volume(&mut self, now: Millis, level: Option<u8>, muted: Option<bool>) {
        if self.fixed_volume {
            return self.refuse(BackendError::NotSupported);
        }
        // One at a time: devices heed only one of them in a message.
        let level = level.map(|level| json!({ "level": f64::from(level.min(100)) / 100.0 }));
        let muted = muted.map(|muted| json!({ "muted": muted }));
        for volume in [level, muted].into_iter().flatten() {
            let body = json!({ "type": "SET_VOLUME", "volume": volume });
            self.ask(now, What::Volume, RECEIVER, PLATFORM.to_owned(), body);
        }
    }

    fn stop(&mut self, now: Millis) {
        self.own = None;
        self.requests.retain(|request| request.what != What::Load);
        if let Some(app) = self.app.as_ref().filter(|_| !self.is_stopping()) {
            let body = json!({ "type": "STOP", "sessionId": app.session });
            self.stopped = Some(app.session.clone());
            self.ask(now, What::Stop, RECEIVER, PLATFORM.to_owned(), body);
        }
    }

    // ------------------------------------------------------------ what the app sees

    fn playback(&self, now: Millis) -> Playback {
        let mut playback = Playback {
            state: PlaybackState::Idle,
            own: self.own.is_some(),
            by: None,
            title: None,
            position: 0,
            duration: None,
            seekable: false,
            volume: self.volume,
            error: None,
        };
        let playing = self.playing.as_ref();
        let playing = playing.filter(|playing| playing.state != PlaybackState::Idle);
        if let Some(own) = &self.own {
            playback.title = own.title.clone();
            playback.state = match &own.step {
                Step::Launching => PlaybackState::Connecting,
                Step::Loading { .. } if own.is_screen() => PlaybackState::Connecting,
                Step::On { .. } if own.is_screen() => PlaybackState::Playing,
                Step::Loading { .. } => PlaybackState::Loading,
                Step::Ended { .. } => PlaybackState::Ended,
                Step::Failed { code, .. } => {
                    playback.error = Some(code.clone());
                    PlaybackState::Error
                }
                Step::On { .. } => match playing.map(|playing| &playing.state) {
                    None => PlaybackState::Loading,
                    Some(state) => *state,
                },
            };
        } else if let Some(app) = self.app.as_ref().filter(|_| !self.is_stopping()) {
            playback.by = self.shown_by();
            playback.state = match playing.map(|playing| &playing.state) {
                Some(state) => *state,
                None if app.id == PLAYER => PlaybackState::Idle,
                None if app.has_media => PlaybackState::Connecting,
                None => PlaybackState::Playing,
            };
            playback.title = playing.and_then(|playing| playing.title.clone());
            if playback.title.is_none() && playback.by.is_some() {
                playback.title = app.status.clone();
            }
        }
        let is_shown = !matches!(
            playback.state,
            PlaybackState::Idle | PlaybackState::Connecting | PlaybackState::Error
        );
        if let Some(playing) = playing.filter(|_| is_shown) {
            playback.position = playing.position(now);
            playback.duration = playing.duration;
            playback.seekable = playing.can_seek;
        }
        playback
    }

    /// Tells the app when something is different from what it can work out by itself.
    fn show(&mut self, now: Millis) {
        self.notice_the_end();
        if !matches!(self.stage, Stage::Ready) {
            return;
        }
        let playback = self.playback(now);
        if let Some((shown, at)) = &self.shown {
            let gone = match shown.state {
                PlaybackState::Playing => now.saturating_sub(*at),
                _ => 0,
            };
            let expected = shown.position + gone;
            let is_known = expected.abs_diff(playback.position) <= JUMP && gone < STATUS_EVERY;
            let same = Playback {
                position: shown.position,
                ..playback.clone()
            };
            if same == *shown && is_known {
                return;
            }
        }
        self.shown = Some((playback.clone(), now));
        let event = BackendEvent::Playback(self.connection.clone(), playback);
        self.out.push_back(Output::Event(event));
    }
}

/// Anything longer would not fit into a message.
fn is_link(url: &str) -> bool {
    (url.starts_with("http://") || url.starts_with("https://")) && url.len() <= MAX_URL
}

/// The message that loads a film.
fn load(
    url: &str,
    mime: Option<String>,
    title: Option<&str>,
    poster: Option<String>,
    start_at: Millis,
) -> Value {
    let mime = mime.unwrap_or_else(|| guess(url).to_owned());
    let mut metadata = json!({ "type": 0, "metadataType": 0 });
    if let Some(title) = title {
        metadata["title"] = title.into();
    }
    if let Some(poster) = poster {
        metadata["images"] = json!([{ "url": poster }]);
    }
    json!({
        "type": "LOAD",
        "media": {
            "contentId": url,
            "contentType": mime,
            "streamType": if mime.starts_with("image/") { "NONE" } else { "BUFFERED" },
            "metadata": metadata,
        },
        "autoplay": true,
        "currentTime": start_at as f64 / 1000.0,
    })
}

fn app(value: &Value) -> Option<App> {
    let text = |name: &str| value.get(name).and_then(Value::as_str);
    let id = text("appId")?;
    let is_idle = value.get("isIdleScreen").and_then(Value::as_bool);
    if id == IDLE_SCREEN || is_idle == Some(true) {
        return None;
    }
    let shown = |name: &str| text(name).filter(|text| !text.is_empty()).map(shorten);
    let spaces = value.get("namespaces").and_then(Value::as_array);
    let has = |space: &Value| space.get("name").and_then(Value::as_str) == Some(MEDIA);
    Some(App {
        id: id.to_owned(),
        session: text("sessionId")?.to_owned(),
        transport: text("transportId")?.to_owned(),
        name: shown("displayName"),
        status: shown("statusText"),
        has_media: spaces.is_some_and(|spaces| spaces.iter().any(has)),
    })
}

/// Names and titles come from strangers.
fn shorten(text: &str) -> String {
    contrail_core::text::clean(text, 256)
}

/// Reads a status. Devices leave out what has not changed since the last one.
fn read_playing(status: &Value, last: Option<&Playing>, now: Millis) -> Option<Playing> {
    let id = status.get("mediaSessionId").and_then(Value::as_i64)?;
    let last = last.filter(|last| last.id == id);
    let extended = status.get("extendedStatus");
    let media = status
        .get("media")
        .or_else(|| extended.and_then(|extended| extended.get("media")));
    let number = |value: Option<&Value>| value.and_then(Value::as_f64);
    let millis = |seconds: f64| (seconds.clamp(0.0, FURTHEST) * 1000.0).round() as Millis;
    let is_loading = extended
        .and_then(|extended| extended.get("playerState"))
        .is_some_and(|state| state == "LOADING");
    let state = match status.get("playerState").and_then(Value::as_str) {
        Some("PLAYING") => PlaybackState::Playing,
        Some("PAUSED") => PlaybackState::Paused,
        Some("BUFFERING") => PlaybackState::Buffering,
        Some("LOADING") => PlaybackState::Loading,
        Some("IDLE") if is_loading => PlaybackState::Loading,
        Some("IDLE") => PlaybackState::Idle,
        _ => last.map_or(PlaybackState::Loading, |last| last.state),
    };
    let text = |name: &str| {
        media
            .and_then(|media| media.get(name))
            .and_then(Value::as_str)
    };
    let title = media.and_then(|media| media.pointer("/metadata/title"));
    let is_picture = match text("contentType") {
        Some(mime) => mime.starts_with("image/"),
        None => last.is_some_and(|last| last.is_picture),
    };
    let duration = match media.and_then(|media| media.get("duration")) {
        Some(duration) => number(Some(duration))
            .filter(|length| *length > 0.0)
            .map(millis),
        None => last.and_then(|last| last.duration),
    };
    let is_live = text("streamType") == Some("LIVE");
    // A sum of what can be done, or a list of names in some versions.
    let can = |bit: u64, name: &str, was: Option<bool>| match status.get("supportedMediaCommands") {
        Some(Value::Array(list)) => list.iter().any(|command| command == name),
        Some(sum) => sum.as_u64().unwrap_or(0) & bit != 0,
        None => was.unwrap_or(false),
    };
    Some(Playing {
        id,
        url: text("contentId")
            .map(str::to_owned)
            .or_else(|| last.and_then(|last| last.url.clone())),
        title: title
            .and_then(Value::as_str)
            .map(shorten)
            .or_else(|| last.and_then(|last| last.title.clone())),
        // A picture is shown, whatever the player calls it.
        state: match state {
            PlaybackState::Paused if is_picture => PlaybackState::Playing,
            state => state,
        },
        idle_reason: status
            .get("idleReason")
            .and_then(Value::as_str)
            .map(str::to_owned),
        position: match number(status.get("currentTime")) {
            _ if is_picture => 0,
            Some(position) => millis(position),
            None => last.map_or(0, |last| last.position(now)),
        },
        rate: number(status.get("playbackRate"))
            .or(last.map(|last| last.rate))
            .map_or(1.0, |rate| rate.clamp(0.0, FASTEST)),
        duration: duration.filter(|_| !is_live && !is_picture),
        is_picture,
        can_pause: can(1, "pause", last.map(|last| last.can_pause)),
        can_seek: can(2, "seek", last.map(|last| last.can_seek))
            && duration.is_some()
            && !is_live
            && !is_picture,
        at: now,
    })
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests;
