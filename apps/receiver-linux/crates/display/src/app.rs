//! Ties the parts together: the engine decides who may do what, the player plays,
//! the director says what is on the display, and the web server carries requests.
//! One task owns all of it, so there are no locks and no surprises about order.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use contrail_core::Millis;
use contrail_core::cbor::{Map, Value as Cbor};
use contrail_core::ids::DeviceId;
use contrail_core::message::{
    ApprovalMethod, Body, ErrorCode, MediaSource, RtcDescription, RtcIce, Status,
};
use contrail_core::receiver::{
    LoadOrder, Offer, OfferProblem, PlayerOrder, PlayerState, PlayerUpdate, Prompt, Receiver,
    ReceiverEvent, ReceiverOutput, RelayState,
};
use serde_json::{Value, json};
use tokio::sync::{mpsc, oneshot, watch};

use crate::airplay::{self, AirPlay, What};
use crate::config::{self, HOME_SCREENS, Place, Store};
use crate::director::{Director, Phase};
use crate::engine;
use crate::media::{
    self, FailureKind, LoadRequest, MediaEvent, PlayState, Player, Progress, RunEvent, Source,
    Volume,
};
use crate::nearby::Nearby;
use crate::stage::{self, Control, Layering, Order, StageEvent};
use crate::state::StateFolder;
use crate::view::{self, Layer, Problem, Qr, View};
use crate::weather::{self, Subject, Watch};
use crate::web::{ApiError, Ask, Call, UiAction};
use crate::wire::{Wire, WireEvent};

/// How long the code stays over a cast after a key press or a touch.
const CODE_AFTER_INPUT: Millis = 15_000;
/// Someone who drags a slider should not wear out a memory card.
const SAVE_VOLUME_AFTER: Millis = 3_000;
/// By then nothing of the last cast is left, unless there is another one.
const TIDY_AFTER: Millis = 5_000;
/// How often to look at the clocks and the network. A computer that has slept shows a code
/// that may no longer work until somebody notices.
const LOOK_EVERY: Millis = 5_000;
/// The two clocks drift apart by seconds in a day. A minute at once is a computer
/// that slept, or a clock that was set.
const CLOCK_JUMP: Millis = 60_000;

pub struct Parts {
    pub engine: Receiver,
    pub settings: Store,
    pub state: StateFolder,
    pub player: Arc<Player>,
    pub control: Control,
    pub layering: Layering,
    pub other_pages: bool,
    pub ui: watch::Sender<Arc<str>>,
    pub wire: Wire,
    pub forecasts: weather::Service,
    pub nearby: Option<Nearby>,
    /// Absent in a build that does without.
    pub airplay: Option<AirPlay>,
    pub address: SocketAddr,
    pub started: Instant,
}

pub struct Inbox {
    pub asks: mpsc::UnboundedReceiver<Ask>,
    pub media: mpsc::UnboundedReceiver<RunEvent>,
    pub stage: mpsc::UnboundedReceiver<StageEvent>,
    pub wire: mpsc::Receiver<WireEvent>,
    pub weather: mpsc::UnboundedReceiver<weather::Answer>,
    pub airplay: mpsc::UnboundedReceiver<airplay::Event>,
}

pub struct App {
    parts: Parts,
    director: Director,
    view: View,
    offer: Offer,
    prompt: Option<Prompt>,
    waiting_for_code: Vec<oneshot::Sender<Result<Value, ApiError>>>,
    relay: RelayState,
    status: Status,
    cast: Option<Cast>,
    show: Option<Shown>,
    /// Offers wait here for the servers that their answer needs.
    offered: Option<(RtcDescription, Vec<RtcIce>)>,
    /// Whether a key press or a touch has ever reached the display.
    input: bool,
    input_at: Option<Millis>,
    reload_at: Option<Millis>,
    save_volume: Option<(Millis, u8)>,
    tidy_at: Option<Millis>,
    /// Where apps on the same network find this receiver.
    addresses: Vec<String>,
    /// When to see whether that has changed.
    look_at: Millis,
    weather: Watch,
    clocks: Clocks,
    overlay: Option<stage::Overlay>,
    quit: bool,
}

/// The receiver's own clock, which nobody can set, and the one on the wall, as they were at
/// the last look.
struct Clocks {
    own: Millis,
    wall: u64,
}

impl Clocks {
    /// When the computer seems to have slept, or its clock was set, how far the one on the wall
    /// has got ahead. The receiver's own clock stands still on Linux while the computer sleeps.
    /// On Windows it goes on, and what shows is that nobody has looked at it for so long.
    fn look(&mut self, own: Millis, wall: u64) -> Option<Millis> {
        let then = std::mem::replace(self, Self { own, wall });
        let passed = own.saturating_sub(then.own);
        let ahead = wall.saturating_sub(then.wall).saturating_sub(passed);
        (ahead >= CLOCK_JUMP || passed >= CLOCK_JUMP).then_some(ahead)
    }
}

struct Cast {
    /// It comes from the program beside this one, with pictures of its own.
    is_airplay: bool,
    by: String,
    title: Option<String>,
    load: Option<u64>,
    sound_only: bool,
    failed: Option<ErrorCode>,
    state: PlayState,
    progress: Progress,
}

impl Cast {
    /// The first thing that was wrong is the one to tell people. What falls over after it
    /// is only what comes of it.
    fn fail(&mut self, code: ErrorCode) {
        self.failed.get_or_insert(code);
    }
}

/// What the API answers and the log says. The display has less room, see `notice`.
const NO_OTHER_PAGES: &str = "this computer does not let web pages be kept apart, so only Contrail's own screens can be shown. apps/receiver-linux/README.md says how to change that";

fn home_page(settings: &config::Settings, other_pages: bool) -> Option<String> {
    let url = &settings.home.url;
    (other_pages && !url.is_empty()).then(|| url.clone())
}

/// Whose weather to ask for. The board, the chart and a page of the owner's show none, and `home.weather = "off"`
/// promises that nobody is asked, the sky included.
fn weather_of(settings: &config::Settings, other_pages: bool) -> Option<Subject> {
    let home = &settings.home;
    let shows_it = home_page(settings, other_pages).is_none()
        && home.screen == "sky"
        && home.weather != config::HomeWeather::Off;
    shows_it.then(|| Subject::of(settings)).flatten()
}

struct Shown {
    url: String,
    until: Millis,
    /// Unix milliseconds.
    until_time: u64,
}

impl App {
    pub fn new(parts: Parts) -> Self {
        let settings = parts.settings.settings();
        let home = home_page(settings, parts.other_pages);
        let mut view = View::new(settings);
        if parts.layering == Layering::VideoAboveUi {
            view.video = "above";
        }
        let now = parts.started.elapsed().as_millis() as Millis;
        let mut weather = Watch::new(contrail_core::rng::Rng::system());
        weather.set(now, weather_of(settings, parts.other_pages));
        Self {
            weather,
            clocks: Clocks {
                own: now,
                wall: unix_time(),
            },
            director: Director::new(home),
            view,
            offer: parts.engine.offer(),
            prompt: None,
            waiting_for_code: Vec::new(),
            relay: parts.engine.relay_state(),
            status: parts.engine.status(now),
            cast: None,
            show: None,
            offered: None,
            input: false,
            input_at: None,
            reload_at: None,
            save_volume: None,
            tidy_at: None,
            addresses: engine::addresses(parts.address.port()),
            look_at: LOOK_EVERY,
            overlay: None,
            quit: false,
            parts,
        }
    }

    fn now(&self) -> Millis {
        self.parts.started.elapsed().as_millis() as Millis
    }

    /// Runs until the stage closes or `stop` completes.
    pub async fn run(mut self, mut inbox: Inbox, stop: impl Future<Output = ()>) {
        tokio::pin!(stop);
        self.choose_airplay_code();
        self.plan_reload();
        self.follow_up();
        while !self.quit {
            let wake = self
                .deadline()
                .map(|at| self.parts.started + Duration::from_millis(at));
            tokio::select! {
                () = &mut stop => break,
                Some(event) = inbox.wire.recv() => self.wire(event),
                Some(event) = inbox.media.recv() => self.media(event),
                Some(event) = inbox.stage.recv() => self.stage(event),
                Some(ask) = inbox.asks.recv() => self.ask(ask),
                Some(answer) = inbox.weather.recv() => {
                    self.weather.answer(self.now(), answer.round, answer.result);
                }
                Some(event) = inbox.airplay.recv() => self.airplay(event),
                () = sleep_until(wake) => self.tick(),
            }
            self.follow_up();
        }
        let now = self.now();
        self.parts.engine.shut_down(now);
        self.drain_engine();
        self.parts.player.stop();
        if let Some(airplay) = &mut self.parts.airplay {
            airplay.finish().await;
        }
        self.parts.wire.finish().await;
        (self.parts.control)(Order::Quit);
    }

    fn deadline(&self) -> Option<Millis> {
        let show = self.show.as_ref().map(|show| show.until);
        let code = self.input_at.map(|at| at + CODE_AFTER_INPUT);
        let volume = self.save_volume.map(|(at, _)| at);
        [
            self.parts.engine.deadline(),
            self.director.deadline(),
            self.weather.deadline(),
            Some(self.look_at),
            show,
            code,
            self.reload_at,
            volume,
            self.tidy_at,
            self.parts.airplay.as_ref().and_then(AirPlay::deadline),
        ]
        .into_iter()
        .flatten()
        .min()
    }

    fn tick(&mut self) {
        let now = self.now();
        let skipped = self.clocks.look(now, unix_time());
        self.parts.engine.set_wall_clock(now, self.clocks.wall);
        self.parts.engine.tick(now);
        self.director.tick(now);
        if now >= self.look_at {
            // The network may come up after the receiver, or give it another address.
            self.look_at = now + LOOK_EVERY;
            let addresses = engine::addresses(self.parts.address.port());
            if addresses != self.addresses {
                self.addresses.clone_from(&addresses);
                self.parts.engine.set_addresses(now, addresses);
                self.parts.engine.hurry(now);
                self.weather.try_again(now);
            }
        }
        if let Some(ahead) = skipped {
            self.parts.engine.hurry(now);
            self.weather.skipped(now, ahead);
        }
        if let Some(question) = self.weather.tick(now) {
            self.parts.forecasts.ask(question);
        }
        if self.show.as_ref().is_some_and(|show| now >= show.until) {
            self.end_show();
        }
        if self.input_at.is_some_and(|at| now >= at + CODE_AFTER_INPUT) {
            self.input_at = None;
        }
        if let Some((_, level)) = self.save_volume.take_if(|(at, _)| now >= *at)
            && let Err(error) = self
                .parts
                .settings
                .set(&[("volume", i64::from(level).into())])
        {
            tracing::warn!(%error, "the volume could not be saved");
        }
        if self.tidy_at.take_if(|at| now >= *at).is_some() && self.cast.is_none() {
            media::give_back_memory();
        }
        if self.reload_at.is_some_and(|at| now >= at) {
            if self.director.phase() == Phase::Home && self.show.is_none() {
                (self.parts.control)(Order::ReloadHome);
            }
            self.plan_reload();
        }
    }

    fn plan_reload(&mut self) {
        let home = &self.parts.settings.settings().home;
        let every = Millis::from(home.refresh_sec) * 1000;
        self.reload_at = (every > 0 && !home.url.is_empty()).then(|| self.now() + every);
    }

    /// After every event: does what the engine and the director want, then tells
    /// everyone who shows something.
    fn follow_up(&mut self) {
        self.drain_engine();
        // Under a page nobody sees what comes and goes, so there is no black to wait for.
        while self.is_covered() && self.director.deadline().is_some() {
            let now = self.now();
            self.director.page_shows(self.director.phase().wants(), now);
        }
        for order in self.director.take_orders() {
            let off = order == Order::Video(false);
            (self.parts.control)(order);
            if off {
                self.parts.player.forget_last();
                if self.cast.is_none() {
                    self.parts.player.stop();
                }
            }
        }
        self.settle_airplay();
        self.publish();
    }

    fn drain_engine(&mut self) {
        while let Some(output) = self.parts.engine.poll() {
            match output {
                ReceiverOutput::Open { socket, url } => self.parts.wire.open(socket, url),
                ReceiverOutput::Send { socket, frame } => {
                    if !self.parts.wire.send(socket, frame) {
                        let now = self.now();
                        self.parts.engine.closed(now, socket, None);
                    }
                }
                ReceiverOutput::Close { socket, code } => self.parts.wire.close(socket, code),
                ReceiverOutput::Http(request) => self.parts.wire.http(request),
                ReceiverOutput::Store(bytes) => {
                    if let Err(error) = self.parts.state.save_engine(&bytes) {
                        tracing::error!(%error, "paired devices could not be saved");
                    }
                }
                ReceiverOutput::Event(event) => self.engine(event),
            }
        }
    }

    // ---------------------------------------------------------------- the engine

    fn engine(&mut self, event: ReceiverEvent) {
        let now = self.now();
        match event {
            ReceiverEvent::Relay(state) => {
                tracing::info!(?state, "relay");
                self.relay = state;
            }
            ReceiverEvent::Offer(offer) => {
                self.offer = offer;
                if let Some(nearby) = &mut self.parts.nearby {
                    nearby.advertise(&self.parts.engine.advertisement());
                }
                if !self.waiting_for_code.is_empty() {
                    let status = self.describe();
                    for reply in std::mem::take(&mut self.waiting_for_code) {
                        let _ = reply.send(Ok(status.clone()));
                    }
                }
            }
            ReceiverEvent::Prompt(prompt) => {
                tracing::info!(name = %prompt.name, "someone new wants to cast");
                self.prompt = Some(prompt);
            }
            ReceiverEvent::PromptClosed { id } => {
                self.prompt.take_if(|prompt| prompt.id == id);
            }
            ReceiverEvent::Player(order) => self.play(order, now),
            ReceiverEvent::Status(status) => self.status = status,
            ReceiverEvent::IceServers(servers) => {
                if let Some((offer, candidates)) = self.offered.take() {
                    let servers = servers.servers.into_iter().map(|server| media::IceServer {
                        urls: server.urls,
                        username: server.username,
                        credential: server.credential,
                    });
                    self.parts
                        .player
                        .offer(offer.generation, &offer.sdp, servers.collect());
                    for candidate in candidates {
                        self.remote_candidate(&candidate);
                    }
                }
            }
            ReceiverEvent::Devices | ReceiverEvent::Token(_) => {}
        }
    }

    fn play(&mut self, order: PlayerOrder, now: Millis) {
        let player = self.parts.player.clone();
        match order {
            PlayerOrder::Open {
                mode,
                owner,
                owner_name,
                title,
                ..
            } => {
                tracing::info!(by = %owner_name, mode = mode.as_str(), "a cast begins");
                self.offered = None;
                // Nobody but this display has its own ID, and AirPlay shows something already.
                let is_airplay = owner == *self.parts.engine.id();
                if !is_airplay {
                    player.next();
                    if !self.director.video_on() {
                        player.forget_last();
                    }
                }
                self.cast = Some(Cast {
                    is_airplay,
                    by: owner_name,
                    title,
                    load: None,
                    sound_only: false,
                    failed: None,
                    state: PlayState::Loading,
                    progress: Progress::default(),
                });
                self.director.cast_started(now);
            }
            PlayerOrder::Load(order) => self.load(order, now),
            PlayerOrder::Play => player.play(),
            PlayerOrder::Pause => player.pause(),
            PlayerOrder::Seek { position } => player.seek(position),
            PlayerOrder::Volume(volume) => {
                player.set_volume(Volume {
                    level: volume.level,
                    muted: volume.muted,
                });
                self.save_volume = Some((now + SAVE_VOLUME_AFTER, volume.level));
            }
            PlayerOrder::RtcOffer(offer) => {
                // A mirror that has failed begins again with another offer.
                if self.parts.engine.status(now).error.is_none()
                    && let Some(cast) = &mut self.cast
                {
                    cast.failed = None;
                }
                self.offered = Some((offer, Vec::new()));
                self.parts.engine.fetch_ice_servers(now);
            }
            PlayerOrder::RtcIce(candidate) => match &mut self.offered {
                Some((_, waiting)) => waiting.push(candidate),
                None => self.remote_candidate(&candidate),
            },
            PlayerOrder::Halt { code } => {
                tracing::warn!(?code, "the cast failed");
                player.stop();
                if let Some(cast) = &mut self.cast {
                    cast.fail(code);
                }
                self.director.picture_gone(now);
            }
            PlayerOrder::Close { reason, .. } => {
                tracing::info!(?reason, "the cast is over");
                let last = self.cast.take();
                self.offered = None;
                self.tidy_at = Some(now + TIDY_AFTER);
                self.director.cast_ended(now);
                if last.is_some_and(|cast| cast.is_airplay)
                    && let Some(airplay) = &mut self.parts.airplay
                {
                    // The program runs once for each cast.
                    airplay.stop();
                }
                // The last picture stays until the page covers it. The sound does not.
                if self.director.video_on() {
                    player.pause()
                } else {
                    player.stop()
                }
            }
        }
    }

    fn load(&mut self, order: LoadOrder, now: Millis) {
        let Some(cast) = &mut self.cast else { return };
        let still = order.is_image();
        if cast.load.is_some() {
            self.director.picture_gone(now);
        }
        cast.load = Some(order.load);
        cast.title = order.title.or(cast.title.take());
        cast.sound_only = false;
        cast.failed = None;
        cast.state = PlayState::Loading;
        cast.progress = Progress {
            live: false,
            seekable: !still,
            ..Progress::default()
        };
        let source = match order.source {
            MediaSource::Url(url) => Source::Url(url),
            MediaSource::File { id, name, size } => Source::File {
                id,
                name,
                size,
                mime: order.mime,
            },
        };
        self.parts.player.load(LoadRequest {
            source,
            start_at: order.start_at,
            paused: order.paused,
            still,
        });
    }

    fn remote_candidate(&self, candidate: &RtcIce) {
        let mline = candidate
            .mline
            .and_then(|mline| u32::try_from(mline).ok())
            .unwrap_or_default();
        self.parts
            .player
            .remote_candidate(candidate.generation, &candidate.candidate, mline);
    }

    // ---------------------------------------------------------------- the player

    fn media(&mut self, RunEvent { run, event }: RunEvent) {
        if !self.parts.player.is_current(run) {
            return;
        }
        let now = self.now();
        if self.parts.player.is_watched(run) {
            match event {
                MediaEvent::FirstFrame => self.airplay_casts(),
                // The program has ended before anybody came.
                MediaEvent::Ended if self.cast.is_none() && !self.director.video_on() => {
                    self.parts.player.stop();
                }
                MediaEvent::Ended => self.parts.engine.other_cast_over(now),
                _ => {}
            }
            return;
        }
        let engine = &mut self.parts.engine;
        match event {
            MediaEvent::Answer { generation, sdp } => engine.rtc_answer(now, generation, sdp),
            MediaEvent::Candidate {
                generation,
                candidate,
                mline,
            } => engine.rtc_ice(now, generation, candidate, None, Some(u64::from(mline))),
            MediaEvent::Connected(up) => engine.rtc_connected(now, up),
            MediaEvent::Data => engine.player_data(now),
            MediaEvent::FirstFrame => self.director.picture_ready(now),
            MediaEvent::NoPicture => {
                if let Some(cast) = &mut self.cast {
                    cast.sound_only = true;
                }
                self.director.sound_only(now);
            }
            MediaEvent::State(state) => {
                if let Some(cast) = &mut self.cast {
                    cast.state = state;
                }
                self.report(match state {
                    PlayState::Loading => PlayerState::Loading,
                    PlayState::Buffering => PlayerState::Buffering,
                    PlayState::Playing => PlayerState::Playing,
                    PlayState::Paused => PlayerState::Paused,
                });
            }
            MediaEvent::Progress(progress) => {
                let Some(cast) = &mut self.cast else { return };
                cast.progress = progress;
                match cast.state {
                    PlayState::Playing => self.report(PlayerState::Playing),
                    PlayState::Paused => self.report(PlayerState::Paused),
                    PlayState::Loading | PlayState::Buffering => {}
                }
            }
            MediaEvent::Ended => self.report(PlayerState::Ended),
            MediaEvent::Failed(failure) => {
                tracing::warn!(kind = ?failure.kind, detail = %failure.detail, "the player gave up");
                let code = match failure.kind {
                    FailureKind::Load => ErrorCode::LoadFailed,
                    FailureKind::Format => ErrorCode::Format,
                    FailureKind::Drm => ErrorCode::Drm,
                    FailureKind::Connection => ErrorCode::RtcFailed,
                };
                if let Some(cast) = &mut self.cast {
                    cast.fail(code.clone());
                }
                self.director.picture_gone(now);
                self.report(PlayerState::Error {
                    code,
                    message: plain_reason(failure.kind).to_owned(),
                });
            }
        }
    }

    fn report(&mut self, state: PlayerState) {
        let Some(cast) = &self.cast else { return };
        let Progress {
            position,
            duration,
            live,
            seekable,
        } = cast.progress;
        let update = PlayerUpdate {
            load: cast.load,
            state,
            position: Some(position),
            duration,
            live: Some(live),
            seekable: Some(seekable),
        };
        let now = self.now();
        self.parts.engine.player(now, update);
    }

    // ---------------------------------------------------------------- AirPlay

    fn airplay(&mut self, event: airplay::Event) {
        let now = self.now();
        let Some(airplay) = &mut self.parts.airplay else {
            return;
        };
        match airplay.event(now, event) {
            Some(What::Ready(socket)) => {
                if let Err(error) = self.parts.player.watch(&socket) {
                    airplay.fail(now, format!("{error:#}"));
                }
            }
            Some(What::Left | What::Gone(_)) => self.parts.engine.other_cast_over(now),
            None => {}
        }
    }

    /// Its first picture is there.
    fn airplay_casts(&mut self) {
        let now = self.now();
        let Some(airplay) = &mut self.parts.airplay else {
            return;
        };
        if airplay.is_ready() && self.parts.engine.other_cast(now, airplay::NAME) {
            airplay.casts();
            self.drain_engine();
            self.director.picture_ready(now);
        }
    }

    /// The display is AirPlay's while nobody else casts and nothing of a cast is left.
    fn settle_airplay(&mut self) {
        let now = self.now();
        let is_free = match &self.cast {
            Some(cast) => cast.is_airplay,
            None => self.director.phase() == Phase::Home && !self.director.video_on(),
        };
        if let Some(airplay) = &mut self.parts.airplay {
            airplay.settle(now, self.parts.settings.settings(), is_free);
        }
    }

    /// Before anybody has said whether AirPlay asks for a code, it does.
    fn choose_airplay_code(&mut self) {
        let settings = &self.parts.settings.settings().airplay;
        if !settings.enabled || settings.code.is_some() {
            return;
        }
        let mut rng = contrail_core::rng::Rng::system();
        let code: String = (0..4)
            .map(|_| char::from(rng.pick(b"0123456789")))
            .collect();
        if let Err(error) = self.parts.settings.set(&[("airplay.code", code.into())]) {
            tracing::warn!(%error, "the code for AirPlay could not be saved");
        }
    }

    // ---------------------------------------------------------------- the display

    fn stage(&mut self, event: StageEvent) {
        let now = self.now();
        match event {
            StageEvent::Input => {
                self.parts.engine.input();
                self.input = true;
                self.input_at = Some(now);
            }
            StageEvent::Answer {
                id,
                allow,
                remember,
            } => self.answer_here(&id, allow, remember),
            StageEvent::Shown(what) => self.director.page_shows(what, now),
            StageEvent::HomePage { loaded } => self.director.home_page(loaded),
            StageEvent::Closed => self.quit = true,
        }
    }

    /// With a key or a touch on the display. That was for the question, and calls up no code.
    fn answer_here(&mut self, id: &str, allow: bool, remember: bool) {
        if self.answer(id, allow, Some(remember)) {
            self.input_at = None;
        }
    }

    fn answer(&mut self, id: &str, allow: bool, remember: Option<bool>) -> bool {
        let now = self.now();
        id.parse()
            .is_ok_and(|id| self.parts.engine.answer(now, id, allow, remember))
    }

    fn end_show(&mut self) {
        if self.show.take().is_some() {
            let now = self.now();
            self.parts.engine.cover(now, false);
            self.director.set_show(None);
        }
    }

    // ---------------------------------------------------------------- requests

    fn wire(&mut self, event: WireEvent) {
        let now = self.now();
        let engine = &mut self.parts.engine;
        match event {
            WireEvent::Opened(socket) => engine.opened(now, socket),
            WireEvent::Frame(socket, frame) => engine.frame(now, socket, frame),
            WireEvent::Closed(socket, code) => engine.closed(now, socket, code),
            WireEvent::Http(id, response) => engine.http_done(now, id, response),
        }
    }

    fn ask(&mut self, ask: Ask) {
        let now = self.now();
        match ask {
            Ask::Direct(socket) => {
                let id = self.parts.engine.accept_direct(now);
                self.parts.wire.adopt(id, *socket);
            }
            Ask::Ui(UiAction::Shown { what }) => self.director.page_shows(what, now),
            Ask::Ui(UiAction::Approve {
                id,
                allow,
                remember,
            }) => self.answer_here(&id, allow, remember),
            // The answer comes from elsewhere, and nothing here waits for it.
            Ask::Api(Call::Places(name), reply) => self.find(name, reply),
            // The relay has a say in the new code, so the answer comes with the offer.
            Ask::Api(Call::RotateCode, reply) => {
                self.waiting_for_code.push(reply);
                self.parts.engine.rotate(now);
                self.follow_up();
            }
            Ask::Api(call, reply) => {
                let result = self.call(call);
                // The answer describes what the change did, so its effects come first.
                self.follow_up();
                let answer = result.map(|special| special.unwrap_or_else(|| self.describe()));
                let _ = reply.send(answer);
            }
        }
    }

    /// The towns of a name, for the settings page to choose from.
    fn find(&mut self, name: String, reply: oneshot::Sender<Result<Value, ApiError>>) {
        if let Some(place) = weather::coordinates(&name) {
            let _ = reply.send(Ok(json!({ "places": [place] })));
            return;
        }
        let lookup = self.parts.settings.settings().weather.lookup.clone();
        self.parts.forecasts.find(lookup, name, |found| {
            let _ = reply.send(match found {
                Ok(places) => Ok(json!({ "places": places })),
                Err(failure) => Err(ApiError::no_answer(format!(
                    "towns cannot be looked up now: the service {}",
                    failure.words()
                ))),
            });
        });
    }

    /// After a change of the place, the unit, the weather service or what the home screen shows.
    fn weather_changed(&mut self) {
        let subject = weather_of(self.parts.settings.settings(), self.parts.other_pages);
        self.weather.set(self.now(), subject);
    }

    /// Carries out a request. `None` means "answer with the status".
    fn call(&mut self, call: Call) -> Result<Option<Value>, ApiError> {
        let now = self.now();
        match call {
            Call::Status | Call::RotateCode | Call::Places(_) => {}
            Call::Display(change) => {
                let name = change.name.map(|name| name.trim().to_owned());
                let mut changes: Vec<(&str, toml_edit::Value)> = Vec::new();
                changes.extend(name.as_deref().map(|name| ("name", name.into())));
                changes.extend(
                    change
                        .volume
                        .map(|level| ("volume", i64::from(level).into())),
                );
                self.change(&changes)?;
                if let Some(name) = name {
                    self.renamed(now, &name);
                }
                if let Some(level) = change.volume {
                    self.save_volume = None;
                    let muted = self.status.volume.muted;
                    self.parts.player.set_volume(Volume { level, muted });
                    self.parts
                        .engine
                        .volume_changed(now, contrail_core::message::Volume { level, muted });
                    // The engine tells everyone a moment later, and the answer is now.
                    self.status = self.parts.engine.status(now);
                }
            }
            Call::Home(change) => {
                let mut changes: Vec<(&str, toml_edit::Value)> = Vec::new();
                if let Some(url) = change.url {
                    changes.push(("home.url", url.unwrap_or_default().into()));
                }
                changes.extend(
                    change
                        .refresh_sec
                        .map(|seconds| ("home.refresh_sec", i64::from(seconds).into())),
                );
                changes.extend(change.screen.map(|screen| ("home.screen", screen.into())));
                changes.extend(
                    change
                        .clock
                        .map(|clock| ("home.clock", word(&clock).into())),
                );
                changes.extend(change.show_name.map(|on| ("home.show_name", on.into())));
                changes.extend(change.show_clock.map(|on| ("home.show_clock", on.into())));
                changes.extend(change.show_date.map(|on| ("home.show_date", on.into())));
                changes.extend(
                    change
                        .weather
                        .map(|weather| ("home.weather", word(&weather).into())),
                );
                changes.extend(change.card.map(|card| ("home.card", word(&card).into())));
                changes.extend(change.view.map(|view| ("home.view", word(&view).into())));
                self.change(&changes)?;
                let settings = self.parts.settings.settings();
                self.director
                    .set_home(home_page(settings, self.parts.other_pages));
                self.plan_reload();
                self.weather_changed();
            }
            Call::Show { seconds: 0, .. } => self.end_show(),
            Call::Show { url, seconds } => {
                if !config::is_web_address(&url) {
                    return Err(ApiError::bad_request("url starts with http:// or https://"));
                }
                if !self.parts.other_pages {
                    return Err(ApiError::not_supported(NO_OTHER_PAGES));
                }
                let length = seconds * 1000;
                self.show = Some(Shown {
                    url: url.clone(),
                    until: now + length,
                    until_time: unix_time() + length,
                });
                self.parts.engine.cover(now, true);
                self.director.set_show(Some(url));
            }
            Call::EndSession => self.parts.engine.end_session(now),
            Call::Policy(change) => {
                let mut changes: Vec<(&str, toml_edit::Value)> = Vec::new();
                changes.extend(
                    change
                        .approval
                        .map(|approval| ("policy.approval", word(&approval).into())),
                );
                changes.extend(
                    change
                        .rotate_code
                        .map(|on| ("policy.rotate_code", on.into())),
                );
                changes.extend(change.remember.map(|on| ("policy.remember", on.into())));
                changes.extend(
                    change
                        .approval_method
                        .map(|method| ("policy.approval_method", word(&method).into())),
                );
                self.change(&changes)?;
                let policy = engine::policy(&self.parts.settings.settings().policy);
                self.parts.engine.set_policy(now, policy);
            }
            Call::Overlay(change) => {
                let mut changes: Vec<(&str, toml_edit::Value)> = Vec::new();
                changes.extend(change.qr.map(|on| ("overlay.qr", on.into())));
                changes.extend(
                    change
                        .corner
                        .map(|corner| ("overlay.corner", word(&corner).into())),
                );
                changes.extend(change.size.map(|size| ("overlay.size", word(&size).into())));
                changes.extend(
                    change
                        .during_cast
                        .map(|on| ("overlay.during_cast", on.into())),
                );
                self.change(&changes)?;
            }
            Call::Approve {
                id,
                allow,
                remember,
            } => {
                if !self.answer(&id, allow, remember) {
                    return Err(ApiError::not_found("nobody is asking under this id"));
                }
            }
            Call::Devices => {
                let devices = self.parts.engine.devices().into_iter().map(|device| {
                    json!({
                        "id": device.id.as_str(),
                        "name": device.name,
                        "kind": device.kind.as_str(),
                        "pairedAt": device.paired_at,
                        "lastSeenAt": device.last_seen_at,
                        "connected": device.connected,
                    })
                });
                return Ok(Some(json!({ "devices": devices.collect::<Vec<_>>() })));
            }
            Call::Place(change) => {
                let place = change
                    .map(|place| {
                        let country = place.country.as_deref().filter(|code| !code.is_empty());
                        if country.is_some_and(|code| !config::is_country(code)) {
                            return Err(ApiError::bad_request(
                                "country is two letters, such as US",
                            ));
                        }
                        Place::new(&place.name, place.lat.value(), place.lon.value(), country)
                            .ok_or_else(|| ApiError::bad_request("lat goes from -90 to 90"))
                    })
                    .transpose()?;
                self.parts
                    .settings
                    .set_place(place.as_ref())
                    .map_err(|error| ApiError::bad_request(error.to_string()))?;
                self.weather_changed();
            }
            Call::Weather(change) => {
                let mut changes: Vec<(&str, toml_edit::Value)> = Vec::new();
                changes.extend(change.unit.map(|unit| ("weather.unit", word(&unit).into())));
                changes.extend(change.service.map(|url| ("weather.service", url.into())));
                changes.extend(change.lookup.map(|url| ("weather.lookup", url.into())));
                self.change(&changes)?;
                self.weather_changed();
            }
            Call::AirPlay(change) => {
                let mut changes: Vec<(&str, toml_edit::Value)> = Vec::new();
                changes.extend(change.enabled.map(|on| ("airplay.enabled", on.into())));
                changes.extend(change.code.map(|code| ("airplay.code", code.into())));
                let Some(airplay) = &mut self.parts.airplay else {
                    return Err(ApiError::not_supported("this display has no AirPlay"));
                };
                self.parts
                    .settings
                    .set(&changes)
                    .map_err(|error| ApiError::bad_request(error.to_string()))?;
                // Also ends what is on now. Whoever has just cast has to know the new code.
                airplay.stop();
                self.parts.engine.other_cast_over(now);
                self.choose_airplay_code();
            }
            Call::Forget(id) => {
                let known =
                    DeviceId::parse(&id).is_ok_and(|id| self.parts.engine.forget_device(now, &id));
                if !known {
                    return Err(ApiError::not_found(
                        "this display does not know that device",
                    ));
                }
            }
        }
        Ok(None)
    }

    /// Everyone who shows the name hears of the new one.
    fn renamed(&mut self, now: Millis, name: &str) {
        self.parts.engine.set_name(now, name);
        if let Some(nearby) = &mut self.parts.nearby {
            nearby.advertise(&self.parts.engine.advertisement());
        }
        // It is in the AirPlay list under its name as well, and starts again with the new one.
        if self.cast.is_none()
            && let Some(airplay) = &mut self.parts.airplay
        {
            airplay.stop();
        }
    }

    fn change(&mut self, changes: &[(&str, toml_edit::Value)]) -> Result<(), ApiError> {
        self.parts
            .settings
            .set(changes)
            .map_err(|error| ApiError::bad_request(error.to_string()))
    }

    /// The status of `spec/openapi/receiver.yaml`.
    fn describe(&self) -> Value {
        let settings = self.parts.settings.settings();
        let showing = match (&self.show, self.director.phase()) {
            (Some(_), _) => "show",
            (None, Phase::Home) if self.cast.is_none() => "home",
            _ => "cast",
        };
        json!({
            "id": self.parts.engine.id().as_str(),
            "name": settings.name,
            "version": env!("CARGO_PKG_VERSION"),
            "showing": showing,
            "relay": {
                "host": (!settings.relay.is_empty()).then_some(&settings.relay),
                "online": self.relay == RelayState::Online,
            },
            "pairing": {
                "code": self.offer.code.as_ref().map(|code| format!("{}{}", code.public_half(), code.secret_half())),
                "url": self.offer.url,
            },
            // Senders count on from the last one they were told. Whoever asks here cannot.
            "cast": to_json(&Body::Status(self.parts.engine.status(self.now())).to_map()),
            "approval": self.prompt.as_ref().map(|prompt| json!({
                "id": prompt.id.to_string(),
                "name": prompt.name,
                "kind": prompt.kind.as_str(),
                "method": prompt.method.as_str(),
                "number": prompt.number,
                "expiresAt": self.unix(prompt.expires_at),
            })),
            "show": self.show.as_ref().map(|show| json!({ "url": show.url, "until": show.until_time })),
            "home": {
                "url": (!settings.home.url.is_empty()).then_some(&settings.home.url),
                "refreshSec": settings.home.refresh_sec,
                "problem": self.director.home_failed().then_some("not_loaded"),
                "screen": settings.home.screen,
                "clock": settings.home.clock,
                "showName": settings.home.show_name,
                "showClock": settings.home.show_clock,
                "showDate": settings.home.show_date,
                "weather": settings.home.weather,
                "card": settings.home.card,
                "view": settings.home.view,
            },
            "homeScreens": HOME_SCREENS,
            "place": settings.place(),
            "weather": {
                "unit": settings.weather.unit,
                "asks": self.weather.asks(),
                "now": self.weather.now(self.now()),
                "problem": self.weather.problem(),
            },
            "lite": self.view.lite,
            "policy": {
                "approval": settings.policy.approval,
                "rotateCode": settings.policy.rotate_code,
                "remember": settings.policy.remember,
                "approvalMethod": settings.policy.approval_method,
            },
            "overlay": {
                "qr": settings.overlay.qr,
                "corner": settings.overlay.corner,
                "size": settings.overlay.size,
                "duringCast": settings.overlay.during_cast,
            },
            "airplay": self.parts.airplay.as_ref().map(|airplay| json!({
                "enabled": settings.airplay.enabled,
                "code": settings.airplay.code,
                "state": airplay.state(&settings.airplay),
                "problem": airplay.problem(),
            })),
            "address": self.parts.address.to_string(),
        })
    }

    /// Unix time for a moment on the engine's clock.
    fn unix(&self, at: Millis) -> u64 {
        (unix_time() + at).saturating_sub(self.now())
    }

    // ---------------------------------------------------------------- what people see

    /// Whether a page from the local API lies over the cast and under our own page.
    fn is_covered(&self) -> bool {
        self.show.is_some() && self.parts.layering == Layering::VideoBelowUi
    }

    fn publish(&mut self) {
        // Our page must not draw the black of a cast over the one from the local API, so
        // it is told that nothing is on. The kiosk has them the other way round.
        let phase = if self.is_covered() {
            Phase::Home
        } else {
            self.director.phase()
        };
        if phase == Phase::Live && self.view.phase != phase.name() {
            // Only a press during the cast calls up the code, and not one from before.
            self.input_at = None;
        }
        let settings = self.parts.settings.settings();
        let over_a_page = self.director.over_a_page();
        let while_casting =
            phase == Phase::Live && (settings.overlay.during_cast || self.input_at.is_some());
        let overlay = view::Corners {
            show: settings.overlay.qr && (over_a_page && phase == Phase::Home || while_casting),
            corner: settings.overlay.corner,
            size: settings.overlay.size,
        };
        let view = View {
            phase: phase.name(),
            layer: if over_a_page {
                Layer::Overlay
            } else {
                Layer::Full
            },
            pairing: self.pairing(),
            overlay,
            cast: self.cast.as_ref().map(|cast| view::Cast {
                mode: self
                    .status
                    .session
                    .as_ref()
                    .map(|session| session.mode.as_str().to_owned())
                    .unwrap_or_default(),
                title: cast.title.clone(),
                by: cast.by.clone(),
                state: self.status.state.as_str().to_owned(),
                sound: cast.sound_only,
            }),
            approval: self.prompt.as_ref().map(|prompt| view::Approval {
                id: prompt.id.to_string(),
                name: prompt.name.clone(),
                kind: prompt.kind.as_str().to_owned(),
                method: prompt.method.as_str(),
                number: prompt.number.clone(),
                // To the second, or every look at the clock would be a change.
                expires_at: self.unix(prompt.expires_at) / 1000 * 1000,
                waiting: prompt.waiting,
            }),
            notice: self.notice(),
            name: settings.name.clone(),
            // What a setting decides is read from the settings here. Written into
            // `self.view` by whoever changed it, it would look like no change below,
            // and the page would not hear of it.
            screen: settings.home.screen.clone(),
            input: self.input,
            clock: settings.home.clock.into(),
            show: (&settings.home).into(),
            place: view::Place::of(settings),
            weather: self.weather.now(self.now()).cloned(),
            ..self.view.clone()
        };
        if view != self.view {
            self.view = view;
            if let Ok(json) = serde_json::to_string(&self.view) {
                self.parts.ui.send_replace(json.into());
            }
        }
        let overlay = self.stage_overlay(phase);
        if self.overlay.as_ref() != Some(&overlay) {
            self.overlay = Some(overlay.clone());
            (self.parts.control)(Order::Overlay(Box::new(overlay)));
        }
    }

    fn pairing(&self) -> view::Pairing {
        let Offer {
            code,
            site,
            url,
            problem,
        } = &self.offer;
        let problem = problem.map(|problem| match problem {
            OfferProblem::Connecting => Problem::Connecting,
            OfferProblem::Offline => Problem::Offline,
            OfferProblem::Locked => Problem::Locked,
        });
        // A code that only works for apps nearby would send everyone else to a page
        // that cannot find it.
        let usable = !matches!(problem, Some(Problem::Connecting | Problem::Offline));
        let same = self.view.pairing.url == *url && self.view.pairing.qr.is_some();
        view::Pairing {
            code: code
                .as_ref()
                .filter(|_| usable)
                .map(|code| [code.public_half().to_owned(), code.secret_half().to_owned()]),
            site: site.clone(),
            url: url.clone().filter(|_| usable),
            qr: if !usable {
                None
            } else if same {
                self.view.pairing.qr.clone()
            } else {
                url.as_deref().and_then(Qr::new)
            },
            problem,
        }
    }

    fn notice(&self) -> Option<view::Notice> {
        let problem = |text: &str| {
            Some(view::Notice {
                tone: "problem",
                text: text.to_owned(),
            })
        };
        if let Some(code) = self.cast.as_ref().and_then(|cast| cast.failed.as_ref()) {
            return problem(match code {
                ErrorCode::Drm => "This video is protected and can’t be cast.",
                ErrorCode::Format => "This display can’t play that format.",
                ErrorCode::RtcFailed => "The connection to the other device was lost.",
                _ => "This could not be loaded. Check the link and try again.",
            });
        }
        match self.relay {
            RelayState::Replaced => problem(
                "This display is a copy of another one, and only one of them can work. The installation guide says how to make it a display of its own.",
            ),
            RelayState::Refused(_) => {
                problem("The server refused this display. Check the relay setting.")
            }
            _ if !self.parts.other_pages && !self.parts.settings.settings().home.url.is_empty() => {
                problem(
                    "Your own page can’t be shown on this computer yet. The receiver’s README says why.",
                )
            }
            _ if self.director.home_failed() => {
                problem("Your own page did not load. Trying again.")
            }
            _ => None,
        }
    }

    fn stage_overlay(&self, phase: Phase) -> stage::Overlay {
        let View {
            pairing,
            overlay,
            approval,
            notice,
            cast,
            input,
            ..
        } = &self.view;
        stage::Overlay {
            phase,
            // The prompt would lie over half of it.
            corner: (overlay.show
                && approval.is_none()
                && (pairing.qr.is_some() || pairing.code.is_some()))
            .then(|| stage::CornerCode {
                code: pairing.code.clone(),
                site: pairing.site.clone(),
                qr: pairing.qr.as_ref().map(|qr| qr.rows.clone()),
                corner: overlay.corner,
                size: overlay.size,
            }),
            approval: approval.as_ref().map(|approval| stage::Prompt {
                id: approval.id.clone(),
                name: approval.name.clone(),
                ask: match (
                    &approval.number,
                    self.prompt.as_ref().map(|prompt| prompt.method),
                ) {
                    (Some(number), Some(ApprovalMethod::Number)) => {
                        stage::Ask::Number(number.clone())
                    }
                    _ => stage::Ask::Buttons,
                },
                expires_at: approval.expires_at,
                waiting: u32::try_from(approval.waiting).unwrap_or(u32::MAX),
            }),
            notice: notice.as_ref().map(|notice| stage::Notice {
                problem: notice.tone == "problem",
                text: notice.text.clone(),
            }),
            by: cast.as_ref().map(|cast| {
                if cast.sound {
                    cast.title.clone().unwrap_or_else(|| cast.by.clone())
                } else {
                    cast.by.clone()
                }
            }),
            input: *input,
        }
    }
}

/// For the sender's log. The app there has its own words for people.
fn plain_reason(kind: FailureKind) -> &'static str {
    match kind {
        FailureKind::Load => "the media could not be fetched",
        FailureKind::Format => "the media could not be decoded",
        FailureKind::Drm => "the media is protected",
        FailureKind::Connection => "the media connection was lost",
    }
}

/// A setting's name in the settings file.
fn word(value: &impl serde::Serialize) -> String {
    serde_json::to_value(value)
        .ok()
        .and_then(|value| value.as_str().map(str::to_owned))
        .unwrap_or_default()
}

fn to_json(map: &Map) -> Value {
    fn one(value: &Cbor) -> Value {
        match value {
            Cbor::Uint(number) => (*number).into(),
            Cbor::Bool(flag) => (*flag).into(),
            Cbor::Text(text) => text.as_str().into(),
            Cbor::Array(items) => items.iter().map(one).collect(),
            Cbor::Map(map) => to_json(map),
            _ => Value::Null,
        }
    }
    let fields: HashMap<&str, Value> = map.iter().map(|(key, value)| (key, one(value))).collect();
    json!(fields)
}

fn unix_time() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

async fn sleep_until(at: Option<Instant>) {
    match at {
        Some(at) => tokio::time::sleep_until(at.into()).await,
        None => std::future::pending().await,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{Card, Clock, Degrees, HomeWeather, Outlook, UnitChoice};
    use crate::weather::tests::{CHICAGO, Fake, Mood, TOWNS};
    use crate::web::{DisplayChange, HomeChange, PlaceChange, WeatherChange};
    use contrail_core::{ids::SessionId, message::Mode};
    use std::path::PathBuf;

    /// A receiver without a display, and what its page would be told.
    struct Display {
        asks: mpsc::UnboundedSender<Ask>,
        ui: watch::Receiver<Arc<str>>,
        stop: oneshot::Sender<()>,
        running: tokio::task::JoinHandle<()>,
        config: PathBuf,
        _folder: tempfile::TempDir,
    }

    /// The same before it runs.
    struct Waiting {
        app: App,
        inbox: Inbox,
        asks: mpsc::UnboundedSender<Ask>,
        folder: tempfile::TempDir,
    }

    impl Waiting {
        async fn new(settings: &str) -> Self {
            gst::init().unwrap();
            let folder = tempfile::tempdir().unwrap();
            let config = folder.path().join("receiver.toml");
            std::fs::write(&config, format!("relay = \"\"\n{settings}")).unwrap();
            let settings = Store::open(&config).unwrap();
            let chosen = settings.settings().clone();

            let (events, stage_events) = mpsc::unbounded_channel();
            let (ready, started) = oneshot::channel();
            std::thread::spawn(move || {
                stage::headless::run(stage::StageOptions {
                    ui_url: String::new(),
                    fullscreen: false,
                    events,
                    ready: Box::new(move |started| {
                        let _ = ready.send(started);
                    }),
                })
            });
            let started = started.await.unwrap();
            let decoders = media::Decoders::default();
            let (media_events, media_inbox) = mpsc::unbounded_channel();
            let volume = Volume {
                level: chosen.volume,
                muted: false,
            };
            let player = Player::new(
                started.output.clone(),
                decoders.clone(),
                volume,
                media_events,
            );
            let engine = Receiver::new(
                contrail_core::identity::Identity::generate(),
                engine::profile(&chosen.name, &decoders, started.size),
                engine::settings(&chosen, Vec::new()).unwrap(),
                None,
                0,
                unix_time(),
            )
            .unwrap();
            // A relay at home needs no certificates of the machine that runs the test.
            let (wire, wire_inbox) = Wire::new(Some("localhost"), None).unwrap();
            let (answers, weather_inbox) = mpsc::unbounded_channel();
            let (asks, asks_inbox) = mpsc::unbounded_channel();
            let parts = Parts {
                engine,
                settings,
                state: StateFolder::open(&folder.path().join("state")).unwrap(),
                player: Arc::new(player),
                control: started.control,
                layering: started.layering,
                other_pages: started.other_pages,
                ui: watch::channel(Arc::from("{}")).0,
                wire,
                forecasts: weather::Service::new(answers, None),
                nearby: None,
                airplay: None,
                address: "127.0.0.1:27272".parse().unwrap(),
                started: Instant::now(),
            };
            let inbox = Inbox {
                asks: asks_inbox,
                media: media_inbox,
                stage: stage_events,
                wire: wire_inbox,
                weather: weather_inbox,
                airplay: mpsc::unbounded_channel().1,
            };
            Self {
                app: App::new(parts),
                inbox,
                asks,
                folder,
            }
        }
    }

    impl Display {
        async fn start(settings: &str) -> Self {
            let Waiting {
                app,
                inbox,
                asks,
                folder,
            } = Waiting::new(settings).await;
            let ui = app.parts.ui.subscribe();
            let (stop, stopped) = oneshot::channel::<()>();
            let running = tokio::spawn(app.run(inbox, async {
                let _ = stopped.await;
            }));
            Self {
                asks,
                ui,
                stop,
                running,
                config: folder.path().join("receiver.toml"),
                _folder: folder,
            }
        }

        /// A request to the local API, past the web server.
        async fn api(&self, call: Call) -> Result<Value, ApiError> {
            let (reply, answer) = oneshot::channel();
            self.asks.send(Ask::Api(call, reply)).ok().unwrap();
            answer.await.unwrap()
        }

        /// What the page is told, as soon as that is what the test waits for.
        async fn told(&mut self, what: &str, is_it: impl Fn(&Value) -> bool) -> Value {
            let waiting = async {
                loop {
                    let state: Value = serde_json::from_str(&self.ui.borrow_and_update()).unwrap();
                    if is_it(&state) {
                        return state;
                    }
                    self.ui.changed().await.unwrap();
                }
            };
            tokio::time::timeout(Duration::from_secs(5), waiting)
                .await
                .unwrap_or_else(|_| panic!("the page was never told {what}"))
        }

        async fn end(self) {
            let _ = self.stop.send(());
            self.running.await.unwrap();
        }
    }

    #[tokio::test]
    async fn a_cast_goes_by_the_first_thing_that_was_wrong_with_it() {
        let Waiting { mut app, .. } = Waiting::new("").await;
        let now = app.now();
        app.play(
            PlayerOrder::Open {
                sid: SessionId::parse("alice-01").unwrap(),
                mode: Mode::File,
                owner: DeviceId::parse("mfrggzdfmztwq2lknnwg").unwrap(),
                owner_name: "Alice".into(),
                title: None,
            },
            now,
        );
        let mut says = |code| {
            app.play(PlayerOrder::Halt { code }, now);
            app.notice().unwrap().text
        };
        let format = says(ErrorCode::Format);
        assert!(format.contains("can’t play that format"), "{format}");
        // Whoever sent it closes its side as soon as it hears that.
        assert_eq!(says(ErrorCode::RtcFailed), format);
    }

    #[test]
    fn the_clocks_tell_when_the_computer_has_slept() {
        let hour = 3_600_000;
        let mut clocks = Clocks {
            own: 0,
            wall: 1_000_000_000,
        };
        assert_eq!(clocks.look(5_000, 1_000_005_010), None);
        // On Linux the receiver's own clock has stood still.
        assert_eq!(clocks.look(6_000, 1_000_006_010 + hour), Some(hour));
        assert_eq!(clocks.look(11_000, 1_000_011_010 + hour), None);
        // On Windows it has not.
        let wall = 1_000_011_010 + 2 * hour;
        assert_eq!(clocks.look(11_000 + hour, wall), Some(0));
        // The clock on the wall was set back.
        assert_eq!(clocks.look(16_000 + hour, wall - hour), None);
        assert_eq!(clocks.wall, wall - hour);
    }

    #[tokio::test]
    async fn a_display_that_has_slept_connects_at_once() {
        let silent = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let is_called = async || {
            let called = tokio::time::timeout(Duration::from_millis(500), silent.accept());
            called.await.is_ok()
        };
        let Waiting { mut app, .. } = Waiting::new("").await;
        let relay = format!("http://{}", silent.local_addr().unwrap());
        let relay = contrail_core::address::RelayAddress::parse(&relay).unwrap();
        let now = app.now();
        app.parts.engine.set_relay(now, Some(relay));
        app.follow_up();
        assert!(is_called().await);

        // Five seconds go by without an answer, which is no reason to call again.
        app.parts.started -= Duration::from_secs(5);
        app.tick();
        app.follow_up();
        assert!(!is_called().await);
        // Then the computer sleeps for an hour.
        app.clocks.wall -= 3_600_000;
        app.tick();
        app.follow_up();
        assert!(is_called().await);
    }

    fn services(fake: &Fake) -> String {
        format!(
            "[weather]\nservice = \"{}\"\nlookup = \"{}\"\n",
            fake.url("/v1/forecast"),
            fake.url("/v1/search")
        )
    }

    #[tokio::test]
    async fn the_page_is_told_the_place_and_its_weather_once_the_owner_has_said() {
        let fake = Fake::start(Mood::Good(TOWNS)).await;
        let mut display = Display::start(&services(&fake)).await;

        // Told nothing, it knows nothing and asks nobody.
        let state = display
            .told("anything", |state| state["phase"] == "home")
            .await;
        assert!(state["place"].is_null() && state["weather"].is_null());
        assert_eq!(state["clock"], json!({}));
        assert!(state["lite"].is_boolean());
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert!(fake.heard().is_empty());

        // The owner looks a town up and takes the first.
        let found = display.api(Call::Places("Chicago".into())).await.unwrap();
        let first = &found["places"][0];
        assert_eq!(found["places"].as_array().unwrap().len(), 5);
        assert_eq!(
            (&first["name"], &first["region"]),
            (&json!("Chicago"), &json!("Illinois"))
        );
        let numbers = display
            .api(Call::Places("41.88, -87.63".into()))
            .await
            .unwrap();
        assert_eq!(
            numbers["places"],
            json!([{ "name": "", "lat": 41.88, "lon": -87.63 }])
        );
        assert_eq!(fake.heard().len(), 1, "numbers need no looking up");

        fake.be(Mood::Good(CHICAGO));
        let chicago = PlaceChange {
            name: "Chicago".into(),
            lat: Degrees::new(41.85003).unwrap(),
            lon: Degrees::new(-87.65005).unwrap(),
            country: Some("US".into()),
        };
        let status = display
            .api(Call::Place(Some(chicago.clone())))
            .await
            .unwrap();
        assert_eq!(
            status["place"],
            json!({ "name": "Chicago", "lat": 41.85, "lon": -87.65, "country": "US" })
        );
        let state = display
            .told("the weather", |state| !state["weather"].is_null())
            .await;
        assert_eq!(
            state["place"],
            json!({ "name": "Chicago", "lat": 41.85, "lon": -87.65 })
        );
        assert_eq!(
            (&state["weather"]["unit"], &state["weather"]["code"]),
            (&json!("F"), &json!(3))
        );
        assert!(fake.heard()[1].contains("latitude=41.85&longitude=-87.65&"));
        let status = display.api(Call::Status).await.unwrap();
        assert_eq!(status["weather"]["now"], state["weather"]);
        assert!(status["weather"]["problem"].is_null());

        // The unit and the clock change on the display at once, and nobody is asked.
        let celsius = WeatherChange {
            unit: Some(UnitChoice::C),
            ..WeatherChange::default()
        };
        let status = display.api(Call::Weather(celsius)).await.unwrap();
        assert_eq!(status["weather"]["unit"], "c");
        display
            .told("the other unit", |state| state["weather"]["unit"] == "C")
            .await;
        let twelve = HomeChange {
            clock: Some(Clock::Twelve),
            ..HomeChange::default()
        };
        assert_eq!(
            display.api(Call::Home(twelve)).await.unwrap()["home"]["clock"],
            "12"
        );
        display
            .told("the clock", |state| {
                state["clock"] == json!({ "hour12": true })
            })
            .await;
        assert_eq!(fake.heard().len(), 2);

        // It is all in the settings file, for the next start.
        let saved = Store::open(&display.config).unwrap().settings().clone();
        assert_eq!(saved.place().unwrap().coordinates(), "41.85, -87.65");
        assert_eq!(
            (saved.weather.unit, saved.home.clock),
            (UnitChoice::C, Clock::Twelve)
        );

        // What is not on the globe, or no country, changes nothing.
        let nowhere = PlaceChange {
            lat: Degrees::new(95.0).unwrap(),
            ..chicago.clone()
        };
        let no_country = PlaceChange {
            country: Some("Illinois".into()),
            ..chicago
        };
        for wrong in [nowhere, no_country] {
            let refused = display.api(Call::Place(Some(wrong))).await.unwrap_err();
            assert_eq!(refused.status.as_u16(), 400);
        }

        // Another home screen is a change the page has to hear of by itself.
        let board = HomeChange {
            screen: Some("board".into()),
            ..HomeChange::default()
        };
        display.api(Call::Home(board)).await.unwrap();
        display
            .told("the screen", |state| state["screen"] == "board")
            .await;

        // Forgotten: the page knows no place and no weather, and neither does the file.
        let status = display.api(Call::Place(None)).await.unwrap();
        assert!(status["place"].is_null() && status["weather"]["now"].is_null());
        let state = display
            .told("to forget", |state| state["place"].is_null())
            .await;
        assert!(state["weather"].is_null());
        assert_eq!(
            Store::open(&display.config).unwrap().settings().place(),
            None
        );
        display.end().await;
    }

    #[tokio::test]
    async fn a_new_name_and_volume_take_effect_at_once() {
        let mut display = Display::start("name = \"Den\"\n").await;
        let named = |name: &'static str| move |state: &Value| state["name"] == name;
        display.told("its name", named("Den")).await;
        let change = |name: Option<&str>, volume| {
            Call::Display(DisplayChange {
                name: name.map(Into::into),
                volume,
            })
        };
        let status = display
            .api(change(Some(" Kitchen "), Some(35)))
            .await
            .unwrap();
        assert_eq!(status["name"], "Kitchen");
        assert_eq!(status["cast"]["volume"]["level"], 35);
        display.told("its new name", named("Kitchen")).await;
        let kept = std::fs::read_to_string(&display.config).unwrap();
        assert!(kept.contains("name = \"Kitchen\"") && kept.contains("volume = 35"));

        // One of the two, and what makes no sense changes nothing.
        let status = display.api(change(None, Some(0))).await.unwrap();
        assert_eq!(status["name"], "Kitchen");
        assert_eq!(status["cast"]["volume"]["level"], 0);
        let long = "😀".repeat(17);
        for wrong in [
            change(Some("  "), None),
            change(Some(&long), None),
            change(Some("Hall"), Some(101)),
        ] {
            assert!(display.api(wrong).await.is_err());
        }
        let status = display.api(Call::Status).await.unwrap();
        assert_eq!(status["name"], "Kitchen");
        display.end().await;
    }

    #[tokio::test]
    async fn what_the_home_screen_shows_changes_at_once_and_one_thing_at_a_time() {
        let mut display = Display::start("[home]\nclock = 24\n").await;
        let state = display
            .told("anything", |state| state["phase"] == "home")
            .await;
        let mut show = json!({
            "name": true, "clock": true, "date": false, "weather": "simple", "card": "tall",
            "view": "turns",
        });
        assert_eq!(state["show"], show);
        let mut home = display.api(Call::Status).await.unwrap()["home"].clone();
        assert_eq!(
            (&home["showName"], &home["showClock"], &home["showDate"]),
            (&json!(true), &json!(true), &json!(false))
        );
        assert_eq!(
            (&home["weather"], &home["card"], &home["clock"]),
            (&json!("simple"), &json!("tall"), &json!("24"))
        );
        assert_eq!(home["view"], "turns");

        let nothing = HomeChange::default;
        let name = HomeChange {
            show_name: Some(false),
            ..nothing()
        };
        let clock = HomeChange {
            show_clock: Some(false),
            ..nothing()
        };
        let date = HomeChange {
            show_date: Some(true),
            ..nothing()
        };
        let detailed = HomeChange {
            weather: Some(HomeWeather::Detailed),
            ..nothing()
        };
        let off = HomeChange {
            weather: Some(HomeWeather::Off),
            ..nothing()
        };
        let wide = HomeChange {
            card: Some(Card::Wide),
            ..nothing()
        };
        let above = HomeChange {
            view: Some(Outlook::Above),
            ..nothing()
        };
        for (change, in_status, in_state, value) in [
            (name, "showName", "name", json!(false)),
            (clock, "showClock", "clock", json!(false)),
            (date, "showDate", "date", json!(true)),
            (detailed, "weather", "weather", json!("detailed")),
            (off, "weather", "weather", json!("off")),
            (wide, "card", "card", json!("wide")),
            (above, "view", "view", json!("above")),
        ] {
            home[in_status] = value.clone();
            show[in_state] = value;
            // Every other setting of the home screen is as it was, in the answer and on the page.
            let status = display.api(Call::Home(change)).await.unwrap();
            assert_eq!(status["home"], home, "{in_status}");
            let wanted = show.clone();
            let state = display
                .told(in_status, move |state| state["show"] == wanted)
                .await;
            // Asking for the weather does not make any: that takes a place.
            assert!(state["weather"].is_null() && state["place"].is_null());
            assert_eq!(state["clock"], json!({ "hour12": false }));
        }

        // It is all in the settings file, for the next start.
        let saved = Store::open(&display.config).unwrap().settings().clone();
        assert!(!saved.home.show_name && !saved.home.show_clock && saved.home.show_date);
        assert_eq!(
            (saved.home.weather, saved.home.card, saved.home.clock),
            (HomeWeather::Off, Card::Wide, Clock::TwentyFour)
        );
        assert_eq!(saved.home.view, Outlook::Above);
        display.end().await;
    }

    #[tokio::test]
    async fn nobody_is_asked_for_weather_that_the_home_screen_does_not_show() {
        let fake = Fake::start(Mood::Good(CHICAGO)).await;
        let settings = "[home]\nweather = \"off\"\n[place]\nname = \"Chicago\"\nlatitude = 41.85\nlongitude = -87.65\n";
        let mut display = Display::start(&format!("{settings}{}", services(&fake))).await;

        // The place is for the sun and the moon, and stays in the house.
        let state = display
            .told("the place", |state| !state["place"].is_null())
            .await;
        assert!(state["weather"].is_null());
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(fake.heard().is_empty());
        let status = display.api(Call::Status).await.unwrap();
        assert_eq!(
            status["weather"],
            json!({ "unit": "auto", "asks": false, "now": null, "problem": null })
        );

        let only = HomeChange::default;
        let weather = |weather| HomeChange {
            weather: Some(weather),
            ..only()
        };
        let screen = |screen: &str| HomeChange {
            screen: Some(screen.into()),
            ..only()
        };
        let page = |url: Option<&str>| HomeChange {
            url: Some(url.map(Into::into)),
            ..only()
        };
        let mut change = Some(weather(HomeWeather::Simple));
        for (asked, (without, with)) in [
            (weather(HomeWeather::Off), weather(HomeWeather::Detailed)),
            (screen("board"), screen("sky")),
            (screen("chart"), screen("sky")),
            (page(Some("http://127.0.0.1:9/")), page(None)),
        ]
        .into_iter()
        .enumerate()
        {
            let status = display.api(Call::Home(change.take().unwrap())).await;
            assert_eq!(status.unwrap()["weather"]["asks"], true);
            display
                .told("the weather", |state| !state["weather"].is_null())
                .await;
            assert_eq!(fake.heard().len(), asked + 1);

            let status = display.api(Call::Home(without)).await.unwrap();
            assert_eq!(status["weather"]["asks"], false);
            let state = display
                .told("that there is none", |state| state["weather"].is_null())
                .await;
            assert_eq!(state["place"]["name"], "Chicago");
            tokio::time::sleep(Duration::from_millis(100)).await;
            assert_eq!(fake.heard().len(), asked + 1);
            change = Some(with);
        }
        display.end().await;
    }

    #[tokio::test]
    async fn a_display_that_knows_its_place_asks_at_the_start_and_says_when_nobody_answers() {
        let fake = Fake::start(Mood::Away).await;
        let place =
            "[place]\nname = \"Paris\"\nlatitude = 48.85\nlongitude = 2.35\ncountry = \"FR\"\n";
        let mut display = Display::start(&format!("{}{place}", services(&fake))).await;
        let state = display
            .told("the place", |state| !state["place"].is_null())
            .await;
        assert_eq!(state["place"]["name"], "Paris");
        assert!(state["weather"].is_null());
        for _ in 0..250 {
            if !display.api(Call::Status).await.unwrap()["weather"]["problem"].is_null() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        let status = display.api(Call::Status).await.unwrap();
        assert_eq!(
            status["weather"],
            json!({ "unit": "auto", "asks": true, "now": null, "problem": "silent" })
        );
        assert_eq!(fake.heard().len(), 1);
        // Another place reaches the page although no weather comes with it.
        let lyon = PlaceChange {
            name: "Lyon".into(),
            lat: Degrees::new(45.75).unwrap(),
            lon: Degrees::new(4.85).unwrap(),
            country: None,
        };
        display.api(Call::Place(Some(lyon))).await.unwrap();
        let state = display
            .told("the new place", |state| state["place"]["name"] == "Lyon")
            .await;
        assert!(state["weather"].is_null());
        // A town cannot be looked up either, and the answer says so.
        let refused = display.api(Call::Places("Lyon".into())).await.unwrap_err();
        assert_eq!((refused.status.as_u16(), refused.code), (502, "internal"));
        display.end().await;
    }
}
