//! One cast of ours: opening it, the media connection, and what becomes of it.

use std::sync::Arc;
use std::time::Duration;

use contrail_core::api::IceServers;
use contrail_core::ids::SessionId;
use contrail_core::message::{
    Body, CloseReason, ErrorCode, MediaLoad, MediaSource, Mode, PlaybackState, Refusal,
    RtcDescription, RtcIce, SessionOpen, Status,
};
use contrail_core::rng::Rng;
use contrail_core::sender::CommandError;
use contrail_media::IceServer;
use tokio::sync::watch;
use tokio::time::Instant;

use super::visit::Asked;
use super::{Content, Desk, News, Stage, unix_time};
use crate::failure::{Failure, Reason};
use crate::kinds;
use crate::media::{
    EncoderFailed, Files, Limit, MediaEvent, MirrorOptions, Peer, Reporter, Said as MediaSaid,
    only_relayed,
};
use crate::serve::{Served, serve};
use crate::view::{Note, Source};

/// How long a broken connection gets to mend itself before a new one is made.
const MEND: Duration = Duration::from_secs(3);
/// What every display takes, for one that does not say.
const USUAL: Limit = Limit {
    width: 1920,
    height: 1080,
    fps: 30,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Progress {
    /// The display has not agreed yet.
    Opening,
    Starting,
    Up,
}

pub(super) struct Cast {
    pub sid: SessionId,
    pub source: Source,
    pub content: Content,
    pub sound: bool,
    pub held: bool,
    mode: Mode,
    wish: u64,
    progress: Progress,
    loaded: bool,
    /// The file, while a display on this network reads it.
    served: Option<Served>,
    files: Arc<Files>,
    connection: Option<Connection>,
    /// How many offers there were.
    generation: u64,
}

struct Connection {
    /// Tells its events from those of the ones before.
    run: u64,
    generation: u64,
    /// Absent until it is made, which takes a moment.
    peer: Option<Peer>,
    answered: bool,
    up: bool,
    /// Whether there was ever a connection in this cast.
    ever_up: bool,
    mend_at: Option<Instant>,
    /// When to see whether the credentials of a TURN server will be missed.
    check_at: Option<Instant>,
    /// Another one is needed as soon as this one has been answered.
    again: bool,
}

impl Cast {
    pub fn is_up(&self) -> bool {
        self.progress == Progress::Up
    }

    pub fn is_mirror(&self) -> bool {
        self.mode == Mode::Mirror
    }

    /// A link plays on without us.
    pub fn needs_us(&self) -> bool {
        !matches!(self.content, Content::Link { .. }) || !self.is_up()
    }

    pub fn deadline(&self) -> Option<Instant> {
        let connection = self.connection.as_ref()?;
        [connection.mend_at, connection.check_at]
            .into_iter()
            .flatten()
            .min()
    }

    /// Ending a pipeline takes a moment, and nobody should wait for that.
    pub fn let_go(mut self) {
        drop_peer(self.connection.take());
    }
}

fn drop_peer(connection: Option<Connection>) {
    if let Some(peer) = connection.and_then(|connection| connection.peer) {
        tokio::task::spawn_blocking(move || drop(peer));
    }
}

impl Desk {
    /// Starts what the person wants to show as soon as everything for it is there.
    pub(super) fn go_on(&mut self) {
        let (Some(visit), Some(wish)) = (&mut self.visit, &self.wish) else {
            return;
        };
        // Pressing "Share" is what the display may ask about, so the question can be on it
        // while the person is still choosing.
        if !visit.is_accepted() {
            if let Some(link) = &mut visit.link {
                link.proceed();
            }
            return;
        }
        let Stage::Chosen(content) = &wish.stage else {
            return;
        };
        let begun = visit
            .cast
            .as_ref()
            .is_some_and(|cast| cast.wish == wish.number);
        if begun || wish.replace.is_some() || visit.caps.is_none() {
            return;
        }
        let content = content.clone();
        self.begin(content);
    }

    fn begin(&mut self, content: Content) {
        let (Some(visit), Some(wish)) = (&mut self.visit, &self.wish) else {
            return;
        };
        let modes = visit
            .caps
            .as_ref()
            .map(|c| &c.modes[..])
            .unwrap_or_default();
        let near = visit.link.as_ref().and_then(|link| link.local_address());
        let mode = match &content {
            Content::Shot(_) => Mode::Mirror,
            Content::Link { .. } => Mode::Url,
            Content::File { .. } if near.is_some() && modes.contains(&Mode::Url) => Mode::Url,
            Content::File { .. } => Mode::File,
        };
        if !modes.contains(&mode) {
            let failure = Failure {
                mode: Some(match mode {
                    Mode::Url => "url",
                    Mode::File => "file",
                    _ => "mirror",
                }),
                ..Failure::new(Reason::NotSupported)
            };
            return self.fail(failure);
        }
        self.open_session(
            content,
            mode,
            wish.source,
            wish.number,
            wish.takeover.clone(),
        );
    }

    fn open_session(
        &mut self,
        content: Content,
        mode: Mode,
        source: Source,
        wish: u64,
        takeover: Option<SessionId>,
    ) {
        let Some(visit) = &mut self.visit else { return };
        if let Some(old) = visit.cast.take() {
            old.let_go();
        }
        let sid = SessionId::random(&mut Rng::system());
        let title = match &content {
            Content::Shot(_) => None,
            content => content.name(),
        };
        // Not a screen: that would hold on to the permission to see it.
        let kept = Some(content.clone()).filter(|content| !matches!(content, Content::Shot(_)));
        self.last = Some((source, kept));
        visit.cast = Some(Cast {
            sid: sid.clone(),
            source,
            sound: false,
            content,
            held: false,
            mode: mode.clone(),
            wish,
            progress: Progress::Opening,
            loaded: false,
            served: None,
            files: Arc::default(),
            connection: None,
            generation: 0,
        });
        visit.request(
            Body::SessionOpen(SessionOpen {
                sid: sid.clone(),
                mode,
                takeover,
                title,
            }),
            Asked::Open(sid),
        );
    }

    fn cast(&mut self, sid: &SessionId) -> Option<&mut Cast> {
        self.visit
            .as_mut()?
            .cast
            .as_mut()
            .filter(|cast| cast.sid == *sid)
    }

    pub(super) fn opened(&mut self, sid: &SessionId, result: Result<Body, CommandError>) {
        if self.cast(sid).is_none() {
            // Cancelled, or something newer was started, while the display was thinking.
            if result.is_ok() {
                self.close_session(sid.clone());
            }
            return;
        }
        if let Err(error) = result {
            if let Some(cast) = self.visit.as_mut().and_then(|visit| visit.cast.take()) {
                cast.let_go();
            }
            if let CommandError::Refused(refusal) = &error
                && refusal.code == ErrorCode::Busy
                && let Some(wish) = &mut self.wish
            {
                let owner = refusal.owner.clone().unwrap_or_default();
                wish.replace = Some(owner);
                wish.takeover = None;
                return;
            }
            return self.fail(failure_of(&error));
        }
        let near = self
            .visit
            .as_ref()
            .and_then(|visit| visit.link.as_ref()?.local_address());
        let Some(cast) = self.cast(sid) else { return };
        cast.progress = Progress::Starting;
        match (cast.content.clone(), cast.mode.clone()) {
            (Content::Link { url, title }, _) => {
                let source = MediaSource::Url(url);
                self.load(sid, source, Some(title), None);
            }
            (Content::File { path, .. }, Mode::Url) => {
                let Some(near) = near else {
                    // The way to the display has changed in the meantime.
                    return self.send_file_over_channel();
                };
                self.runs += 1;
                let (run, news) = (self.runs, self.news.clone());
                self.serving = Some((run, sid.clone()));
                tokio::spawn(async move {
                    let _ = news.send(News::Served(run, serve(path, near).await));
                });
            }
            (Content::File { path, name, size }, _) => {
                cast.files.offer(1, &path);
                let mime = kinds::mime(&path);
                let title = super::without_ending(&name);
                let source = MediaSource::File { id: 1, name, size };
                self.load(sid, source, Some(title), mime);
                self.prepare_connection();
            }
            (Content::Shot(_), _) => self.prepare_connection(),
        }
    }

    pub(super) fn served(&mut self, run: u64, served: std::io::Result<Served>) {
        let Some((_, sid)) = self.serving.take_if(|(current, _)| *current == run) else {
            return;
        };
        match served {
            Err(error) => {
                tracing::warn!(%error, "the file cannot be served on this network");
                self.send_file_over_channel();
            }
            Ok(served) => {
                let Some(cast) = self.cast(&sid) else { return };
                let url = served.url.clone();
                cast.served = Some(served);
                let Content::File { path, name, .. } = &cast.content else {
                    return;
                };
                let mime = kinds::mime(path);
                let title = super::without_ending(name);
                self.load(&sid, MediaSource::Url(url), Some(title), mime);
            }
        }
    }

    /// The display could not fetch the file from here: many networks keep the devices on
    /// them apart. The data channel finds a way around that.
    fn send_file_over_channel(&mut self) {
        let Some(cast) = self.visit.as_ref().and_then(|visit| visit.cast.as_ref()) else {
            return;
        };
        let (content, source, wish) = (cast.content.clone(), cast.source, cast.wish);
        self.open_session(content, Mode::File, source, wish, None);
    }

    fn load(
        &mut self,
        sid: &SessionId,
        source: MediaSource,
        title: Option<String>,
        mime: Option<&str>,
    ) {
        let load = MediaLoad {
            sid: sid.clone(),
            source,
            mime: mime.map(str::to_owned),
            title,
            poster: None,
            start_at: None,
            paused: false,
        };
        if let Some(visit) = &mut self.visit {
            visit.request(Body::MediaLoad(load), Asked::Load(sid.clone()));
        }
    }

    pub(super) fn loaded(&mut self, sid: &SessionId, result: Result<Body, CommandError>) {
        let Some(cast) = self.cast(sid) else { return };
        match result {
            Ok(_) => {
                cast.loaded = true;
                self.see_if_up();
            }
            Err(error) => self.broke(failure_of(&error)),
        }
    }

    // ---------------------------------------------------------------- the media connection

    /// The relay says which servers help with it.
    fn prepare_connection(&mut self) {
        if let Some(link) = self.visit.as_mut().and_then(|visit| visit.link.as_mut()) {
            link.fetch_ice_servers();
        }
    }

    pub(super) fn ice_servers(&mut self, servers: IceServers) {
        self.runs += 1;
        let run = self.runs;
        let caps = self.visit.as_ref().and_then(|visit| visit.caps.as_ref());
        let limit = caps
            .and_then(|caps| caps.video.iter().find(|video| video.codec == "h264"))
            .map_or(USUAL, |video| Limit {
                width: video.width as u32,
                height: video.height as u32,
                fps: (video.fps as u32).max(1),
            });
        let takes_sound = caps.is_some_and(|caps| caps.audio.iter().any(|name| name == "opus"));
        let Some(cast) = self.visit.as_mut().and_then(|visit| visit.cast.as_mut()) else {
            return;
        };
        if cast.progress == Progress::Opening || cast.mode == Mode::Url {
            return;
        }
        cast.generation += 1;
        tracing::debug!(number = cast.generation, "a new media connection");
        let ttl = only_relayed().unwrap_or(servers.ttl);
        let ever_up = cast.connection.as_ref().is_some_and(|old| old.ever_up);
        drop_peer(cast.connection.replace(Connection {
            run,
            generation: cast.generation,
            peer: None,
            answered: false,
            up: false,
            ever_up,
            mend_at: None,
            // A quarter of the time is left then (PROTOCOL.md, section 12).
            check_at: (ttl > 0).then(|| Instant::now() + Duration::from_secs(ttl) * 3 / 4),
            again: false,
        }));
        let servers: Vec<IceServer> = servers
            .servers
            .into_iter()
            .map(|server| IceServer {
                urls: server.urls,
                username: server.username,
                credential: server.credential,
            })
            .collect();
        let report = Reporter::new(run, self.media.clone());
        let options = MirrorOptions {
            limit,
            sound: self.options.settings.sound && takes_sound,
            held: cast.held,
        };
        let (content, files, news) = (cast.content.clone(), cast.files.clone(), self.news.clone());
        tokio::spawn(async move {
            let made = async {
                if let Content::Shot(shot) = content {
                    let feed = shot.open().await?;
                    let make = move || Peer::mirror(&servers, feed, &options, report);
                    tokio::task::spawn_blocking(make).await?
                } else {
                    let make = move || Peer::files(&servers, files, report);
                    tokio::task::spawn_blocking(make).await?
                }
            };
            let _ = news.send(News::Peer(run, made.await));
        });
    }

    fn connection(&mut self, run: u64) -> Option<&mut Connection> {
        self.visit
            .as_mut()?
            .cast
            .as_mut()?
            .connection
            .as_mut()
            .filter(|connection| connection.run == run)
    }

    pub(super) fn connected_up(&mut self, run: u64, peer: anyhow::Result<Peer>) {
        let Some(connection) = self.connection(run) else {
            if let Ok(peer) = peer {
                tokio::task::spawn_blocking(move || drop(peer));
            }
            return;
        };
        match peer {
            Ok(peer) => {
                let sound = peer.has_sound();
                connection.peer = Some(peer);
                let Some(cast) = self.visit.as_mut().and_then(|visit| visit.cast.as_mut()) else {
                    return;
                };
                cast.sound = sound;
                // A pause may have come while it was being made.
                if let Some(Connection {
                    peer: Some(peer), ..
                }) = &cast.connection
                {
                    peer.hold(cast.held);
                }
            }
            Err(error) if error.is::<EncoderFailed>() => self.prepare_connection(),
            Err(error) => {
                let reason = if format!("{error:#}").contains("H.264 encoder") {
                    Reason::NoEncoder
                } else {
                    Reason::ScreenFailed
                };
                self.broke(Failure::new(reason).because(error));
            }
        }
    }

    pub(super) fn media(&mut self, said: MediaSaid, pictures: &watch::Sender<Arc<[u8]>>) {
        let MediaSaid { run, event } = said;
        let Some(visit) = &mut self.visit else { return };
        let Some(cast) = &mut visit.cast else { return };
        let sid = cast.sid.clone();
        let Some(connection) = cast
            .connection
            .as_mut()
            .filter(|connection| connection.run == run)
        else {
            return;
        };
        let generation = connection.generation;
        match event {
            MediaEvent::Offer(sdp) => {
                let offer = Body::RtcOffer(RtcDescription {
                    sid,
                    generation,
                    sdp,
                });
                visit.request(offer, Asked::Offer(run));
            }
            MediaEvent::Candidate { candidate, mline } => {
                let candidate = Body::RtcIce(RtcIce {
                    sid,
                    generation,
                    candidate,
                    mid: None,
                    mline: Some(mline.into()),
                });
                if let Some(link) = &mut visit.link {
                    link.send(candidate);
                }
            }
            MediaEvent::Connected(true) => {
                connection.up = true;
                connection.ever_up = true;
                connection.mend_at = None;
                self.see_if_up();
            }
            MediaEvent::Connected(false) => {
                connection.up = false;
                connection.mend_at.get_or_insert(Instant::now() + MEND);
            }
            MediaEvent::Failed(failure) => {
                if failure.reason == Reason::NoPath && connection.ever_up {
                    connection.mend_at = Some(Instant::now());
                } else {
                    self.broke(failure);
                }
            }
            MediaEvent::EncoderFailed => connection.mend_at = Some(Instant::now()),
            MediaEvent::SourceEnded => {
                if cast.is_up() {
                    self.end_cast();
                } else {
                    self.broke(Failure::new(Reason::WindowClosed));
                }
            }
            MediaEvent::Preview(picture) => {
                pictures.send_replace(picture.into());
            }
            MediaEvent::Relayed(relayed) => {
                tracing::debug!(relayed, "path of the media connection");
                if relayed {
                    connection.mend_at = Some(Instant::now());
                }
            }
            MediaEvent::FileGone => self.broke(Failure::new(Reason::FileGone)),
        }
    }

    pub(super) fn offer_answered(&mut self, run: u64, result: Result<Body, CommandError>) {
        let Some(connection) = self.connection(run) else {
            return;
        };
        connection.answered = true;
        let applied = match result {
            Ok(Body::RtcAnswer(answer)) => match &connection.peer {
                Some(peer) => peer
                    .answer(&answer.sdp)
                    .map_err(|error| Failure::new(Reason::Unexpected).because(error)),
                None => Ok(()),
            },
            Ok(_) => Err(Failure::new(Reason::Unexpected).because("no answer in the answer")),
            Err(error) => Err(failure_of(&error)),
        };
        match applied {
            Err(failure) => self.broke(failure),
            Ok(()) if connection.again => self.prepare_connection(),
            Ok(()) => {}
        }
    }

    pub(super) fn remote_candidate(&mut self, candidate: &RtcIce) {
        let Some(cast) = self.visit.as_ref().and_then(|visit| visit.cast.as_ref()) else {
            return;
        };
        if let Some(connection) = &cast.connection
            && cast.sid == candidate.sid
            && connection.generation == candidate.generation
            && let Some(peer) = &connection.peer
        {
            let mline = candidate
                .mline
                .and_then(|mline| u32::try_from(mline).ok())
                .unwrap_or_default();
            peer.remote_candidate(&candidate.candidate, mline);
        }
    }

    /// Another connection for the same cast, when the old one has not come back by itself.
    pub(super) fn mend_if_due(&mut self, now: Instant) {
        let Some(connection) = self
            .visit
            .as_mut()
            .and_then(|visit| visit.cast.as_mut()?.connection.as_mut())
        else {
            return;
        };
        if connection.check_at.is_some_and(|at| now >= at) {
            connection.check_at = None;
            if let Some(peer) = &connection.peer {
                peer.ask_for_path();
            }
        }
        if connection.mend_at.is_none_or(|at| now < at) {
            return;
        }
        connection.mend_at = None;
        tracing::info!("the media connection broke or will soon, making another one");
        // An offer has to be answered before the next one goes out.
        if connection.answered {
            self.prepare_connection();
        } else {
            connection.again = true;
        }
    }

    // ---------------------------------------------------------------- how it goes

    fn see_if_up(&mut self) {
        let Some(visit) = &mut self.visit else { return };
        let Some(cast) = &mut visit.cast else { return };
        if cast.progress != Progress::Starting {
            return;
        }
        let seen = visit.status.as_ref().is_some_and(|(status, _)| {
            status.state == PlaybackState::Playing
                && status.session.as_ref().is_some_and(|s| s.sid == cast.sid)
        });
        let connected = cast.connection.as_ref().is_some_and(|c| c.up);
        let up = match cast.mode {
            Mode::Mirror => seen,
            Mode::File => cast.loaded && connected,
            _ => cast.loaded,
        };
        if up {
            cast.progress = Progress::Up;
            if self
                .wish
                .as_ref()
                .is_some_and(|wish| wish.number == cast.wish)
            {
                self.wish = None;
            }
        }
    }

    pub(super) fn status(&mut self, status: Status) {
        let Some(visit) = &mut self.visit else { return };
        visit.status = Some((status.clone(), unix_time()));
        let Some(cast) = &visit.cast else { return };
        if cast.progress == Progress::Opening {
            return;
        }
        let session = status.session.as_ref();
        if session.is_none_or(|session| session.sid != cast.sid) {
            // It ended while we were away.
            let theirs = session.is_some_and(|session| session.owner.as_str() != self.me);
            return self.over(theirs.then_some(Note::Replaced));
        }
        if status.state != PlaybackState::Error {
            return self.see_if_up();
        }
        let (code, message) = status.error.unwrap_or((ErrorCode::Internal, String::new()));
        // A file that the display could not fetch goes another way before anyone hears of it.
        let has_files = visit
            .caps
            .as_ref()
            .is_some_and(|caps| caps.modes.contains(&Mode::File));
        if code == ErrorCode::LoadFailed && cast.served.is_some() && has_files {
            return self.send_file_over_channel();
        }
        let failure = refused(&Refusal::new(code, &message));
        self.broke(failure);
    }

    pub(super) fn closed_by_display(&mut self, sid: &SessionId, reason: &CloseReason) {
        let Some(cast) = self.cast(sid) else { return };
        let up = cast.is_up();
        match reason {
            CloseReason::Ended | CloseReason::Done => self.over(None),
            CloseReason::Replaced => self.over(Some(Note::Replaced)),
            CloseReason::Stopped => self.over(Some(Note::Stopped)),
            CloseReason::Receiver => self.over(Some(Note::StoppedThere)),
            CloseReason::Timeout if up => self.over(Some(Note::TimedOut)),
            CloseReason::Timeout => self.broke(Failure::new(Reason::NoPath)),
            _ => self.broke(Failure::new(Reason::Unexpected).because("the cast was closed")),
        }
    }

    /// Our cast is over, and the display knows that already.
    fn over(&mut self, note: Option<Note>) {
        let Some(cast) = self.visit.as_mut().and_then(|visit| visit.cast.take()) else {
            return;
        };
        if self
            .wish
            .as_ref()
            .is_some_and(|wish| wish.number == cast.wish)
        {
            self.wish = None;
        }
        cast.let_go();
        self.note = note;
    }

    /// Our cast failed, before or after it could be seen.
    fn broke(&mut self, mut failure: Failure) {
        let Some(cast) = self.visit.as_ref().and_then(|visit| visit.cast.as_ref()) else {
            return;
        };
        if failure.reason == Reason::NoPath && cast.is_up() {
            failure.reason = Reason::ConnectionLost;
        }
        // Most links that a display cannot play lead to a page with the film in it.
        if failure.reason == Reason::Format && matches!(cast.content, Content::Link { .. }) {
            failure.mode = Some("url");
        }
        self.end_cast();
        self.fail(failure);
    }

    /// Takes our cast off the display.
    pub(super) fn end_cast(&mut self) {
        let Some(cast) = self.visit.as_mut().and_then(|visit| visit.cast.take()) else {
            return;
        };
        self.close_session(cast.sid.clone());
        cast.let_go();
    }

    fn close_session(&mut self, sid: SessionId) {
        if let Some(visit) = &mut self.visit {
            let close = Body::SessionClose {
                sid,
                reason: CloseReason::Done,
            };
            visit.request(close, Asked::Nothing);
        }
    }

    pub(super) fn stop(&mut self) {
        self.note = None;
        if self
            .visit
            .as_ref()
            .is_some_and(|visit| visit.cast.is_some())
        {
            self.wish = None;
            self.end_cast();
        } else {
            self.control(Body::Stop { sid: None });
        }
    }

    /// A mirror is paused here: the display keeps the last picture. Everything else is
    /// paused there.
    pub(super) fn set_paused(&mut self, paused: bool) {
        if let Some(cast) = self.visit.as_mut().and_then(|visit| visit.cast.as_mut())
            && cast.is_mirror()
        {
            cast.held = paused;
            if let Some(peer) = cast.connection.as_ref().and_then(|c| c.peer.as_ref()) {
                peer.hold(paused);
            }
            return;
        }
        self.control(if paused {
            Body::Pause { sid: None }
        } else {
            Body::Play { sid: None }
        });
    }
}

fn failure_of(error: &CommandError) -> Failure {
    match error {
        CommandError::Refused(refusal) => refused(refusal),
        CommandError::NoAnswer => Failure::new(Reason::Timeout),
        CommandError::TooLong => Failure::new(Reason::LoadFailed).because(error),
        CommandError::Ended => Failure::new(Reason::Cancelled),
    }
}

fn refused(refusal: &Refusal) -> Failure {
    let reason = match refusal.code {
        ErrorCode::NotSupported => Reason::NotSupported,
        ErrorCode::Busy => Reason::Busy,
        ErrorCode::NoSession => Reason::NothingOn,
        ErrorCode::LoadFailed => Reason::LoadFailed,
        ErrorCode::Format => Reason::Format,
        ErrorCode::Drm => Reason::Protected,
        ErrorCode::RtcFailed => Reason::NoPath,
        _ => Reason::Unexpected,
    };
    Failure::new(reason)
        .because(&refusal.message)
        .retry_after(refusal.retry_after)
}
