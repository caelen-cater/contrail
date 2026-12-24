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

use crate::config::{self, HOME_SCREENS, Store};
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
use crate::web::{ApiError, Ask, Call, UiAction};
use crate::wire::{Wire, WireEvent};

/// How long the code stays over a cast after a key press or a touch.
const CODE_AFTER_INPUT: Millis = 15_000;
/// Someone who drags a slider should not wear out a memory card.
const SAVE_VOLUME_AFTER: Millis = 3_000;
const LOOK_EVERY: Millis = 20_000;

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
    pub nearby: Option<Nearby>,
    pub address: SocketAddr,
    pub started: Instant,
}

pub struct Inbox {
    pub asks: mpsc::UnboundedReceiver<Ask>,
    pub media: mpsc::UnboundedReceiver<RunEvent>,
    pub stage: mpsc::UnboundedReceiver<StageEvent>,
    pub wire: mpsc::UnboundedReceiver<WireEvent>,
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
    input_at: Option<Millis>,
    reload_at: Option<Millis>,
    save_volume: Option<(Millis, u8)>,
    /// Where apps on the same network find this receiver.
    addresses: Vec<String>,
    /// When to see whether that has changed.
    look_at: Millis,
    overlay: Option<stage::Overlay>,
    quit: bool,
}

struct Cast {
    by: String,
    title: Option<String>,
    load: Option<u64>,
    sound_only: bool,
    failed: Option<ErrorCode>,
    state: PlayState,
    progress: Progress,
}

/// What the API answers and the log says. The display has less room, see `notice`.
const NO_OTHER_PAGES: &str = "this computer does not let web pages be kept apart, so only Contrail's own screens can be shown. apps/receiver-linux/README.md says how to change that";

fn home_page(settings: &config::Settings, other_pages: bool) -> Option<String> {
    let url = &settings.home.url;
    (other_pages && !url.is_empty()).then(|| url.clone())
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
        Self {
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
            input_at: None,
            reload_at: None,
            save_volume: None,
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
                () = sleep_until(wake) => self.tick(),
            }
            self.follow_up();
        }
        let now = self.now();
        self.parts.engine.shut_down(now);
        self.drain_engine();
        self.parts.player.stop();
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
            Some(self.look_at),
            show,
            code,
            self.reload_at,
            volume,
        ]
        .into_iter()
        .flatten()
        .min()
    }

    fn tick(&mut self) {
        let now = self.now();
        self.parts.engine.tick(now);
        self.director.tick(now);
        if now >= self.look_at {
            // The network may come up after the receiver, or give it another address.
            self.look_at = now + LOOK_EVERY;
            let addresses = engine::addresses(self.parts.address.port());
            if addresses != self.addresses {
                self.addresses.clone_from(&addresses);
                self.parts.engine.set_addresses(now, addresses);
            }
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
        self.publish();
    }

    fn drain_engine(&mut self) {
        while let Some(output) = self.parts.engine.poll() {
            match output {
                ReceiverOutput::Open { socket, url } => self.parts.wire.open(socket, url),
                ReceiverOutput::Send { socket, frame } => self.parts.wire.send(socket, frame),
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
                owner_name,
                title,
                ..
            } => {
                tracing::info!(by = %owner_name, mode = mode.as_str(), "a cast begins");
                self.offered = None;
                player.next();
                if !self.director.video_on() {
                    player.forget_last();
                }
                self.cast = Some(Cast {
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
                    cast.failed = Some(code);
                }
                self.director.picture_gone(now);
            }
            PlayerOrder::Close { reason, .. } => {
                tracing::info!(?reason, "the cast is over");
                self.cast = None;
                self.offered = None;
                self.director.cast_ended(now);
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
                    cast.failed = Some(code.clone());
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

    // ---------------------------------------------------------------- the display

    fn stage(&mut self, event: StageEvent) {
        let now = self.now();
        match event {
            StageEvent::Input => {
                self.parts.engine.input();
                self.view.input = true;
                self.input_at = Some(now);
            }
            StageEvent::Answer {
                id,
                allow,
                remember,
            } => {
                self.answer(&id, allow, Some(remember));
            }
            StageEvent::Shown(what) => self.director.page_shows(what, now),
            StageEvent::Closed => self.quit = true,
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
            }) => {
                self.answer(&id, allow, Some(remember));
            }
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

    /// Carries out a request. `None` means "answer with the status".
    fn call(&mut self, call: Call) -> Result<Option<Value>, ApiError> {
        let now = self.now();
        match call {
            Call::Status | Call::RotateCode => {}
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
                self.change(&changes)?;
                let settings = self.parts.settings.settings();
                self.view.screen = settings.home.screen.clone();
                self.director
                    .set_home(home_page(settings, self.parts.other_pages));
                self.plan_reload();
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
            "cast": to_json(&Body::Status(self.status.clone()).to_map()),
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
                "screen": settings.home.screen,
            },
            "homeScreens": HOME_SCREENS,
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
