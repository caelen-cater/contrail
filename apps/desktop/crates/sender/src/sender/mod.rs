//! Everything that a person can do, without a window. One task owns all of it, so there
//! are no locks and no surprises about order.
//!
//! Whatever comes back late belongs to a visit (the display we are talking to) or a wish
//! (the last thing that the person asked to show). When either has changed since, the
//! answer is dropped.

mod cast;
mod visit;

use std::path::PathBuf;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use contrail_core::address::RelayAddress;
use contrail_core::api::ResolveError;
use contrail_core::ids::DeviceId;
use contrail_core::mdns;
use contrail_core::message::{Caps, DeviceKind, Mode, Profile, VideoCap};
use contrail_core::pairing::{PairingLink, TypedCode};
use contrail_core::sender::Target;
use contrail_display::{trust, wire};
use tokio::sync::{mpsc, oneshot, watch};
use tokio::time::Instant;

use self::visit::{Visit, Way};
use crate::awake::{Awake, Need};
use crate::capture::{self, Choice, Chooser};
use crate::failure::{Failure, Reason};
use crate::media::{Area, Peer, Said as MediaSaid, Shot, Surface};
use crate::nearby::Nearby;
use crate::network;
use crate::serve::Served;
use crate::vault::Vault;
use crate::view::{Display, Note, Playing, Scene, Showing, Source, View, Wish as WishView};

const OUT_OF_THE_WAY: std::time::Duration = std::time::Duration::from_millis(450);

/// Something that a person, or another program for them, wants.
#[derive(Debug)]
pub enum Ask {
    /// A link from a QR code.
    Open(String),
    /// What was typed. `Some` when it is meant for one display and no other.
    Code(String, Option<DeviceId>),
    /// A display that knows us, or one of several with the same code.
    Display(DeviceId),
    /// Leaves the display, and takes what we show off it.
    Home,
    Share(Surface),
    File(PathBuf),
    Play(String),
    Pick(u32),
    /// The part of the screen to share. The whole of it when there is none.
    Region(Option<Area>),
    /// Drops what was about to be shown.
    Cancel,
    /// Yes to "Replace it?".
    Replace,
    Number(String),
    Paused(bool),
    Seek(u64),
    Volume {
        level: Option<u8>,
        muted: Option<bool>,
    },
    Stop,
    /// After trouble: the same display, the same thing, or something else.
    Retry,
    Again,
    Else,
    Forget(DeviceId),
    Settings(Settings),
    /// Ends everything, and says when it has.
    Quit(oneshot::Sender<()>),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Settings {
    /// Where typed codes are looked up.
    pub relay: RelayAddress,
    /// What displays call this computer.
    pub name: String,
    /// Whether the sound goes with a shared screen.
    pub sound: bool,
}

pub struct Options {
    /// For the keys and the list of displays.
    pub folder: PathBuf,
    pub settings: Settings,
    pub kind: DeviceKind,
    /// `Contrail/0.1.0`.
    pub app: String,
}

/// Talks to the task. Everything stops when the last one is gone.
#[derive(Clone)]
pub struct Sender {
    asks: mpsc::UnboundedSender<Ask>,
    view: watch::Receiver<Arc<View>>,
    pictures: watch::Receiver<Arc<[u8]>>,
}

impl Sender {
    pub fn ask(&self, ask: Ask) {
        let _ = self.asks.send(ask);
    }

    pub fn view(&self) -> watch::Receiver<Arc<View>> {
        self.view.clone()
    }

    /// The last picture of what is shared, or of the screen that a part is being chosen
    /// on. Empty when there is none.
    pub fn pictures(&self) -> watch::Receiver<Arc<[u8]>> {
        self.pictures.clone()
    }

    /// Starts the task. Has to be called inside a runtime.
    pub fn start(options: Options) -> anyhow::Result<Self> {
        let vault = Vault::open(&options.folder)?;
        let identity = vault.identity()?;
        let (asks, inbox) = mpsc::unbounded_channel();
        let (news, news_inbox) = mpsc::unbounded_channel();
        let (found, found_inbox) = mpsc::unbounded_channel();
        let (media, media_inbox) = mpsc::unbounded_channel();
        let (back, back_inbox) = mpsc::unbounded_channel();
        Nearby::look(found);
        tokio::spawn(network::watch(back));
        let mut desk = Desk {
            me: identity.id().as_str().to_owned(),
            identity,
            vault,
            options,
            nearby: Nearby::default(),
            chooser: Chooser::System,
            code_length: None,
            codes: 0,
            checking: false,
            pending_code: None,
            code_failure: None,
            several: Vec::new(),
            visit: None,
            visits: 0,
            wish: None,
            wishes: 0,
            last: None,
            failure: None,
            note: None,
            token: None,
            news,
            media,
            runs: 0,
            serving: None,
        };
        desk.token = desk.read_token();
        let (view, view_state) = watch::channel(Arc::new(desk.view()));
        let (pictures, picture_state) = watch::channel(Arc::from([]));
        desk.look_around();
        let inboxes = Inboxes {
            asks: inbox,
            news: news_inbox,
            found: found_inbox,
            media: media_inbox,
            back: back_inbox,
        };
        tokio::spawn(desk.run(inboxes, view, pictures));
        Ok(Self {
            asks,
            view: view_state,
            pictures: picture_state,
        })
    }
}

struct Inboxes {
    asks: mpsc::UnboundedReceiver<Ask>,
    news: mpsc::UnboundedReceiver<News>,
    found: mpsc::UnboundedReceiver<mdns::Nearby>,
    media: mpsc::UnboundedReceiver<MediaSaid>,
    /// The network is back, or the computer has woken up.
    back: mpsc::UnboundedReceiver<()>,
}

/// What comes back from work that was done elsewhere, with what it was done for.
enum News {
    Chooser(Chooser),
    CodeLength(RelayAddress, Option<usize>),
    /// What the relay says about the first half of a code.
    Code(u64, Result<DeviceId, Failure>),
    Chosen(u64, Result<(Shot, Option<String>), Failure>),
    Picture(u64, Result<Vec<u8>, Failure>),
    Served(u64, std::io::Result<Served>),
    Peer(u64, anyhow::Result<Peer>),
}

/// What the person asked to show, from the first press until it is on the display.
struct Wish {
    number: u64,
    source: Source,
    stage: Stage,
    /// Another's cast that the person has agreed to replace.
    takeover: Option<contrail_core::ids::SessionId>,
    /// Who has to be replaced, while the person decides.
    replace: Option<String>,
}

enum Stage {
    Choosing,
    Picking(Vec<Choice>),
    /// A part of this is to be shared.
    Region(Shot),
    Chosen(Content),
}

#[derive(Clone)]
enum Content {
    Shot(Shot),
    File {
        path: PathBuf,
        name: String,
        size: u64,
    },
    Link {
        url: String,
        title: String,
    },
}

impl Content {
    fn name(&self) -> Option<String> {
        match self {
            Self::Shot(shot) => shot.title.clone(),
            Self::File { name, .. } => Some(name.clone()),
            Self::Link { title, .. } => Some(title.clone()),
        }
    }
}

struct Desk {
    identity: contrail_core::identity::Identity,
    me: String,
    vault: Vault,
    options: Options,
    nearby: Nearby,
    chooser: Chooser,

    code_length: Option<usize>,
    /// How many codes were tried. Only the answer about the last one counts.
    codes: u64,
    checking: bool,
    /// The one that the relay is being asked about.
    pending_code: Option<TypedCode>,
    code_failure: Option<Failure>,
    /// Displays that share the first half of a code, and the code.
    several: Vec<(DeviceId, TypedCode)>,

    visit: Option<Visit>,
    visits: u64,
    wish: Option<Wish>,
    wishes: u64,
    /// The last thing that was shown, for "Try again".
    last: Option<(Source, Option<Content>)>,
    failure: Option<Failure>,
    note: Option<Note>,
    /// Lets the portal skip its question.
    token: Option<String>,

    news: mpsc::UnboundedSender<News>,
    media: mpsc::UnboundedSender<MediaSaid>,
    /// Numbers the media connections of all casts, and the files that are served.
    runs: u64,
    /// The file that is about to be served, and for which cast.
    serving: Option<(u64, contrail_core::ids::SessionId)>,
}

impl Desk {
    async fn run(
        mut self,
        mut inboxes: Inboxes,
        view: watch::Sender<Arc<View>>,
        pictures: watch::Sender<Arc<[u8]>>,
    ) {
        let mut quit = None;
        let mut awake = Awake::default();
        loop {
            let due = self.visit.as_ref().and_then(Visit::deadline);
            let turn = async {
                match self.visit.as_mut().and_then(|visit| visit.link.as_mut()) {
                    Some(link) => link.turn().await,
                    None => std::future::pending().await,
                }
            };
            tokio::select! {
                () = turn => {}
                ask = inboxes.asks.recv() => match ask {
                    Some(Ask::Quit(done)) => {
                        quit = Some(done);
                        break;
                    }
                    Some(ask) => self.ask(ask),
                    None => break,
                },
                Some(news) = inboxes.news.recv() => self.hear(news, &pictures),
                Some(news) = inboxes.found.recv() => {
                    let id = self.nearby.take(news);
                    self.met(&id);
                }
                Some(said) = inboxes.media.recv() => self.media(said, &pictures),
                Some(()) = inboxes.back.recv() => {
                    if let Some(link) = self.visit.as_mut().and_then(|visit| visit.link.as_mut()) {
                        link.hurry();
                    }
                }
                () = sleep_until(due) => self.late(),
            }
            self.follow_up();
            awake.follow(self.need());
            if self.wish.is_none() && !self.is_showing() && !pictures.borrow().is_empty() {
                pictures.send_replace(Arc::from([]));
            }
            view.send_if_modified(|old| {
                let new = self.view();
                let changed = **old != new;
                if changed {
                    *old = Arc::new(new);
                }
                changed
            });
        }
        self.leave();
        // The goodbye needs a moment to get out.
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        if let Some(done) = quit {
            let _ = done.send(());
        }
    }

    /// What the display needs this computer for.
    fn need(&self) -> Option<Need> {
        let cast = self.visit.as_ref()?.cast.as_ref()?;
        if !cast.needs_us() {
            return None;
        }
        Some(if cast.is_mirror() {
            Need::Screen
        } else {
            Need::Computer
        })
    }

    fn ask(&mut self, ask: Ask) {
        tracing::debug!(?ask, "asked");
        match ask {
            Ask::Open(link) => self.open(&link),
            Ask::Code(code, only) => self.try_code(&code, only),
            Ask::Display(id) => self.open_display(&id),
            Ask::Home => {
                self.leave();
                self.wish = None;
                self.code_failure = None;
                self.look_around();
            }
            Ask::Share(surface) => self.share(surface),
            Ask::File(path) => self.show_file(path),
            Ask::Play(address) => self.show_link(&address),
            Ask::Pick(id) => self.pick(id),
            Ask::Region(area) => self.choose_region(area),
            Ask::Cancel => self.cancel(),
            Ask::Replace => self.replace(),
            Ask::Number(number) => self.answer(number),
            Ask::Paused(paused) => self.set_paused(paused),
            Ask::Seek(position) => self.seek(position),
            Ask::Volume { level, muted } => self.volume(level, muted),
            Ask::Stop => self.stop(),
            Ask::Retry => self.retry(),
            Ask::Again => self.again(),
            Ask::Else => {
                self.failure = None;
                self.note = None;
                self.wish = None;
                self.reopen();
            }
            Ask::Forget(id) => self.forget(&id),
            Ask::Settings(settings) => {
                let moved = settings.relay != self.options.settings.relay;
                if settings.name != self.options.settings.name
                    && let Some(link) = self.visit.as_mut().and_then(|visit| visit.link.as_mut())
                {
                    link.rename(&settings.name);
                }
                self.options.settings = settings;
                if moved {
                    self.code_length = None;
                    self.look_around();
                }
            }
            Ask::Quit(_) => {}
        }
    }

    /// Finds out what the start screen needs to know.
    fn look_around(&mut self) {
        let news = self.news.clone();
        tokio::spawn(async move {
            let _ = news.send(News::Chooser(capture::chooser().await));
        });
        if self.code_length.is_none() {
            let (news, relay) = (self.news.clone(), self.options.settings.relay.clone());
            let request = contrail_core::api::relay_info(&relay);
            tokio::spawn(async move {
                let answer = http(&relay, request).await.ok();
                let info = answer.and_then(|a| contrail_core::api::read_relay_info(&a));
                let length = info.and_then(|info| info.code_length);
                let _ = news.send(News::CodeLength(relay, length.map(|n| n as usize)));
            });
        }
    }

    fn hear(&mut self, news: News, pictures: &watch::Sender<Arc<[u8]>>) {
        match news {
            News::Chooser(chooser) => self.chooser = chooser,
            News::CodeLength(relay, length) => {
                if relay == self.options.settings.relay {
                    self.code_length = length;
                }
            }
            News::Code(number, found) => {
                if number == self.codes && self.checking {
                    self.code_looked_up(found);
                }
            }
            News::Chosen(number, chosen) => {
                // One for a window would share it again when somebody asks for the screen:
                // not every desktop looks at what the token is for.
                if let Ok((shot, Some(token))) = &chosen
                    && shot.surface != Surface::Window
                {
                    self.keep_token(token);
                }
                if self.wish_is(number) {
                    self.chosen(chosen);
                }
            }
            News::Picture(number, picture) => {
                if self.wish_is(number) {
                    match picture {
                        Ok(picture) => {
                            pictures.send_replace(picture.into());
                        }
                        Err(failure) => self.fail(failure),
                    }
                }
            }
            News::Served(run, served) => self.served(run, served),
            News::Peer(run, peer) => self.connected_up(run, peer),
        }
    }

    // ---------------------------------------------------------------- getting to a display

    fn open(&mut self, link: &str) {
        // What was about to be shown waits for the display.
        let link = match PairingLink::parse(link) {
            Ok(link) => link,
            Err(error) => {
                self.leave();
                return self.fail(Failure::new(Reason::BadLink).because(error));
            }
        };
        let id = link.receiver.clone();
        let way = Way {
            target: Target::Link(link),
            scanned: true,
        };
        self.go_to(id, Some(way), None);
    }

    fn open_display(&mut self, id: &DeviceId) {
        if let Some((_, code)) = self.several.iter().find(|(other, _)| other == id).cloned() {
            return self.use_code(id.clone(), code);
        }
        if self.vault.get(id).is_some() {
            self.go_to(id.clone(), None, None);
        }
    }

    /// Looks for a display with this code. One call is one guess at one display.
    fn try_code(&mut self, text: &str, only: Option<DeviceId>) {
        if PairingLink::parse(text).is_ok() {
            return self.open(text);
        }
        self.codes += 1;
        self.several.clear();
        self.code_failure = None;
        let code = match TypedCode::parse(text) {
            Ok(code) => code,
            Err(error) => {
                self.code_failure = Some(Failure::new(Reason::BadCode).because(error));
                return;
            }
        };
        if let Some(id) = only {
            return self.use_code(id, code);
        }
        self.several = self
            .nearby
            .with_code(code.public_half())
            .map(|display| (display.id.clone(), code.clone()))
            .collect();
        self.checking = true;
        self.pending_code = Some(code.clone());
        let relay = self.options.settings.relay.clone();
        let request = contrail_core::api::resolve_code(&relay, code.public_half());
        let (news, number) = (self.news.clone(), self.codes);
        tokio::spawn(async move {
            let site = relay.site();
            let found = match http(&relay, request).await {
                Err(error) => Err(Failure::new(Reason::NoConnection).because(error)),
                Ok(answer) => {
                    let status = answer.status;
                    contrail_core::api::resolved_code(&answer)
                        .map_err(|error| not_found(error, status))
                }
            };
            let _ = news.send(News::Code(
                number,
                found.map_err(|failure| failure.at(site)),
            ));
        });
    }

    fn code_looked_up(&mut self, found: Result<DeviceId, Failure>) {
        self.checking = false;
        let Some(code) = self.pending_code.take() else {
            return;
        };
        match found {
            Ok(id) => {
                if !self.several.iter().any(|(other, _)| *other == id) {
                    self.several.push((id, code));
                }
            }
            // Someone on this network has it, so the site need not know it.
            Err(failure) if self.several.is_empty() => {
                self.code_failure = Some(failure);
                return;
            }
            Err(_) => {}
        }
        // One code is never tried on several displays in turn. The person says which.
        if self.several.len() == 1
            && let Some((id, code)) = self.several.pop()
        {
            self.use_code(id, code);
        }
    }

    fn use_code(&mut self, id: DeviceId, code: TypedCode) {
        self.several.clear();
        let shown = code.grouped();
        let nearby = self.nearby.get(&id);
        let relay = match nearby {
            // Its own, if it says one. It may have none at all.
            Some(display) => display.relay.clone(),
            None => Some(self.options.settings.relay.clone()),
        };
        let way = Way {
            target: Target::Code {
                receiver: id.clone(),
                code,
                relay,
                direct: self.nearby.addresses(&id),
            },
            scanned: false,
        };
        self.go_to(id, Some(way), Some(shown));
    }

    /// Something about a display on this network has changed.
    fn met(&mut self, id: &DeviceId) {
        let addresses = self.nearby.addresses(id);
        if let Some(visit) = &mut self.visit
            && visit.id == *id
            && !addresses.is_empty()
            && let Some(link) = &mut visit.link
        {
            link.set_addresses(&addresses);
        }
    }

    fn forget(&mut self, id: &DeviceId) {
        if self.visit.as_ref().is_some_and(|visit| visit.id == *id) {
            self.leave();
        }
        let Some(pairing) = self.vault.forget(id) else {
            return;
        };
        // The display is told, if it is there. If not, it keeps an entry that nobody has
        // the keys for.
        visit::say_forget(
            self.identity.clone(),
            self.profile(),
            pairing,
            self.nearby.addresses(id),
        );
    }

    // ---------------------------------------------------------------- choosing what to show

    fn wish_is(&self, number: u64) -> bool {
        self.wish.as_ref().is_some_and(|wish| wish.number == number)
    }

    fn begin_wish(&mut self, source: Source, stage: Stage) -> u64 {
        self.wishes += 1;
        self.failure = None;
        self.note = None;
        // Whoever saw the other's name next to the button has agreed to replace that cast.
        let takeover = self.visit.as_ref().and_then(Visit::someone_elses);
        self.last = Some((source, None));
        self.wish = Some(Wish {
            number: self.wishes,
            source,
            stage,
            takeover,
            replace: None,
        });
        self.reopen();
        self.wishes
    }

    fn share(&mut self, surface: Surface) {
        let number = self.begin_wish(surface.into(), Stage::Choosing);
        match self.chooser {
            Chooser::None => self.fail(Failure::new(Reason::NoScreenCapture)),
            Chooser::System => {
                // A window is another one each time. The screen is the same one.
                let token = self.token.clone().filter(|_| surface != Surface::Window);
                let news = self.news.clone();
                tokio::spawn(async move {
                    let chosen = capture::ask_system(surface, token.as_deref()).await;
                    let _ = news.send(News::Chosen(number, chosen));
                });
            }
            Chooser::Ours => {
                let choices = match capture::choices() {
                    Ok(choices) => choices,
                    Err(failure) => return self.fail(failure),
                };
                let wanted = match surface {
                    Surface::Window => Surface::Window,
                    Surface::Screen | Surface::Region => Surface::Screen,
                };
                let choices: Vec<Choice> = choices
                    .into_iter()
                    .filter(|choice| choice.surface == wanted)
                    .collect();
                // There is nothing to choose from.
                if surface != Surface::Window
                    && let [only] = &choices[..]
                {
                    let chosen = capture::choose(only).map(|shot| (shot, None));
                    return self.chosen(chosen);
                }
                if let Some(wish) = &mut self.wish {
                    wish.stage = Stage::Picking(choices);
                }
            }
        }
    }

    fn pick(&mut self, id: u32) {
        let Some(Wish {
            stage: Stage::Picking(choices),
            ..
        }) = &self.wish
        else {
            return;
        };
        if let Some(choice) = choices.iter().find(|choice| choice.id == id) {
            let chosen = capture::choose(choice).map(|shot| (shot, None));
            self.chosen(chosen);
        }
    }

    fn chosen(&mut self, chosen: Result<(Shot, Option<String>), Failure>) {
        let shot = match chosen {
            Ok((shot, _)) => shot,
            Err(failure) if failure.reason == Reason::Cancelled => {
                self.wish = None;
                return;
            }
            Err(failure) => return self.fail(failure),
        };
        let Some(wish) = &mut self.wish else { return };
        if wish.source != Source::Region {
            wish.stage = Stage::Chosen(Content::Shot(shot));
            return;
        }
        wish.stage = Stage::Region(Shot {
            surface: Surface::Region,
            ..shot.clone()
        });
        let (news, number) = (self.news.clone(), wish.number);
        tokio::spawn(async move {
            let taken = async {
                // Our own window, and the one in which the desktop asked, need a moment to go.
                tokio::time::sleep(OUT_OF_THE_WAY).await;
                let feed = shot.open().await?;
                tokio::task::spawn_blocking(move || feed.picture()).await?
            };
            let picture = taken
                .await
                .map_err(|error| Failure::new(Reason::ScreenFailed).because(error));
            let _ = news.send(News::Picture(number, picture));
        });
    }

    fn choose_region(&mut self, area: Option<Area>) {
        if let Some(wish) = &mut self.wish
            && let Stage::Region(shot) = &wish.stage
        {
            let shot = Shot {
                crop: area,
                ..shot.clone()
            };
            wish.stage = Stage::Chosen(Content::Shot(shot));
        }
    }

    fn show_file(&mut self, path: PathBuf) {
        let size = match std::fs::metadata(&path) {
            Ok(about) if about.is_file() => about.len(),
            _ => {
                self.begin_wish(Source::File, Stage::Choosing);
                return self.fail(Failure::new(Reason::FileGone));
            }
        };
        let name = path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default();
        let content = Content::File { path, name, size };
        self.begin_wish(Source::File, Stage::Chosen(content));
    }

    fn show_link(&mut self, address: &str) {
        let Some((url, title)) = web_address(address) else {
            return;
        };
        self.begin_wish(Source::Link, Stage::Chosen(Content::Link { url, title }));
    }

    /// Drops what was about to be shown, and takes the question off the display.
    fn cancel(&mut self) {
        self.wish = None;
        self.wishes += 1;
        let Some(visit) = &mut self.visit else { return };
        if visit.is_accepted() {
            if visit.cast.as_ref().is_some_and(|cast| !cast.is_up()) {
                self.end_cast();
            }
            return;
        }
        // A typed code worked once. Coming back takes typing it again.
        let again = visit.again();
        self.leave();
        if let Some((id, way)) = again {
            self.go_to(id, way, None);
        }
    }

    fn replace(&mut self) {
        let theirs = self.visit.as_ref().and_then(Visit::someone_elses);
        if let Some(wish) = &mut self.wish
            && wish.replace.take().is_some()
        {
            wish.takeover = theirs;
        }
    }

    /// The last thing again. The system has to ask again about a screen, and a file is
    /// where it was.
    fn again(&mut self) {
        self.failure = None;
        match self.last.take() {
            Some((source, Some(content @ (Content::File { .. } | Content::Link { .. })))) => {
                self.begin_wish(source, Stage::Chosen(content));
            }
            Some((Source::Screen, _)) => self.share(Surface::Screen),
            Some((Source::Window, _)) => self.share(Surface::Window),
            Some((Source::Region, _)) => self.share(Surface::Region),
            _ => self.reopen(),
        }
    }

    fn fail(&mut self, failure: Failure) {
        if failure.reason == Reason::Cancelled {
            return;
        }
        tracing::warn!(reason = ?failure.reason, detail = %failure.detail, "something went wrong");
        self.wish = None;
        self.failure = Some(failure);
    }

    // ---------------------------------------------------------------- what others need to know

    fn is_showing(&self) -> bool {
        self.visit
            .as_ref()
            .is_some_and(|visit| visit.cast.is_some())
    }

    fn profile(&self) -> Profile {
        Profile {
            name: self.options.settings.name.clone(),
            kind: self.options.kind.clone(),
            app: self.options.app.clone(),
            caps: Caps {
                modes: vec![Mode::Url, Mode::Mirror, Mode::File],
                video: vec![VideoCap {
                    codec: "h264".into(),
                    width: 1920,
                    height: 1080,
                    fps: 60,
                }],
                audio: vec!["opus".into()],
                ..Caps::default()
            },
        }
    }

    fn token_file(&self) -> PathBuf {
        self.options.folder.join("screen-token")
    }

    fn read_token(&self) -> Option<String> {
        std::fs::read_to_string(self.token_file()).ok()
    }

    /// Good for one use, so the next one replaces it.
    fn keep_token(&mut self, token: &str) {
        self.token = Some(token.to_owned());
        if let Err(error) = std::fs::write(self.token_file(), token) {
            tracing::warn!(%error, "the desktop will ask again which screen to share");
        }
    }

    fn describe(&self, id: &DeviceId, name: Option<&str>) -> Display {
        let nearby = self.nearby.get(id);
        let known = self.vault.get(id);
        let name = name
            .map(str::to_owned)
            .or_else(|| known.map(|known| known.pairing.name.clone()))
            .or_else(|| nearby.map(|display| display.name.clone()))
            .filter(|name| !name.is_empty());
        Display {
            id: id.as_str().to_owned(),
            name,
            known: known.is_some(),
            nearby: nearby.is_some(),
            half: nearby.and_then(|display| display.public_half.clone()),
        }
    }

    fn scene(&self) -> Scene {
        if self.failure.is_some() {
            return Scene::Trouble;
        }
        if let Some(wish) = &self.wish {
            match &wish.stage {
                Stage::Choosing => return Scene::Choosing,
                Stage::Picking(_) => return Scene::Picking,
                Stage::Region(_) => return Scene::Region,
                Stage::Chosen(_) => {}
            }
        }
        let Some(visit) = &self.visit else {
            return if self.several.len() > 1 && !self.checking {
                Scene::Several
            } else {
                Scene::Home
            };
        };
        if self
            .wish
            .as_ref()
            .is_some_and(|wish| wish.replace.is_some())
        {
            return Scene::Replace;
        }
        if let Some(scene) = visit.asking() {
            return scene;
        }
        if let Some(wish) = &self.wish {
            return if visit.is_waiting_for_its_turn() && matches!(wish.stage, Stage::Chosen(_)) {
                Scene::Queue
            } else {
                Scene::Sending
            };
        }
        match &visit.cast {
            Some(cast) if cast.is_mirror() => Scene::Mirror,
            Some(_) => Scene::Remote,
            None if visit.is_playing() => Scene::Remote,
            None => Scene::Ready,
        }
    }

    fn view(&self) -> View {
        let mut displays: Vec<Display> = self
            .vault
            .known()
            .iter()
            .map(|known| self.describe(&known.pairing.receiver, Some(&known.pairing.name)))
            .collect();
        for display in self.nearby.all() {
            if self.vault.get(&display.id).is_none() {
                displays.push(self.describe(&display.id, Some(&display.name)));
            }
        }
        let visit = self.visit.as_ref();
        let cast = visit.and_then(|visit| visit.cast.as_ref());
        View {
            scene: self.scene(),
            site: self.options.settings.relay.site(),
            me: self.options.settings.name.clone(),
            displays,
            code_length: self.code_length,
            checking_code: self.checking,
            code_failure: self.code_failure.clone(),
            several: self
                .several
                .iter()
                .map(|(id, _)| self.describe(id, None))
                .collect(),
            display: visit.map(|visit| self.describe(&visit.id, visit.name.as_deref())),
            code: visit.and_then(|visit| visit.code.clone()),
            found: visit.is_some_and(|visit| visit.found),
            asked_until: visit.and_then(Visit::asked_until),
            checking_number: visit.is_some_and(|visit| visit.checking_number),
            number_wrong: visit.is_some_and(|visit| visit.number_wrong),
            modes: visit
                .and_then(|visit| visit.caps.as_ref())
                .map(|caps| caps.modes.iter().map(|m| m.as_str().to_owned()).collect())
                .unwrap_or_default(),
            playing: visit
                .and_then(|visit| visit.status.as_ref())
                .map(|(status, at)| Playing::of(status, *at, &self.me)),
            connected: visit.is_none_or(|visit| visit.connected),
            wish: self.wish.as_ref().map(|wish| WishView {
                source: wish.source,
                name: match &wish.stage {
                    Stage::Chosen(content) => content.name(),
                    _ => None,
                },
            }),
            showing: cast.filter(|cast| cast.is_up()).map(|cast| Showing {
                source: cast.source,
                name: cast.content.name(),
                sound: cast.sound,
                held: cast.held,
            }),
            replace: self.wish.as_ref().and_then(|wish| wish.replace.clone()),
            choices: match &self.wish {
                Some(Wish {
                    stage: Stage::Picking(choices),
                    ..
                }) => choices.clone(),
                _ => Vec::new(),
            },
            chooser: self.chooser,
            failure: self.failure.clone(),
            note: self.note.clone(),
        }
    }
}

async fn http(
    relay: &RelayAddress,
    request: contrail_core::api::HttpRequest,
) -> anyhow::Result<contrail_core::api::HttpResponse> {
    let tls = Arc::new(trust::client_config(Some(&relay.host_value()), None)?);
    let limit = std::time::Duration::from_secs(10);
    tokio::time::timeout(limit, wire::fetch(request, Some(tls))).await?
}

/// What a person typed as an address, made whole, and a title from its last part.
/// `example.org/film.mp4` means `https://example.org/film.mp4`.
pub fn web_address(text: &str) -> Option<(String, String)> {
    let text = text.trim();
    let url = url::Url::parse(text)
        .ok()
        .filter(|url| url.has_host())
        .or_else(|| url::Url::parse(&format!("https://{text}")).ok())?;
    let host = url.host_str()?.to_owned();
    let is_place = host.contains('.') || host == "localhost" || host.starts_with('[');
    if !matches!(url.scheme(), "http" | "https") || !is_place || url.as_str().len() > 8192 {
        return None;
    }
    let last = url
        .path_segments()
        .and_then(|mut parts| parts.rfind(|part| !part.is_empty()))
        .unwrap_or_default();
    let title = without_ending(&decoded(last)).replace(['_', '+'], " ");
    let title = title.trim();
    let title = if title.is_empty() { &host } else { title };
    Some((url.to_string(), title.to_owned()))
}

/// Why the site has no display for a code. `status` is that of its answer.
fn not_found(error: ResolveError, status: u16) -> Failure {
    match error {
        ResolveError::NoSuchCode => Failure::new(Reason::CodeUnknown),
        ResolveError::RateLimited { retry_after } => {
            Failure::new(Reason::RelayBusy).retry_after(retry_after)
        }
        // It has answered, so nothing is wrong with the way there.
        ResolveError::Failed if status >= 500 => Failure::new(Reason::RelayDown),
        ResolveError::Failed => Failure::new(Reason::NoConnection),
    }
}

/// `Big%20Buck` gives `Big Buck`. What makes no sense stays as it is.
fn decoded(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        let code = (bytes[at] == b'%')
            .then(|| text.get(at + 1..at + 3))
            .flatten()
            .and_then(|two| u8::from_str_radix(two, 16).ok());
        out.push(code.unwrap_or(bytes[at]));
        at += if code.is_some() { 3 } else { 1 };
    }
    String::from_utf8(out).unwrap_or_else(|_| text.to_owned())
}

/// `Harbour.mp4` gives `Harbour`.
fn without_ending(name: &str) -> String {
    match name.rsplit_once('.') {
        Some((start, end))
            if !start.is_empty()
                && (2..=5).contains(&end.len())
                && end.bytes().all(|b| b.is_ascii_alphanumeric()) =>
        {
            start.to_owned()
        }
        _ => name.to_owned(),
    }
}

fn unix_time() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

async fn sleep_until(at: Option<Instant>) {
    match at {
        Some(at) => tokio::time::sleep_until(at).await,
        None => std::future::pending().await,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_site_that_is_out_of_order_is_not_a_network_that_is() {
        let reason = |error, status| not_found(error, status).reason;
        assert_eq!(reason(ResolveError::Failed, 503), Reason::RelayDown);
        assert_eq!(reason(ResolveError::Failed, 403), Reason::NoConnection);
        assert_eq!(reason(ResolveError::NoSuchCode, 404), Reason::CodeUnknown);
        let busy = not_found(
            ResolveError::RateLimited {
                retry_after: Some(60),
            },
            429,
        );
        assert_eq!(
            (busy.reason, busy.retry_after),
            (Reason::RelayBusy, Some(60))
        );
    }

    #[test]
    fn an_address_is_made_whole_and_named() {
        let of = |text| web_address(text).unwrap();
        assert_eq!(
            of("example.org/films/Big%20Buck_Bunny.mp4"),
            (
                "https://example.org/films/Big%20Buck_Bunny.mp4".into(),
                "Big Buck Bunny".into()
            )
        );
        assert_eq!(of("  http://192.168.1.5:8000/a.mp4 ").1, "a");
        assert_eq!(of("https://example.org/").1, "example.org");
        assert_eq!(of("localhost:8000/x.png").0, "https://localhost:8000/x.png");
        assert_eq!(of("https://example.org/100%.mp4").1, "100%");
        for nonsense in [
            "",
            "hello",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "ftp://a.b/c",
        ] {
            assert_eq!(web_address(nonsense), None, "{nonsense}");
        }
    }
}
