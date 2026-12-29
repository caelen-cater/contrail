//! Full screen on a small computer without a desktop, under labwc.
//!
//! From bottom to top: `cog` with our own UI page or someone else's, the video,
//! and what this module draws itself: the code in a corner, the black curtain,
//! who is casting, the approval prompt and notices. While our UI page is on the
//! display it draws all of these, and the ones here stay away.

mod browser;
mod curtain;
mod draw;
mod globals;
mod input;
mod layer;
mod panels;
mod prompt;
mod video;

use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use anyhow::Context;
use gst::glib;
use resvg::tiny_skia::Pixmap;
use smithay_client_toolkit::compositor::{CompositorHandler, Region};
use smithay_client_toolkit::output::{OutputHandler, OutputState};
use smithay_client_toolkit::reexports::calloop::channel::{self, Channel, Sender};
use smithay_client_toolkit::reexports::calloop::{EventLoop, LoopHandle};
use smithay_client_toolkit::reexports::calloop_wayland_source::WaylandSource;
use smithay_client_toolkit::reexports::client::globals::registry_queue_init;
use smithay_client_toolkit::reexports::client::protocol::{wl_output, wl_surface::WlSurface};
use smithay_client_toolkit::reexports::client::{Connection, QueueHandle};
use smithay_client_toolkit::registry::{ProvidesRegistryState, RegistryState};
use smithay_client_toolkit::seat::SeatState;
use smithay_client_toolkit::shm::{Shm, ShmHandler};
use smithay_client_toolkit::{delegate_dispatch2, delegate_registry, registry_handlers};

use super::{CornerCode, Layering, Notice, Order, Overlay, StageEvent, StageOptions, Started};
use crate::config::Corner;
use crate::director::Phase;
use crate::web::Shown;
use browser::{ASK_AGAIN, Act, Browser, From, Page};
use curtain::{Curtain, ease_out};
use draw::Painter;
use globals::Globals;
use input::Inputs;
use layer::{Edge, Layer, Place, Role};
use panels::View;
use prompt::OpenPrompt;
use video::{KioskOutput, SharedTarget, Target};

/// Steps of an animation follow the display. Where it says nothing, because what
/// moves is out of sight, they go on at this pace.
const PACE: Duration = Duration::from_millis(34);
/// What a page gets to load behind the video before it is revealed.
const HEAD_START: Duration = Duration::from_millis(900);
const LABEL_DELAY: Duration = Duration::from_millis(350);
const LABEL_FADE: Duration = Duration::from_millis(260);
/// The corner code wanders by a few pixels, to protect the display.
const DRIFT_EVERY: Duration = Duration::from_secs(70);
const DRIFT_STEP: Duration = Duration::from_millis(400);
const DRIFT: [(i32, i32); 7] = [(0, 0), (6, 3), (3, 8), (-5, 5), (-7, -2), (-2, -7), (5, -5)];

enum Message {
    Order(Order),
    PageIsThere {
        question: u64,
        act: Act,
        there: bool,
    },
    /// About the page of the owner's that was not there.
    HomeIsThere {
        url: String,
        there: bool,
    },
}

pub(super) fn run(options: StageOptions) -> anyhow::Result<()> {
    let StageOptions {
        ui_url,
        events,
        ready,
        ..
    } = options;
    let connection = Connection::connect_to_env()
        .context("no Wayland display. The kiosk is started by labwc")?;
    let (registry, mut queue) = registry_queue_init::<Kiosk>(&connection)?;
    let mut main = EventLoop::<Kiosk>::try_new()?;
    let (messages, inbox) = channel::channel();
    let globals = Globals::bind(&registry, &queue.handle())?;

    let mut kiosk = Kiosk::new(
        &connection,
        globals,
        RegistryState::new(&registry),
        &registry,
        queue.handle(),
        main.handle(),
        messages.clone(),
        ui_url,
        events.clone(),
    );
    // The display describes itself, and then the surfaces on it get their first configure.
    queue.roundtrip(&mut kiosk)?;
    kiosk.find_output();
    queue.roundtrip(&mut kiosk)?;

    let output = Arc::new(KioskOutput::new(&connection, kiosk.target.clone())?);
    receive(&main.handle(), inbox)?;
    WaylandSource::new(connection, queue)
        .insert(main.handle())
        .map_err(|error| anyhow::anyhow!("{error}"))?;
    let control = Arc::new(move |order| {
        let _ = messages.send(Message::Order(order));
    });
    let View {
        width,
        height,
        scale,
    } = kiosk.view;
    (ready)(Started {
        control,
        output,
        layering: Layering::VideoAboveUi,
        size: (width * scale, height * scale),
        other_pages: true,
    });
    kiosk.show_page();

    while !kiosk.quit {
        let timeout = kiosk
            .deadline()
            .map(|at| at.saturating_duration_since(Instant::now()));
        if let Err(error) = main.dispatch(timeout, &mut kiosk) {
            let _ = events.send(StageEvent::Closed);
            return Err(error).context("lost the display");
        }
        kiosk.advance(Instant::now());
    }
    Ok(())
}

fn receive(handle: &LoopHandle<'static, Kiosk>, inbox: Channel<Message>) -> anyhow::Result<()> {
    handle
        .insert_source(inbox, |event, _: &mut (), kiosk| {
            if let channel::Event::Msg(message) = event {
                kiosk.receive(message);
            }
        })
        .map_err(|error| anyhow::anyhow!("{error}"))?;
    Ok(())
}

/// A page from the local API on its way over a cast. It loads behind the video.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Takeover {
    None,
    /// Its server has not answered yet.
    Waiting,
    Loading(Instant),
    /// The curtain comes in over the video.
    Closing,
    Done,
}

/// One surface with a picture that stays the same until what it says changes.
struct Panel<T> {
    layer: Layer,
    drawn: Option<(T, View)>,
}

impl<T: PartialEq> Panel<T> {
    fn new(layer: Layer) -> Self {
        Self { layer, drawn: None }
    }

    fn hide(&mut self) {
        self.drawn = None;
        self.layer.hide();
    }

    fn is_current(&self, wanted: &T, view: View) -> bool {
        self.layer.is_mapped()
            && self
                .drawn
                .as_ref()
                .is_some_and(|(drawn, seen)| drawn == wanted && *seen == view)
    }
}

struct Label {
    picture: Pixmap,
    since: Instant,
    opacity: f32,
}

struct Kiosk {
    registry: RegistryState,
    outputs: OutputState,
    seats: SeatState,
    inputs: Inputs,
    globals: Globals,
    queue: QueueHandle<Kiosk>,
    events: tokio::sync::mpsc::UnboundedSender<StageEvent>,
    painter: Painter,
    browser: Browser,

    output: Option<wl_output::WlOutput>,
    view: View,
    video: Layer,
    target: SharedTarget,
    corner: Panel<CornerCode>,
    curtain: Curtain,
    label: Panel<String>,
    label_in: Option<Label>,
    approval: Layer,
    prompt: Option<OpenPrompt>,
    notice: Panel<(Notice, bool)>,

    ui_url: String,
    home: Option<String>,
    /// The page of the owner's is not there, and the display has its own home screen until
    /// it is. This says when somebody looks again.
    home_fails: Option<Instant>,
    show: Option<String>,
    takeover: Takeover,
    video_on: bool,
    overlay: Overlay,
    /// What people see, while the stage does the transitions.
    shown: Shown,
    drift: Drift,
    /// The display has shown the last step of an animation.
    frame: bool,
    stepped: Instant,
    quit: bool,
}

struct Drift {
    step: usize,
    at: (i32, i32),
    next: Instant,
}

impl Kiosk {
    #[allow(clippy::too_many_arguments)]
    fn new(
        connection: &Connection,
        globals: Globals,
        registry: RegistryState,
        list: &smithay_client_toolkit::reexports::client::globals::GlobalList,
        queue: QueueHandle<Kiosk>,
        handle: LoopHandle<'static, Kiosk>,
        messages: Sender<Message>,
        ui_url: String,
        events: tokio::sync::mpsc::UnboundedSender<StageEvent>,
    ) -> Self {
        let layer = |role| Layer::new(role, &globals.compositor, connection, &queue);
        let view = View {
            width: 1920,
            height: 1080,
            scale: 1,
        };
        // The order here is the order they are stacked in.
        let video = layer(Role::Video);
        let corner = Panel::new(layer(Role::Corner));
        let curtain = Curtain::new(layer(Role::Curtain));
        let label = Panel::new(layer(Role::Label));
        let approval = layer(Role::Approval);
        let notice = Panel::new(layer(Role::Notice));
        let target = Target {
            surface: video.surface.clone(),
            view,
            sink: glib::WeakRef::new(),
        };
        let kiosk = Self {
            outputs: OutputState::new(list, &queue),
            seats: SeatState::new(list, &queue),
            inputs: Inputs::default(),
            registry,
            painter: Painter::new(),
            browser: Browser::new(handle, messages, (view.width, view.height)),
            output: None,
            view,
            target: Arc::new(Mutex::new(target)),
            video,
            corner,
            curtain,
            label,
            label_in: None,
            approval,
            prompt: None,
            notice,
            ui_url,
            home: None,
            home_fails: None,
            show: None,
            takeover: Takeover::None,
            video_on: false,
            overlay: Overlay::default(),
            shown: Shown::Home,
            drift: Drift {
                step: 0,
                at: DRIFT[0],
                next: Instant::now() + DRIFT_EVERY,
            },
            frame: true,
            stepped: Instant::now(),
            quit: false,
            globals,
            queue,
            events,
        };
        for surface in [
            &kiosk.corner.layer,
            &kiosk.curtain.layer,
            &kiosk.label.layer,
            &kiosk.approval,
            &kiosk.notice.layer,
        ] {
            kiosk.set_touchable(&surface.surface, None);
        }
        kiosk
    }

    fn send(&self, event: StageEvent) {
        let _ = self.events.send(event);
    }

    fn receive(&mut self, message: Message) {
        match message {
            Message::PageIsThere {
                question,
                act,
                there,
            } => {
                if let Some(there) = self.browser.page_is_there(question, act, there) {
                    self.home_page(there);
                }
            }
            Message::HomeIsThere { url, there } => {
                if self.home.as_ref() == Some(&url) && self.home_fails.is_some() && there {
                    self.home_page(true);
                }
            }
            Message::Order(order) => self.follow(order),
        }
        self.settle();
    }

    fn follow(&mut self, order: Order) {
        match order {
            Order::Home(url) => {
                let was_ours = self.page_is_ours();
                self.home = url;
                self.home_fails = None;
                self.take_charge(was_ours);
                if self.show.is_none() {
                    self.show_page();
                }
            }
            Order::ReloadHome => {
                if self.show.is_none() {
                    self.browser.reload();
                }
            }
            Order::Show(Some(url)) => {
                self.show = Some(url);
                if self.takeover != Takeover::Done {
                    self.takeover = Takeover::Waiting;
                }
                self.show_page();
            }
            Order::Show(None) => {
                self.show = None;
                self.takeover = Takeover::None;
                self.take_charge(true);
                self.set_video();
                self.curtain.clear();
                self.show_page();
            }
            Order::Video(on) => {
                self.video_on = on;
                self.set_video();
            }
            Order::Overlay(overlay) => self.overlay = *overlay,
            Order::Quit => self.quit = true,
        }
    }

    /// Whether the page in cog is our own, which does its own transitions.
    fn page_is_ours(&self) -> bool {
        self.show.is_none() && (self.home.is_none() || self.home_fails.is_some())
    }

    /// The owner's page is there, or it is not. What has been there stays up when it is not
    /// there later: nobody asks about it then.
    fn home_page(&mut self, there: bool) {
        if there == self.home_fails.is_none() {
            return;
        }
        self.send(StageEvent::HomePage { loaded: there });
        let was_ours = self.page_is_ours();
        self.home_fails = (!there).then(|| Instant::now() + ASK_AGAIN);
        self.take_charge(was_ours);
        if self.show.is_none() {
            self.show_page();
        }
    }

    fn look_for_home(&mut self, now: Instant) {
        if let (Some(url), Some(at)) = (&self.home, &mut self.home_fails)
            && *at <= now
        {
            *at = now + ASK_AGAIN;
            let page = url.clone();
            self.browser
                .ask(url, move |there| Message::HomeIsThere { url: page, there });
        }
    }

    /// After a change of page the stage may have to go on where our own page was.
    fn take_charge(&mut self, was_ours: bool) {
        if was_ours && !self.page_is_ours() {
            self.shown = if self.video_on {
                Shown::Cast
            } else {
                Shown::Home
            };
        }
    }

    fn show_page(&mut self) {
        let (url, from) = match (&self.show, &self.home) {
            (Some(url), _) => (url, From::Show),
            (None, Some(url)) if self.home_fails.is_none() => (url, From::Home),
            _ => (&self.ui_url, From::Us),
        };
        self.browser.open(Page {
            url: url.clone(),
            from,
        });
    }

    /// Puts the video on the display, or takes it off.
    fn set_video(&mut self) {
        let on = self.video_on && self.takeover != Takeover::Done;
        // A new sink may be using the surface from another thread.
        let target = self.target.clone();
        let mut target = lock(&target);
        if target.view != self.view {
            target.view = self.view;
            video::resize(&target);
        }
        if on {
            self.video
                .set_place(Place::whole(self.view.width, self.view.height));
            self.video.set_keys(true);
            self.video
                .show_solid(self.globals.black.pixel(), &self.globals.viewporter);
        } else {
            self.video.hide();
        }
    }

    /// Brings everything in line with what the app asked for.
    fn settle(&mut self) {
        let now = Instant::now();
        self.take_over(now);
        self.move_on(now);
        self.refresh(now);
    }

    /// Goes on with putting a page from the local API over a cast.
    fn take_over(&mut self, now: Instant) {
        let Some(url) = &self.show else { return };
        if self.takeover == Takeover::Waiting
            && self.browser.shows(&Page {
                url: url.clone(),
                from: From::Show,
            })
        {
            self.takeover = if self.video.is_mapped() {
                Takeover::Loading(now + HEAD_START)
            } else {
                Takeover::Done
            };
        }
        if matches!(self.takeover, Takeover::Loading(at) if at <= now) {
            self.takeover = Takeover::Closing;
            self.curtain.close(now);
            self.frame = true;
        }
        if self.takeover == Takeover::Closing && self.curtain.is_closed() {
            self.takeover = Takeover::Done;
            self.set_video();
            self.curtain.open(now);
            self.frame = true;
        }
    }

    /// Goes one step at a time towards what the phase asks for, like `move` in
    /// ui/lib/runtime.js. The curtain calls back when it has arrived.
    fn move_on(&mut self, now: Instant) {
        if self.page_is_ours() {
            if self.takeover == Takeover::None && self.curtain.is_closed() {
                self.curtain.clear();
            }
            return;
        }
        while !self.curtain.is_moving() {
            let goal = match self.overlay.phase {
                Phase::Home => Shown::Home,
                Phase::Live => Shown::Cast,
                Phase::Starting | Phase::Ending => Shown::Black,
            };
            if self.shown == goal {
                break;
            }
            if self.show.is_some() {
                // Nothing of it can be seen under the page.
                self.shown = goal;
            } else {
                match (self.shown, goal) {
                    (Shown::Home, _) if self.curtain.is_open() => {
                        self.curtain.close(now);
                        self.frame = true;
                        break;
                    }
                    (Shown::Home, _) => self.shown = Shown::Black,
                    (Shown::Black, Shown::Home) if self.curtain.is_closed() => {
                        self.curtain.open(now);
                        self.frame = true;
                        break;
                    }
                    (Shown::Black, Shown::Home) => self.shown = Shown::Home,
                    (Shown::Black, _) => {
                        if !self.video.is_mapped() {
                            break;
                        }
                        self.curtain.clear();
                        self.shown = Shown::Cast;
                    }
                    (Shown::Cast, _) => {
                        self.curtain.cut(self.view, &self.globals);
                        self.shown = Shown::Black;
                    }
                }
            }
            self.send(StageEvent::Shown(self.shown));
        }
    }

    /// Draws what changed.
    fn refresh(&mut self, now: Instant) {
        let theirs = !self.page_is_ours() || self.video.is_mapped();
        let phase = self.overlay.phase;
        // The prompt covers the foot of the display, and a code under it would show
        // as half a card. The page hides its own for the same reason.
        let asking = theirs && self.overlay.approval.is_some();
        // It lies under the curtain, which uncovers it with the page and covers it again.
        if !self.curtain.is_closing() {
            let free = !self.curtain.is_closed()
                && (matches!(phase, Phase::Home | Phase::Live) || self.takeover == Takeover::Done);
            let corner = self.overlay.corner.clone();
            self.refresh_corner(corner.filter(|_| theirs && free && !asking));
        }

        let by = self
            .overlay
            .by
            .clone()
            .filter(|_| self.curtain.is_closed() && phase == Phase::Starting);
        self.refresh_label(by, now);

        // Of no interest while a cast covers the page.
        let waiting = || self.browser.waits_for().filter(|_| !self.video.is_mapped());
        let notice = self.overlay.notice.clone().filter(|_| theirs);
        let notice = notice.or_else(|| {
            Some(Notice {
                problem: false,
                text: format!("Waiting for {}", waiting()?),
            })
        });
        // A notice gives way to a code at the top by going to the foot, unless the prompt is there.
        let code_above = self
            .corner
            .drawn
            .as_ref()
            .is_some_and(|(code, _)| matches!(code.corner, Corner::TopLeft | Corner::TopRight));
        self.refresh_notice(notice.map(|notice| (notice, code_above && !asking)));
        self.refresh_prompt(theirs, now);
    }

    fn refresh_corner(&mut self, wanted: Option<CornerCode>) {
        let view = self.view;
        let Some(code) = wanted else {
            return self.corner.hide();
        };
        if self.corner.is_current(&code, view) || !self.corner.layer.can_show() {
            return;
        }
        match panels::corner(&mut self.painter, &code, view) {
            Ok(panel) => {
                self.corner
                    .layer
                    .set_place(drifted(panel.place, self.drift.at));
                draw_on(
                    &mut self.corner.layer,
                    &self.globals.shm,
                    &panel.picture,
                    view,
                );
                self.corner.drawn = Some((code, view));
            }
            Err(error) => tracing::error!(%error, "could not draw the code"),
        }
    }

    /// With whether it goes to the foot of the display.
    fn refresh_notice(&mut self, wanted: Option<(Notice, bool)>) {
        let view = self.view;
        let Some(notice) = wanted else {
            return self.notice.hide();
        };
        if self.notice.is_current(&notice, view) || !self.notice.layer.can_show() {
            return;
        }
        match panels::notice(&mut self.painter, &notice.0, notice.1, view) {
            Ok(panel) => {
                self.notice.layer.set_place(panel.place);
                draw_on(
                    &mut self.notice.layer,
                    &self.globals.shm,
                    &panel.picture,
                    view,
                );
                self.notice.drawn = Some((notice, view));
            }
            Err(error) => tracing::error!(%error, "could not draw the notice"),
        }
    }

    fn refresh_label(&mut self, wanted: Option<String>, now: Instant) {
        let view = self.view;
        let Some(by) = wanted else {
            self.label_in = None;
            return self.label.hide();
        };
        if self.label_in.is_some() || self.label.is_current(&by, view) {
            return;
        }
        match panels::label(&mut self.painter, &by, view) {
            Ok(panel) => {
                self.label.layer.set_place(panel.place);
                self.label.drawn = Some((by, view));
                self.label_in = Some(Label {
                    picture: panel.picture,
                    since: now + LABEL_DELAY,
                    opacity: 0.0,
                });
            }
            Err(error) => tracing::error!(%error, "could not draw the label"),
        }
    }

    fn animate(&mut self, now: Instant) {
        if self.curtain.is_moving()
            && self.curtain.step(
                now,
                self.view,
                &mut self.painter,
                &self.globals,
                &self.queue,
            )
        {
            self.shown = match (
                self.show.is_some() || self.page_is_ours(),
                self.curtain.is_closed(),
            ) {
                (true, _) => self.shown,
                (false, true) => Shown::Black,
                (false, false) => Shown::Home,
            };
            if !self.page_is_ours() && self.show.is_none() {
                self.send(StageEvent::Shown(self.shown));
            }
            self.settle();
        }
        if let Some(label) = &mut self.label_in
            && now >= label.since
        {
            label.opacity = (now - label.since).as_secs_f32() / LABEL_FADE.as_secs_f32();
            let opacity = ease_out(label.opacity.min(1.0));
            self.label.layer.ask_for_frame();
            if let Err(error) = self.label.layer.show(
                &self.globals.shm,
                &label.picture,
                self.view.scale,
                opacity,
                None,
            ) {
                tracing::error!(%error, "could not show the label");
            }
            if label.opacity >= 1.0 {
                self.label_in = None;
            }
        }
        self.animate_prompt(now);
    }

    fn is_animated(&self, now: Instant) -> bool {
        self.curtain.is_moving()
            || self
                .label_in
                .as_ref()
                .is_some_and(|label| label.since <= now)
            || self.prompt.as_ref().is_some_and(OpenPrompt::is_moving)
    }

    fn advance(&mut self, now: Instant) {
        self.browser.advance(now);
        self.look_for_home(now);
        if self.is_animated(now) && (self.frame || now >= self.stepped + PACE) {
            self.frame = false;
            self.stepped = now;
            self.animate(now);
        }
        if matches!(self.takeover, Takeover::Loading(at) if at <= now) {
            self.settle();
        }
        self.tick_prompt(now);
        if self.drift.next <= now {
            self.wander(now);
        }
    }

    fn deadline(&self) -> Option<Instant> {
        let now = Instant::now();
        let animation = self
            .is_animated(now)
            .then(|| if self.frame { now } else { self.stepped + PACE });
        let label = self
            .label_in
            .as_ref()
            .map(|label| label.since)
            .filter(|since| *since > now);
        let page = match self.takeover {
            Takeover::Loading(at) => Some(at),
            _ => None,
        };
        let prompt = self.prompt.as_ref().map(OpenPrompt::next_tick);
        [
            animation,
            label,
            page,
            prompt,
            self.home_fails,
            self.browser.deadline(),
            Some(self.drift.next),
        ]
        .into_iter()
        .flatten()
        .min()
    }

    /// One pixel at a time, which nobody sees.
    fn wander(&mut self, now: Instant) {
        let goal = DRIFT[self.drift.step % DRIFT.len()];
        if self.drift.at == goal {
            self.drift.step += 1;
            self.drift.next = now + DRIFT_EVERY;
            return;
        }
        let nearer = |at: i32, goal: i32| at + (goal - at).signum();
        let old = self.drift.at;
        self.drift.at = (nearer(old.0, goal.0), nearer(old.1, goal.1));
        self.drift.next = now + DRIFT_STEP;
        if self.corner.layer.is_mapped() {
            let place = drifted(
                self.corner.layer.place(),
                (self.drift.at.0 - old.0, self.drift.at.1 - old.1),
            );
            self.corner.layer.set_place(place);
            self.corner.layer.surface.commit();
        }
    }

    /// Where touches and clicks are for us and not for what is below.
    fn set_touchable(&self, surface: &WlSurface, area: Option<draw::Rect>) {
        let Ok(region) = Region::new(&self.globals.compositor) else {
            return;
        };
        if let Some(area) = area {
            region.add(
                area.x as i32,
                area.y as i32,
                area.width as i32,
                area.height as i32,
            );
        }
        surface.set_input_region(Some(region.wl_region()));
    }

    fn layer(&mut self, role: Role) -> &mut Layer {
        match role {
            Role::Video => &mut self.video,
            Role::Corner => &mut self.corner.layer,
            Role::Curtain => &mut self.curtain.layer,
            Role::Label => &mut self.label.layer,
            Role::Approval => &mut self.approval,
            Role::Notice => &mut self.notice.layer,
        }
    }

    /// Takes the first display there is, and its size.
    fn find_output(&mut self) {
        if self.output.is_none() {
            self.output = self.outputs.outputs().next();
        }
        let Some(output) = self.output.clone() else {
            return;
        };
        if let Some(info) = self.outputs.info(&output) {
            let mode = info
                .modes
                .iter()
                .find(|mode| mode.current)
                .map(|mode| mode.dimensions);
            let scale = info.scale_factor.max(1);
            if let Some((width, height)) = info
                .logical_size
                .or(mode.map(|(w, h)| (w / scale, h / scale)))
                .filter(|(w, h)| *w > 0 && *h > 0)
            {
                let view = View {
                    width: width as u32,
                    height: height as u32,
                    scale: scale as u32,
                };
                self.browser.set_size((view.width, view.height));
                if view.scale != self.view.scale {
                    // cog 0.18 does not survive this.
                    self.browser.restart();
                }
                self.view = view;
            }
        }
        let shell = self.globals.shell.clone();
        for role in Role::ALL {
            self.layer(role).open(&shell, &output);
        }
        self.restore();
    }

    /// Draws everything again after the display changed or came back.
    fn restore(&mut self) {
        self.curtain.restore(self.view, &self.globals);
        self.set_video();
        self.settle();
    }

    /// Something may have waited for the surface.
    fn layer_changed(&mut self, role: Role) {
        if !self.layer(role).is_mapped() {
            self.restore();
        }
    }

    fn layer_closed(&mut self, role: Role) {
        self.change_layer(role, Layer::close);
        if role == Role::Approval {
            self.prompt = None;
        }
    }

    /// The surface of the video may be in the hands of a new sink on another thread.
    fn change_layer(&mut self, role: Role, change: impl FnOnce(&mut Layer)) {
        let target = self.target.clone();
        let _guard = (role == Role::Video).then(|| lock(&target));
        change(self.layer(role));
    }
}

fn lock(target: &Mutex<Target>) -> MutexGuard<'_, Target> {
    target
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn draw_on(layer: &mut Layer, shm: &Shm, picture: &Pixmap, view: View) {
    if let Err(error) = layer.show(shm, picture, view.scale, 1.0, None) {
        tracing::error!(%error, "could not show part of the overlay");
    }
}

fn drifted(place: Place, (x, y): (i32, i32)) -> Place {
    let [mut top, mut right, mut bottom, mut left] = place.margin;
    if place.edges[0] == Edge::Top {
        top += y
    } else {
        bottom -= y
    }
    if place.edges[1] == Edge::Left {
        left += x
    } else {
        right -= x
    }
    Place {
        margin: [top, right, bottom, left],
        ..place
    }
}

impl CompositorHandler for Kiosk {
    fn scale_factor_changed(
        &mut self,
        _: &Connection,
        _: &QueueHandle<Self>,
        _: &WlSurface,
        _: i32,
    ) {
    }
    fn transform_changed(
        &mut self,
        _: &Connection,
        _: &QueueHandle<Self>,
        _: &WlSurface,
        _: wl_output::Transform,
    ) {
    }
    fn frame(&mut self, _: &Connection, _: &QueueHandle<Self>, _: &WlSurface, _: u32) {
        self.frame = true;
    }
    fn surface_enter(
        &mut self,
        _: &Connection,
        _: &QueueHandle<Self>,
        _: &WlSurface,
        _: &wl_output::WlOutput,
    ) {
    }
    fn surface_leave(
        &mut self,
        _: &Connection,
        _: &QueueHandle<Self>,
        _: &WlSurface,
        _: &wl_output::WlOutput,
    ) {
    }
}

impl OutputHandler for Kiosk {
    fn output_state(&mut self) -> &mut OutputState {
        &mut self.outputs
    }
    fn new_output(&mut self, _: &Connection, _: &QueueHandle<Self>, _: wl_output::WlOutput) {
        self.find_output();
    }
    fn update_output(
        &mut self,
        _: &Connection,
        _: &QueueHandle<Self>,
        output: wl_output::WlOutput,
    ) {
        if self.output.as_ref() == Some(&output) {
            self.find_output();
        }
    }
    fn output_destroyed(
        &mut self,
        _: &Connection,
        _: &QueueHandle<Self>,
        output: wl_output::WlOutput,
    ) {
        if self.output.as_ref() == Some(&output) {
            tracing::info!("the display is gone");
            self.output = None;
            for role in Role::ALL {
                self.layer_closed(role);
            }
        }
    }
}

impl ShmHandler for Kiosk {
    fn shm_state(&mut self) -> &mut Shm {
        &mut self.globals.shm
    }
}

impl ProvidesRegistryState for Kiosk {
    fn registry(&mut self) -> &mut RegistryState {
        &mut self.registry
    }
    registry_handlers![OutputState, SeatState];
}

delegate_registry!(Kiosk);
delegate_dispatch2!(Kiosk);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_code_wanders_the_same_way_from_every_corner() {
        let place = |edges| Place {
            edges,
            width: 10,
            height: 10,
            margin: [30; 4],
        };
        assert_eq!(
            drifted(place([Edge::Top, Edge::Left]), (6, 3)).margin,
            [33, 30, 30, 36]
        );
        assert_eq!(
            drifted(place([Edge::Bottom, Edge::Right]), (6, 3)).margin,
            [30, 24, 27, 30]
        );
    }
}
