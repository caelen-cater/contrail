//! One connection of an app to one device, and the task that keeps it.
//!
//! It keeps to the sessions of PROTOCOL.md section 11 where AirPlay knows nothing of
//! them: a film that has ended leaves the display after three seconds, and a failure
//! after ten. Unlike there, a film ends when its sender leaves. AirPlay has it so.

use std::{
    collections::VecDeque,
    net::SocketAddr,
    sync::Arc,
    time::{Duration, Instant},
};

use contrail_core::{
    Millis,
    backend::{BackendError, BackendEvent, Cast, Command, Connection, ConnectionState, Playback},
    message::{ErrorCode, MAX_URL, PlaybackState, Volume},
    rng::Rng,
    text::{MAX_TITLE, clean},
};
use tokio::{
    sync::mpsc,
    time::{sleep_until, timeout},
};

use crate::{
    control::{Control, Session, Trace, Trouble, Way},
    device::{self, About, Door, Found},
    media::{self, Said},
    pairing::{NO_CODE, Pairing, PairingError},
    plist::{self, Map},
    wire::{Message, uuid},
};

/// How long somebody may take to read the code and type it.
const READING: Duration = Duration::from_secs(180);
/// How long a film may take to start.
const LOAD: Duration = Duration::from_secs(30);
/// A device gives up on a sender that says nothing for a while.
const FEEDBACK: Duration = Duration::from_secs(2);
const ASK_EVERY: Duration = Duration::from_secs(1);
/// While something plays, its position is told at least this often.
const STATUS_EVERY: Duration = Duration::from_secs(10);
const ENDED_FOR: Duration = Duration::from_secs(3);
const ERROR_FOR: Duration = Duration::from_secs(10);
/// A position that is off by more than this is a jump, and less is only the network.
const JUMP: Millis = 1_500;

/// What the app asks of a running link.
pub enum Order {
    Command(Command),
    #[cfg(feature = "mirror")]
    Mirror(crate::mirror::Feed),
    Close,
}

/// What a link needs of the backend.
pub trait Home: Send + Sync {
    fn tell(&self, event: BackendEvent);
    fn reached(&self, address: SocketAddr);
    /// What is known of the device by now.
    fn pairing(&self, id: &str, key: Option<[u8; 32]>) -> Option<Pairing>;
    /// The device has said more about itself than there was in the list.
    fn learnt(&self, id: &str, about: &About);
    fn save(&self, pairing: Pairing);
}

/// Why a link is over, unless the app has closed it.
type End = Option<BackendError>;

/// What [`BackendError::Other`] says when a device takes only the people in its Apple Home,
/// or only its owner. No code helps against that.
pub const PRIVATE: &str = "it only takes the people in its Apple Home, or its owner";

/// What [`BackendError::Other`] says when a device cannot prove that it is the one that
/// this computer was paired with, and has no code to show either. It may have been reset, or
/// be another one that goes by the same name. [`AirPlayIo::forget`] lets it in as a new one.
///
/// [`AirPlayIo::forget`]: crate::AirPlayIo::forget
pub const CHANGED: &str = "it cannot prove that it is the device that it was";

/// What [`BackendError::Other`] says when a device takes requests, and nothing that it sends
/// by itself gets here. That is mostly a firewall on this computer.
pub const SHUT_OUT: &str = "nothing that it sends reaches this computer";

fn end(trouble: Trouble) -> BackendError {
    match trouble {
        Trouble::Closed | Trouble::Silent => BackendError::Unreachable,
        Trouble::Pairing(PairingError::Rejected) => BackendError::Code,
        Trouble::Status(403) => BackendError::Other(PRIVATE.to_owned()),
        Trouble::Status(401 | 470) => BackendError::Refused,
        Trouble::Status(status) => BackendError::Other(format!("it answered with {status}")),
        Trouble::ShutOut => BackendError::Other(SHUT_OUT.to_owned()),
        Trouble::Pairing(error) => BackendError::Other(error.to_string()),
    }
}

/// The same for a device that has been paired before and could not prove it.
fn end_changed(trouble: Trouble) -> BackendError {
    match trouble {
        Trouble::Closed | Trouble::Pairing(PairingError::Rejected) => end(trouble),
        _ if is_refusal(trouble) => BackendError::Other(CHANGED.to_owned()),
        _ => end(trouble),
    }
}

/// Whether a device may have said that it does not know this computer. One that is busy,
/// starting or broken says nothing about that.
fn is_refusal(trouble: Trouble) -> bool {
    match trouble {
        Trouble::Pairing(PairingError::TooMany) | Trouble::Silent | Trouble::ShutOut => false,
        Trouble::Status(status) => status != 403 && status < 500,
        Trouble::Pairing(_) | Trouble::Closed => true,
    }
}

/// What this link has put on, or is about to.
struct Own {
    /// A live screen, and not a film.
    is_screen: bool,
    uuid: String,
    title: Option<String>,
    step: Step,
    /// What was asked for before the film was there.
    paused: Option<bool>,
    seek: Option<Millis>,
    /// What the device said went wrong, without saying with which film.
    suspicion: Option<ErrorCode>,
}

enum Step {
    Loading { by: Instant },
    On { since: Instant, said: On },
    Ended { until: Instant },
    Failed { code: ErrorCode, until: Instant },
}

#[derive(Clone, Copy, PartialEq)]
struct On {
    state: PlaybackState,
    position: Millis,
    duration: Option<Millis>,
}

/// The session on the device, while there is one.
struct Running {
    session: Session,
    feedback_at: Instant,
    ask_at: Instant,
    asked: i64,
}

pub struct Link {
    pub connection: Connection,
    pub found: Found,
    /// What was typed in advance.
    pub code: Option<String>,
    /// What devices list this computer as.
    pub name: String,
    pub orders: mpsc::UnboundedReceiver<Order>,
    pub trace: Trace,
    pub home: Arc<dyn Home>,
}

/// What comes and goes while a [`Link`] runs.
struct Task {
    link: Link,
    rng: Rng,
    about: About,
    control: Option<Control>,
    running: Option<Running>,
    own: Option<Own>,
    #[cfg(feature = "mirror")]
    offered: Option<crate::mirror::Feed>,
    #[cfg(feature = "mirror")]
    screen: Option<crate::mirror::Screen>,
    volume: Volume,
    waiting: VecDeque<Command>,
    told: Option<ConnectionState>,
    shown: Option<(Playback, Instant)>,
}

impl Link {
    pub async fn run(self) {
        let mut task = Task {
            about: self.found.about.clone(),
            link: self,
            rng: Rng::system(),
            control: None,
            running: None,
            own: None,
            #[cfg(feature = "mirror")]
            offered: None,
            #[cfg(feature = "mirror")]
            screen: None,
            volume: Volume {
                level: 100,
                muted: false,
            },
            waiting: VecDeque::new(),
            told: None,
            shown: None,
        };
        let why = task.run().await;
        // With a goodbye, so that the device goes back to its home screen at once.
        task.stop().await;
        if let Some(error) = why {
            task.tell(ConnectionState::Ended(error));
        }
    }
}

impl Task {
    async fn run(&mut self) -> End {
        self.tell(ConnectionState::Connecting);
        if let Err(end) = self.open().await {
            return end;
        }
        self.show();
        loop {
            while let Some(command) = self.waiting.pop_front() {
                if let Err(end) = self.command(command).await {
                    return end;
                }
                self.show();
            }
            let due = self.due();
            let due = async {
                match due {
                    Some(at) => sleep_until(at.into()).await,
                    None => std::future::pending().await,
                }
            };
            let events = self
                .running
                .as_mut()
                .and_then(|running| running.session.events.as_mut());
            let event = async {
                match events {
                    Some(events) => events.receive().await,
                    None => std::future::pending().await,
                }
            };
            #[cfg(feature = "mirror")]
            let screen = self.screen.as_mut();
            #[cfg(feature = "mirror")]
            let news = async {
                match screen {
                    Some(screen) => screen.news.recv().await,
                    None => std::future::pending().await,
                }
            };
            #[cfg(not(feature = "mirror"))]
            let news = std::future::pending::<()>();
            let went = tokio::select! {
                order = self.link.orders.recv() => match order {
                    Some(Order::Command(command)) => {
                        self.waiting.push_back(command);
                        Ok(())
                    }
                    #[cfg(feature = "mirror")]
                    Some(Order::Mirror(feed)) => {
                        self.offered = Some(feed);
                        Ok(())
                    }
                    Some(Order::Close) | None => return None,
                },
                event = event => match event {
                    Ok(event) => self.event(event).await,
                    Err(error) => Err(error.into()),
                },
                news = news => {
                    self.screen_news(news);
                    Ok(())
                }
                () = due => self.tick().await,
            };
            if let Err(trouble) = went
                && let Err(end) = self.lost(trouble)
            {
                return end;
            }
            self.show();
        }
    }

    fn tell(&mut self, state: ConnectionState) {
        if self.told.as_ref() != Some(&state) {
            self.told = Some(state.clone());
            let connection = self.link.connection.clone();
            self.link
                .home
                .tell(BackendEvent::Connection(connection, state));
        }
    }

    fn refuse(&mut self, error: BackendError) {
        let connection = self.link.connection.clone();
        self.link
            .home
            .tell(BackendEvent::Refused(connection, error));
    }

    // ------------------------------------------------------------ getting in

    /// Connects, and comes to an understanding with the device about who is who.
    async fn open(&mut self) -> Result<(), End> {
        let mut control = self.dial().await?;
        let known = self.link.home.pairing(&self.link.found.id, self.about.key);
        if let Some(pairing) = &known {
            let mut went = control.verify(pairing, &mut self.rng).await;
            // Mostly the network, but some may have no other way to say no.
            if went == Err(Trouble::Closed) {
                control = self.dial().await?;
                went = control.verify(pairing, &mut self.rng).await;
            }
            match went {
                Ok(()) => return self.opened(control),
                Err(trouble) if !is_refusal(trouble) => return Err(Some(end(trouble))),
                Err(_) => {}
            }
            // One of the two has forgotten the other, or it is another device that says it
            // is this one. Only a code can tell. What it says about its door does not count,
            // and until there is a new pairing the old one stays, or the next try would find
            // a device that nobody knows.
            control = self.dial().await?;
            return self.introduce_with_code(control, end_changed).await;
        }
        match self.about.door() {
            Door::Open => return self.opened(control),
            Door::Everybody => {
                let mut went = control.pair_for_now(NO_CODE, &mut self.rng).await;
                if went == Err(Trouble::Closed) {
                    control = self.dial().await?;
                    went = control.pair_for_now(NO_CODE, &mut self.rng).await;
                }
                match went {
                    Ok(()) => return self.opened(control),
                    Err(trouble) if !is_refusal(trouble) => return Err(Some(end(trouble))),
                    // Not everybody after all.
                    Err(_) => control = self.dial().await?,
                }
            }
            Door::Password => {
                let password = self.link.code.take().ok_or(Some(BackendError::Code))?;
                return self.introduce(control, &password, end).await;
            }
            Door::Code => {}
        }
        self.introduce_with_code(control, end).await
    }

    async fn introduce_with_code(
        &mut self,
        mut control: Control,
        why: fn(Trouble) -> BackendError,
    ) -> Result<(), End> {
        let shown = control.show_code().await;
        shown.map_err(|trouble| Some(why(trouble)))?;
        let code = self.ask_for_code().await?;
        self.introduce(control, code.trim(), why).await
    }

    async fn dial(&mut self) -> Result<Control, End> {
        let fail = |trouble| Some(end(trouble));
        let (addresses, trace) = (&self.link.found.addresses, self.link.trace.clone());
        let mut control = Control::dial(addresses, trace, &mut self.rng)
            .await
            .map_err(fail)?;
        match control.info().await {
            Ok(info) => {
                self.about.update(&info);
                self.link.home.learnt(&self.link.found.id, &self.about);
                if let Some(decibels) = device::volume(&info) {
                    self.heard_volume(decibels);
                }
            }
            // It says nothing, but it is there.
            Err(Trouble::Status(_)) => {}
            Err(trouble) => return Err(fail(trouble)),
        }
        Ok(control)
    }

    fn opened(&mut self, control: Control) -> Result<(), End> {
        self.link.home.reached(control.device);
        self.control = Some(control);
        self.tell(ConnectionState::Ready);
        Ok(())
    }

    /// Waits for what the person reads on the device.
    async fn ask_for_code(&mut self) -> Result<String, End> {
        if let Some(code) = self.link.code.take() {
            return Ok(code);
        }
        self.tell(ConnectionState::WaitingForApproval { number: true });
        let typed = async {
            loop {
                match self.link.orders.recv().await {
                    Some(Order::Command(Command::ApprovalNumber(code))) => return Some(code),
                    Some(Order::Command(command)) => self.waiting.push_back(command),
                    #[cfg(feature = "mirror")]
                    Some(Order::Mirror(feed)) => self.offered = Some(feed),
                    Some(Order::Close) | None => return None,
                }
            }
        };
        match timeout(READING, typed).await {
            Ok(Some(code)) => Ok(code),
            Ok(None) => Err(None),
            Err(_) => Err(Some(BackendError::Code)),
        }
    }

    async fn introduce(
        &mut self,
        mut control: Control,
        code: &str,
        why: fn(Trouble) -> BackendError,
    ) -> Result<(), End> {
        let fail = |trouble| Some(why(trouble));
        let (id, name) = (&self.link.found.id, &self.link.name);
        let paired = control.pair_for_good(id, code, name, &mut self.rng).await;
        let pairing = paired.map_err(fail)?;
        self.link.home.save(pairing.clone());
        // From here on as every other time.
        let mut control = self.dial().await?;
        let verified = control.verify(&pairing, &mut self.rng).await;
        verified.map_err(fail)?;
        self.opened(control)
    }

    // ------------------------------------------------------------ time

    fn due(&self) -> Option<Instant> {
        let own = self.own.as_ref().and_then(|own| match own.step {
            Step::Loading { by } => Some(by),
            Step::Ended { until } | Step::Failed { until, .. } => Some(until),
            Step::On { .. } => None,
        });
        let running = self
            .running
            .as_ref()
            .map(|running| running.feedback_at.min(running.ask_at));
        own.into_iter().chain(running).min()
    }

    async fn tick(&mut self) -> Result<(), Trouble> {
        let now = Instant::now();
        match self.own.as_ref().map(|own| &own.step) {
            #[cfg(feature = "mirror")]
            Some(Step::Loading { by }) if *by <= now && self.screen.is_some() => {
                self.screen = None;
                self.fail(ErrorCode::RtcFailed);
            }
            Some(Step::Loading { by }) if *by <= now => self.fail(ErrorCode::LoadFailed),
            Some(Step::Ended { until } | Step::Failed { until, .. }) if *until <= now => {
                self.stop().await;
            }
            _ => {}
        }
        let (Some(control), Some(running)) = (&mut self.control, &mut self.running) else {
            return Ok(());
        };
        if running.feedback_at <= now {
            running.feedback_at = now + FEEDBACK;
            match control.http("POST", "/feedback", None).await {
                Ok(_) | Err(Trouble::Status(_)) => {}
                Err(trouble) => return Err(trouble),
            }
        }
        if running.ask_at <= now {
            self.ask().await?;
        }
        Ok(())
    }

    /// Asks how the film is doing.
    async fn ask(&mut self) -> Result<(), Trouble> {
        let (Some(control), Some(running)) = (&mut self.control, &mut self.running) else {
            return Ok(());
        };
        running.ask_at = Instant::now() + ASK_EVERY;
        match running.session.way {
            // The answer is an event.
            Way::Queue(_) => {
                running.asked += 1;
                let question = Map::from([
                    ("kind", "request".into()),
                    ("messageID", running.asked.into()),
                ]);
                let asked = running.session.command(control, "playbackInfo", question);
                match asked.await {
                    Ok(_) | Err(Trouble::Status(_)) => Ok(()),
                    Err(trouble) => Err(trouble),
                }
            }
            Way::Play => {
                let answer = match control.http("GET", "/playback-info", None).await {
                    Ok(answer) => answer.map().unwrap_or_default(),
                    // Some say so when nothing is on.
                    Err(Trouble::Status(_)) => Map::default(),
                    Err(trouble) => return Err(trouble),
                };
                let step = self.own.as_ref().map(|own| &own.step);
                let has_started = matches!(step, Some(Step::On { .. }));
                self.note_error(&answer);
                self.heard(media::from_playback_info(&answer, has_started))
                    .await
            }
        }
    }

    // ------------------------------------------------------------ what the device says

    async fn event(&mut self, event: Message) -> Result<(), Trouble> {
        let Some(running) = &mut self.running else {
            return Ok(());
        };
        // Without an answer it takes this end for gone.
        if let Some(events) = &mut running.session.events {
            let mut answer = Message::new("RTSP/1.0 200 OK".to_owned());
            if let Some(number) = event.header("CSeq") {
                answer = answer.with("CSeq", number);
            }
            events.send(&answer).await?;
        }
        let Some(said) = event.map() else {
            return Ok(());
        };
        // What the player says is a list within the list.
        let inner = said.map("params").and_then(|params| params.data("data"));
        let said = inner.and_then(plist::read).unwrap_or(said);
        if said.text("kind") == Some("response") {
            let is_last = said.whole("messageID") == Some(running.asked);
            if let (true, Some(info), Some(own)) = (is_last, said.map("info"), &self.own) {
                let said = media::from_queue(info, &own.uuid);
                self.note_error(info);
                return self.heard(said).await;
            }
        } else if said.text("type") == Some("playbackState") {
            // It names the state, and only sometimes more. The rest is asked for.
            let state = said.text("name").unwrap_or("something");
            self.link.trace.add(format!("it says {}", clean(state, 32)));
            running.ask_at = Instant::now();
            if let Some(own) = &mut self.own {
                own.suspicion = said.map("params").and_then(media::failure);
            }
        }
        Ok(())
    }

    fn note_error(&self, info: &Map) {
        if let Some(error) = media::error(info) {
            self.link.trace.add(format!("it says {error}"));
        }
    }

    async fn heard(&mut self, said: Said) -> Result<(), Trouble> {
        let Some(own) = &mut self.own else {
            return Ok(());
        };
        let has_started = matches!(own.step, Step::On { .. });
        if !has_started && !matches!(own.step, Step::Loading { .. }) {
            return Ok(());
        }
        match said {
            Said::Loading => {}
            Said::On {
                state,
                position,
                duration,
            } => {
                own.step = Step::On {
                    since: Instant::now(),
                    said: On {
                        state,
                        position,
                        duration,
                    },
                };
                if !has_started {
                    self.catch_up().await?;
                }
            }
            Said::Ended => {
                own.step = Step::Ended {
                    until: Instant::now() + ENDED_FOR,
                };
            }
            // Until a film is there, this is about nothing, unless it will never be.
            Said::Gone if !has_started => {
                if let Some(code) = own.suspicion.take() {
                    self.fail(code);
                }
            }
            Said::Gone => self.stop().await,
            Said::Failed(code) => self.fail(code),
        }
        Ok(())
    }

    /// Does what was asked for while the film was loading.
    async fn catch_up(&mut self) -> Result<(), Trouble> {
        let own = self.own.as_mut();
        let (seek, paused) = own.map_or((None, None), |own| (own.seek.take(), own.paused.take()));
        if let Some(position) = seek {
            self.seek(position).await?;
        }
        if paused == Some(true) {
            self.set_rate(0.0).await?;
        }
        Ok(())
    }

    fn fail(&mut self, code: ErrorCode) {
        self.link.trace.add(format!("it failed: {code:?}"));
        if let Some(own) = &mut self.own {
            let until = Instant::now() + ERROR_FOR;
            own.step = Step::Failed { code, until };
        }
    }

    /// The session is over, and not because of this end. Whether the device is gone as
    /// well is another question.
    fn lost(&mut self, trouble: Trouble) -> Result<(), End> {
        let has_been_told = self.running.take().is_some();
        self.control = None;
        if trouble == Trouble::Silent {
            return Err(Some(BackendError::Unreachable));
        }
        match self.own.as_ref().map(|own| &own.step) {
            Some(Step::Loading { .. }) => self.fail(ErrorCode::LoadFailed),
            Some(Step::Failed { .. } | Step::Ended { .. }) => {}
            // Somebody has stopped it there, or put on something else.
            Some(Step::On { .. }) => self.own = None,
            None if !has_been_told => return Err(Some(end(trouble))),
            None => {}
        }
        Ok(())
    }

    // ------------------------------------------------------------ what the person wants

    async fn command(&mut self, command: Command) -> Result<(), End> {
        let went = match command {
            Command::Cast { cast, replace } => return self.cast(cast, replace).await,
            Command::Play => self.play(false).await,
            Command::Pause => self.play(true).await,
            Command::Seek(position) => self.go_to(position).await,
            Command::Volume { level, muted } => self.set_volume(level, muted).await,
            Command::Stop => {
                self.stop().await;
                Ok(())
            }
            // The door is open already.
            Command::ApprovalNumber(_) => Ok(()),
            Command::RtcOffer { .. } | Command::RtcCandidate { .. } => {
                self.refuse(BackendError::NotSupported);
                Ok(())
            }
        };
        match went {
            Ok(()) => Ok(()),
            Err(Trouble::Status(_)) => {
                self.refuse(BackendError::NotSupported);
                Ok(())
            }
            Err(trouble) => self.lost(trouble),
        }
    }

    async fn cast(&mut self, cast: Cast, replace: bool) -> Result<(), End> {
        let (url, title, start_at) = match cast {
            Cast::Url {
                url,
                title,
                start_at,
                ..
            } => (url, title, start_at),
            #[cfg(feature = "mirror")]
            Cast::Mirror { title } => return self.show_screen(title, replace).await,
            #[cfg(not(feature = "mirror"))]
            Cast::Mirror { .. } => {
                self.refuse(BackendError::NotSupported);
                return Ok(());
            }
        };
        let is_link = url.starts_with("http://") || url.starts_with("https://");
        if !is_link || url.len() > MAX_URL {
            self.refuse(BackendError::NotSupported);
            return Ok(());
        }
        if self.own.as_ref().is_some_and(|own| own.is_screen) {
            self.stop().await;
        }
        for is_last_try in [false, true] {
            if self.running.is_none() && !self.prepare(replace, is_last_try).await? {
                if is_last_try || self.control.is_some() {
                    return Ok(());
                }
                continue;
            }
            let film = self.make_own(title.as_deref(), false);
            let before = self.own.replace(film);
            self.show();
            let before = before.map(|own| own.uuid);
            match self.load(&url, start_at, before).await {
                Ok(()) => return Ok(()),
                Err(Trouble::Status(_)) => {
                    self.fail(ErrorCode::LoadFailed);
                    return Ok(());
                }
                Err(Trouble::Closed) if !is_last_try => {
                    self.running = None;
                    self.control = None;
                }
                Err(trouble) => return self.lost(trouble),
            }
        }
        Ok(())
    }

    fn make_own(&mut self, title: Option<&str>, is_screen: bool) -> Own {
        Own {
            is_screen,
            uuid: uuid(&mut self.rng),
            title: title.map(|title| clean(title, MAX_TITLE)),
            step: Step::Loading {
                by: Instant::now() + LOAD,
            },
            paused: None,
            seek: None,
            suspicion: None,
        }
    }

    /// A live screen has a connection of its own, which this one only makes way for.
    #[cfg(feature = "mirror")]
    async fn show_screen(&mut self, title: Option<String>, replace: bool) -> Result<(), End> {
        let Some(feed) = self.offered.take() else {
            self.refuse(BackendError::NotSupported);
            return Ok(());
        };
        let is_mine = self.own.is_some();
        self.stop().await;
        // A new one, to find out whether the device is there and what is on it.
        self.control = None;
        self.open().await?;
        if !replace && !is_mine && self.about.is_in_use() {
            self.refuse(BackendError::Busy { by: None });
            return Ok(());
        }
        let Some(device) = self.control.take().map(|control| control.device) else {
            return Ok(());
        };
        let pairing = self.link.home.pairing(&self.link.found.id, self.about.key);
        let name = &self.link.found.name;
        let screen = crate::mirror::Screen::start(device, pairing.as_ref(), name, feed);
        self.screen = Some(screen);
        self.own = Some(self.make_own(title.as_deref(), true));
        Ok(())
    }

    #[cfg(feature = "mirror")]
    fn screen_news(&mut self, news: Option<crate::mirror::News>) {
        use crate::mirror::{News, Why};
        let why = match news {
            Some(News::On) => {
                if let Some(own) = &mut self.own {
                    own.step = Step::On {
                        since: Instant::now(),
                        said: On {
                            state: PlaybackState::Playing,
                            position: 0,
                            duration: None,
                        },
                    };
                }
                return;
            }
            Some(News::Over(why)) => why,
            None => Why::Failed,
        };
        self.screen = None;
        match why {
            Why::Asked => self.own = None,
            Why::NotSupported => {
                self.own = None;
                self.refuse(BackendError::NotSupported);
            }
            Why::Failed => self.fail(ErrorCode::RtcFailed),
        }
    }

    #[cfg(not(feature = "mirror"))]
    fn screen_news(&mut self, (): ()) {}

    /// Sees to it that there is a session. A connection that nothing happened on for a
    /// while may have been closed, which only shows when it is used, so `false` with no
    /// connection left means that it is worth another try.
    async fn prepare(&mut self, replace: bool, is_last_try: bool) -> Result<bool, End> {
        if self.control.is_none() {
            self.open().await?;
        }
        let Some(control) = &mut self.control else {
            return Ok(false);
        };
        let ready = async {
            let info = match control.info().await {
                Err(Trouble::Status(_)) => Map::default(),
                info => info?,
            };
            self.about.update(&info);
            if !replace && self.about.is_in_use() {
                return Ok(None);
            }
            let session = Session::new(control, &self.link.name, &mut self.rng).await?;
            Ok(Some(session))
        };
        match ready.await {
            Ok(Some(session)) => {
                let now = Instant::now();
                self.running = Some(Running {
                    session,
                    feedback_at: now + FEEDBACK,
                    ask_at: now + ASK_EVERY,
                    asked: 0,
                });
                Ok(true)
            }
            // It does not say who.
            Ok(None) => {
                self.refuse(BackendError::Busy { by: None });
                Ok(false)
            }
            Err(Trouble::Closed) if !is_last_try => {
                self.control = None;
                Ok(false)
            }
            Err(trouble @ (Trouble::Closed | Trouble::Silent | Trouble::ShutOut)) => {
                Err(Some(end(trouble)))
            }
            Err(trouble) => {
                self.refuse(end(trouble));
                Ok(false)
            }
        }
    }

    async fn load(
        &mut self,
        url: &str,
        start_at: Millis,
        before: Option<String>,
    ) -> Result<(), Trouble> {
        let (Some(control), Some(running), Some(own)) =
            (&mut self.control, &mut self.running, &self.own)
        else {
            return Err(Trouble::Closed);
        };
        let seconds = start_at as f64 / 1000.0;
        let session = &mut running.session;
        if let Way::Queue(_) = session.way {
            let mut item = Map::from([
                ("uuid", own.uuid.clone().into()),
                ("mediaType", "file".into()),
                ("Content-Location", url.into()),
            ]);
            if start_at > 0 {
                item.set("Start-Position", media::time(start_at));
                item.set("Start-Position-Seconds", seconds);
            }
            let film = Map::from([("item", item.into())]);
            match session.command(control, "insertPlayQueueItem", film).await {
                Ok(_) => {}
                // It has the stream, but not this use for it.
                Err(Trouble::Status(_)) => session.way = Way::Play,
                Err(trouble) => return Err(trouble),
            }
        }
        if let Way::Queue(_) = session.way {
            // The one before would play on until its end.
            if let Some(before) = before {
                let item = Map::from([("item", item_named(before))]);
                let _ = settle(session.command(control, "removePlayQueueItem", item).await)?;
            }
            // Stand still at the end, so that it can be told from a film that was stopped.
            let property = Map::from([
                ("property", "actionAtItemEnd".into()),
                ("value", 1_i64.into()),
            ]);
            let _ = settle(session.command(control, "setProperty", property).await)?;
        } else {
            let film = Map::from([
                ("Content-Location", url.into()),
                ("Start-Position-Seconds", seconds.into()),
                ("uuid", own.uuid.clone().into()),
                ("streamType", 1_i64.into()),
                ("mediaType", "file".into()),
                ("volume", 1.0.into()),
                ("rate", 1.0.into()),
            ]);
            control.http("POST", "/play", Some(&film)).await?;
        }
        self.set_rate(1.0).await
    }

    async fn set_rate(&mut self, rate: f64) -> Result<(), Trouble> {
        let (Some(control), Some(running)) = (&mut self.control, &mut self.running) else {
            return Ok(());
        };
        running.ask_at = Instant::now();
        match running.session.way {
            Way::Queue(_) => {
                let rate = Map::from([("rate", rate.into())]);
                running.session.command(control, "setRate", rate).await?
            }
            Way::Play => {
                let path = format!("/rate?value={rate:.6}");
                control.http("POST", &path, None).await?
            }
        };
        Ok(())
    }

    async fn play(&mut self, pause: bool) -> Result<(), Trouble> {
        match &mut self.own {
            Some(own) if own.is_screen => self.refuse(BackendError::NotSupported),
            Some(own) => match own.step {
                Step::Loading { .. } => own.paused = Some(pause),
                Step::On { .. } => return self.set_rate(if pause { 0.0 } else { 1.0 }).await,
                _ => {}
            },
            None => self.refuse(BackendError::NotSupported),
        }
        Ok(())
    }

    async fn go_to(&mut self, position: Millis) -> Result<(), Trouble> {
        match &mut self.own {
            Some(own) if own.is_screen => self.refuse(BackendError::NotSupported),
            Some(own) => match own.step {
                Step::Loading { .. } => own.seek = Some(position),
                Step::On { said, .. } if said.duration.is_some() => {
                    return self.seek(position).await;
                }
                _ => self.refuse(BackendError::NotSupported),
            },
            None => self.refuse(BackendError::NotSupported),
        }
        Ok(())
    }

    async fn seek(&mut self, position: Millis) -> Result<(), Trouble> {
        let (Some(control), Some(running), Some(own)) =
            (&mut self.control, &mut self.running, &self.own)
        else {
            return Ok(());
        };
        running.ask_at = Instant::now();
        match running.session.way {
            Way::Queue(_) => {
                let to = Map::from([
                    ("time", media::time(position)),
                    ("item", item_named(own.uuid.clone())),
                ]);
                running.session.command(control, "seek", to).await?
            }
            Way::Play => {
                let path = format!("/scrub?position={:.6}", position as f64 / 1000.0);
                control.http("POST", &path, None).await?
            }
        };
        Ok(())
    }

    fn heard_volume(&mut self, decibels: f64) {
        let (level, muted) = media::level(decibels);
        // A device that is muted does not say how loud it was.
        if !muted {
            self.volume.level = level;
        }
        self.volume.muted = muted;
    }

    async fn set_volume(&mut self, level: Option<u8>, muted: Option<bool>) -> Result<(), Trouble> {
        let (Some(control), Some(_)) = (&mut self.control, &self.running) else {
            self.refuse(BackendError::NotSupported);
            return Ok(());
        };
        let wanted = Volume {
            level: level.unwrap_or(self.volume.level).min(100),
            muted: muted.unwrap_or(self.volume.muted),
        };
        Session::set_volume(control, media::decibels(wanted.level, wanted.muted)).await?;
        self.volume = wanted;
        Ok(())
    }

    /// Ends the film and the session. If the device does not hear of it, it notices.
    async fn stop(&mut self) {
        self.own = None;
        #[cfg(feature = "mirror")]
        if let Some(screen) = self.screen.take() {
            let _ = timeout(Duration::from_secs(5), screen.stop()).await;
        }
        let (Some(mut control), Some(_)) = (self.control.take(), self.running.take()) else {
            return;
        };
        let goodbye = async {
            let _ = control.http("POST", "/stop", None).await;
            let _ = control.rtsp("TEARDOWN", None).await;
        };
        let _ = timeout(Duration::from_secs(3), goodbye).await;
    }

    // ------------------------------------------------------------ what the app sees

    fn playback(&self) -> Playback {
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
        let Some(own) = &self.own else {
            return playback;
        };
        playback.title = own.title.clone();
        match &own.step {
            Step::Loading { .. } if own.is_screen => playback.state = PlaybackState::Connecting,
            Step::Loading { .. } => playback.state = PlaybackState::Loading,
            Step::Ended { .. } => playback.state = PlaybackState::Ended,
            Step::Failed { code, .. } => {
                playback.state = PlaybackState::Error;
                playback.error = Some(code.clone());
            }
            Step::On { since, said } => {
                let gone = match said.state {
                    PlaybackState::Playing if !own.is_screen => {
                        since.elapsed().as_millis() as Millis
                    }
                    _ => 0,
                };
                let position = said.position + gone;
                playback.state = said.state;
                playback.position = said.duration.map_or(position, |end| position.min(end));
                playback.duration = said.duration;
                playback.seekable = said.duration.is_some();
            }
        }
        playback
    }

    /// Tells the app when something is different from what it can work out by itself.
    fn show(&mut self) {
        let playback = self.playback();
        if let Some((shown, at)) = &self.shown {
            let is_film = !self.own.as_ref().is_some_and(|own| own.is_screen);
            let gone = match shown.state {
                PlaybackState::Playing if is_film => at.elapsed(),
                _ => Duration::ZERO,
            };
            let expected = shown.position + gone.as_millis() as Millis;
            let is_known = expected.abs_diff(playback.position) <= JUMP && gone < STATUS_EVERY;
            let same = Playback {
                position: shown.position,
                ..playback.clone()
            };
            if same == *shown && is_known {
                return;
            }
        }
        self.shown = Some((playback.clone(), Instant::now()));
        let connection = self.link.connection.clone();
        self.link
            .home
            .tell(BackendEvent::Playback(connection, playback));
    }
}

fn item_named(uuid: String) -> crate::plist::Value {
    Map::from([("uuid", uuid.into())]).into()
}

/// A device that does not know a detail can do without it.
fn settle<T>(went: Result<T, Trouble>) -> Result<Option<T>, Trouble> {
    match went {
        Ok(answer) => Ok(Some(answer)),
        Err(Trouble::Status(_)) => Ok(None),
        Err(trouble) => Err(trouble),
    }
}
