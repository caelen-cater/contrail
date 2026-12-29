//! The one session a receiver can have (PROTOCOL.md section 11).
//!
//! The stage knows devices and not channels. It takes requests from senders and
//! reports from the media player, and gives orders to the player.

use std::collections::VecDeque;

use crate::{
    Millis,
    ids::{DeviceId, SessionId},
    message::{
        Caps, CloseReason, ErrorCode, Hidden, MAX_URL, MediaLoad, MediaSource, Mode, PlaybackState,
        Refusal, RtcDescription, RtcIce, SessionOpen, Status, StatusMedia, StatusSession, Volume,
    },
    text::{MAX_TITLE, clean},
};

const FIRST_MEDIA: Millis = 30_000;
const ENDED_STAYS: Millis = 3_000;
const ERROR_STAYS: Millis = 10_000;
const IDLE_MEDIA: Millis = 60 * 60 * 1000;
const NO_DATA: Millis = 30_000;
const RTC_FIRST: Millis = 30_000;
const RTC_DOWN: Millis = 15_000;
const EARLY_ICE: usize = 64;

/// An order for the media player.
#[derive(Clone, Debug, PartialEq, Eq)]
#[allow(clippy::large_enum_variant)]
pub enum PlayerOrder {
    /// A cast begins. Turn the display on and hide the home screen.
    Open {
        /// The session.
        sid: SessionId,
        /// What kind of cast.
        mode: Mode,
        /// Whose.
        owner: DeviceId,
        /// The name of that sender.
        owner_name: String,
        /// What to show.
        title: Option<String>,
    },
    /// Load something, in place of what there was.
    Load(LoadOrder),
    /// Play.
    Play,
    /// Pause.
    Pause,
    /// Go to a position.
    Seek {
        /// Milliseconds.
        position: Millis,
    },
    /// Set the volume.
    Volume(Volume),
    /// Answer this offer with `rtc_answer`, or with `rtc_refuse`.
    RtcOffer(RtcDescription),
    /// A candidate that belongs to the current offer.
    RtcIce(RtcIce),
    /// The engine has given up on the media. Stop it. The session stays for a few
    /// seconds, so that people can read what went wrong.
    Halt {
        /// Why.
        code: ErrorCode,
    },
    /// The cast is over.
    Close {
        /// The session.
        sid: SessionId,
        /// Why.
        reason: CloseReason,
    },
}

/// What to load.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LoadOrder {
    /// Counts up. Put it in the player's reports, so that a late one about something
    /// else is not taken for this.
    pub load: u64,
    /// The session.
    pub sid: SessionId,
    /// What to play.
    pub source: MediaSource,
    /// MIME type.
    pub mime: Option<String>,
    /// What to show.
    pub title: Option<String>,
    /// The URL of a picture.
    pub poster: Option<String>,
    /// Where to start, in milliseconds.
    pub start_at: Millis,
    /// Load without playing.
    pub paused: bool,
}

impl LoadOrder {
    /// Whether to show one picture and leave it.
    pub fn is_image(&self) -> bool {
        self.mime.as_deref().is_some_and(is_image)
    }
}

/// What the media player is doing.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PlayerState {
    /// Nothing is shown yet.
    Loading,
    /// Playing.
    Playing,
    /// Paused.
    Paused,
    /// Waiting for data.
    Buffering,
    /// At the end.
    Ended,
    /// It cannot go on.
    Error {
        /// `LoadFailed`, `Format`, `Drm`, `RtcFailed` or `Internal`.
        code: ErrorCode,
        /// Plain English, for logs.
        message: String,
    },
}

/// A report from the media player. Report every change, and the position about once
/// a second. Fields that are `None` stay as they were.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PlayerUpdate {
    /// The number in the [`LoadOrder`] this is about.
    pub load: Option<u64>,
    /// What the player is doing.
    pub state: PlayerState,
    /// Milliseconds.
    pub position: Option<Millis>,
    /// Milliseconds.
    pub duration: Option<Millis>,
    /// Whether this is a live stream.
    pub live: Option<bool>,
    /// Whether it can seek. Without this, anything that has a length and is not live
    /// can.
    pub seekable: Option<bool>,
}

impl PlayerUpdate {
    /// A report of nothing but a state.
    pub fn new(state: PlayerState) -> Self {
        Self {
            load: None,
            state,
            position: None,
            duration: None,
            live: None,
            seekable: None,
        }
    }
}

struct Session {
    sid: SessionId,
    mode: Mode,
    owner: DeviceId,
    owner_name: String,
    title: Option<String>,
    state: PlaybackState,
    error: Option<(ErrorCode, String)>,
    media: Option<Media>,
    rtc: Rtc,
    /// Whether senders want it to play, once it can.
    wants_play: bool,
    /// The last order to play or pause that the player has not confirmed.
    ordered: Option<bool>,
    /// Whether the player last said that it plays or that it is paused, whatever it had to load since.
    played: Option<bool>,
    seek_later: Option<Millis>,
    /// Until when the first `media.load` or `rtc.offer` has to come.
    first_media_by: Option<Millis>,
    /// When `ended` or `error` is over.
    over_at: Option<Millis>,
    /// Since when nothing moves, a page not counted.
    still_since: Option<Millis>,
    /// Until when some data has to come.
    data_by: Option<Millis>,
}

struct Media {
    load: u64,
    title: Option<String>,
    poster: Option<String>,
    mime: Option<String>,
    image: bool,
    duration: Option<Millis>,
    live: bool,
    seekable: bool,
    position: Millis,
    position_at: Millis,
}

#[derive(Default)]
struct Rtc {
    generation: u64,
    /// The session in this receiver's last answer, which names the connection behind it.
    connection: Option<String>,
    /// Candidates that came before the offer they belong to.
    early: Vec<RtcIce>,
    up: bool,
    was_up: bool,
    /// Whether the player says itself when the connection comes up and goes down.
    is_told: bool,
    fail_at: Option<Millis>,
}

/// A session that is over.
pub(super) struct Over {
    pub sid: SessionId,
    pub owner: DeviceId,
    pub reason: CloseReason,
}

pub(super) struct Stage {
    session: Option<Session>,
    /// Since when a page from the local API covers everything.
    page_since: Option<Millis>,
    display_off: bool,
    volume: Volume,
    next_load: u64,
    pub orders: VecDeque<PlayerOrder>,
}

type Answer = Result<(), Refusal>;

fn refuse(code: ErrorCode, message: &str) -> Refusal {
    Refusal::new(code, message)
}

fn no_session() -> Refusal {
    refuse(ErrorCode::NoSession, "there is no such session")
}

fn busy(owner: &str) -> Refusal {
    Refusal {
        owner: Some(owner.to_owned()),
        ..refuse(ErrorCode::Busy, "someone else is casting")
    }
}

impl Session {
    fn is_over(&self) -> bool {
        matches!(self.state, PlaybackState::Ended | PlaybackState::Error)
    }

    fn is_image(&self) -> bool {
        self.media.as_ref().is_some_and(|media| media.image)
    }

    /// The media that `play`, `pause` and `seek` are about.
    fn controls(&mut self) -> Result<&mut Media, Refusal> {
        if self.mode == Mode::Mirror {
            return Err(refuse(
                ErrorCode::NotSupported,
                "a mirror cannot be paused or moved",
            ));
        }
        if self.is_over() {
            return Err(no_session());
        }
        self.media.as_mut().ok_or_else(no_session)
    }

    fn fail(&mut self, now: Millis, code: ErrorCode, message: &str) {
        self.enter(now, PlaybackState::Error);
        self.error = Some((code, message.to_owned()));
    }

    fn enter(&mut self, now: Millis, state: PlaybackState) {
        let before = std::mem::replace(&mut self.state, state);
        if before == state {
            return;
        }
        let still =
            state == PlaybackState::Paused || (state == PlaybackState::Playing && self.is_image());
        self.still_since = still.then_some(now);
        let waits = matches!(state, PlaybackState::Loading | PlaybackState::Buffering);
        self.data_by = (waits && self.mode == Mode::Url).then_some(now + NO_DATA);
        self.over_at = match state {
            PlaybackState::Ended => Some(now + ENDED_STAYS),
            PlaybackState::Error => Some(now + ERROR_STAYS),
            _ => None,
        };
        if state != PlaybackState::Error {
            self.error = None;
        }
        if self.is_over() {
            self.rtc.fail_at = None;
            self.seek_later = None;
        }
    }
}

impl Stage {
    pub fn new(volume: Volume) -> Self {
        Self {
            session: None,
            page_since: None,
            display_off: false,
            volume,
            next_load: 1,
            orders: VecDeque::new(),
        }
    }

    pub fn owner(&self) -> Option<&DeviceId> {
        self.session.as_ref().map(|session| &session.owner)
    }

    /// Whether time adds to the position.
    pub fn is_moving(&self) -> bool {
        self.session.as_ref().is_some_and(|session| {
            session.state == PlaybackState::Playing
                && session.media.as_ref().is_some_and(|m| !m.image)
        })
    }

    /// Whether a cast is running that needs its sender's device.
    pub fn is_streaming(&self) -> bool {
        self.session
            .as_ref()
            .is_some_and(|session| session.mode != Mode::Url && !session.is_over())
    }

    fn session(&mut self, sid: Option<&SessionId>) -> Result<&mut Session, Refusal> {
        self.session
            .as_mut()
            .filter(|session| sid.is_none_or(|sid| *sid == session.sid))
            .ok_or_else(no_session)
    }

    /// The session, if `from` is its owner. Section 11: first the `sid`, then who asks.
    fn owned(&mut self, from: &DeviceId, sid: &SessionId) -> Result<&mut Session, Refusal> {
        let session = self.session(Some(sid))?;
        if session.owner == *from {
            Ok(session)
        } else {
            Err(busy(&session.owner_name))
        }
    }

    // ------------------------------------------------------------ requests

    /// `session.open`. Gives the session that made room, if there was one.
    pub fn open(
        &mut self,
        now: Millis,
        from: &DeviceId,
        name: &str,
        request: SessionOpen,
        caps: &Caps,
    ) -> Result<Option<Over>, Refusal> {
        if let Some(session) = &self.session {
            let own = session.owner == *from;
            if own && session.sid == request.sid {
                return Ok(None);
            }
            if !own && !session.is_over() && request.takeover.as_ref() != Some(&session.sid) {
                return Err(busy(&session.owner_name));
            }
        }
        if matches!(request.mode, Mode::Other(_)) || !caps.modes.contains(&request.mode) {
            return Err(refuse(
                ErrorCode::NotSupported,
                "this receiver does not have that mode",
            ));
        }
        let over = self.end(CloseReason::Replaced);
        let title = request
            .title
            .map(|title| clean(&title, MAX_TITLE))
            .filter(|title| !title.is_empty());
        let session = self.begin(request.sid, request.mode, from, name, title);
        session.first_media_by = Some(now + FIRST_MEDIA);
        Ok(over)
    }

    /// A cast that came in another way than this protocol, and plays already. Its owner is
    /// `id`, which is the receiver itself, so nobody can act for it here. It asks nobody
    /// whether it may replace something, so it does not: then this is refused.
    pub fn open_other(
        &mut self,
        id: &DeviceId,
        sid: SessionId,
        name: &str,
    ) -> Result<Option<Over>, Refusal> {
        if let Some(session) = self.session.as_ref().filter(|session| !session.is_over()) {
            return Err(busy(&session.owner_name));
        }
        let over = self.end(CloseReason::Replaced);
        let session = self.begin(sid, Mode::Mirror, id, name, None);
        session.state = PlaybackState::Playing;
        session.rtc.connected();
        Ok(over)
    }

    fn begin(
        &mut self,
        sid: SessionId,
        mode: Mode,
        owner: &DeviceId,
        owner_name: &str,
        title: Option<String>,
    ) -> &mut Session {
        self.orders.push_back(PlayerOrder::Open {
            sid: sid.clone(),
            mode: mode.clone(),
            owner: owner.clone(),
            owner_name: owner_name.to_owned(),
            title: title.clone(),
        });
        self.session.insert(Session {
            sid,
            mode,
            owner: owner.clone(),
            owner_name: owner_name.to_owned(),
            title,
            state: PlaybackState::Connecting,
            error: None,
            media: None,
            rtc: Rtc::default(),
            wants_play: true,
            ordered: None,
            played: None,
            seek_later: None,
            first_media_by: None,
            over_at: None,
            still_since: None,
            data_by: None,
        })
    }

    pub fn load(
        &mut self,
        now: Millis,
        from: &DeviceId,
        mut request: MediaLoad,
        caps: &Caps,
    ) -> Answer {
        let covered = self.page_since.is_some();
        let load = self.next_load;
        let session = self.owned(from, &request.sid)?;
        match (&request.source, &session.mode) {
            (_, Mode::Mirror) => {
                return Err(refuse(
                    ErrorCode::NotSupported,
                    "a mirror does not load anything",
                ));
            }
            (MediaSource::Url(url), Mode::Url) if is_web_url(url) => {}
            (MediaSource::File { .. }, Mode::File) => {}
            (MediaSource::Url(_), Mode::Url) => {
                return Err(refuse(
                    ErrorCode::BadRequest,
                    "the URL has to be http or https",
                ));
            }
            _ => {
                return Err(refuse(
                    ErrorCode::BadRequest,
                    "the source does not fit the session's mode",
                ));
            }
        }
        if request
            .poster
            .as_ref()
            .is_some_and(|poster| !is_web_url(poster))
        {
            return Err(refuse(
                ErrorCode::BadRequest,
                "the poster has to be http or https",
            ));
        }
        if request.mime.as_ref().is_some_and(|mime| !plays(caps, mime)) {
            return Err(refuse(
                ErrorCode::Format,
                "this receiver does not play that type",
            ));
        }
        // Only a guess, so it comes after the check.
        request.mime = request.mime.or_else(|| picture_type(&request.source));
        let title = request
            .title
            .map(|title| clean(&title, MAX_TITLE))
            .filter(|title| !title.is_empty());
        let title = title.or_else(|| session.title.clone());
        let start_at = request.start_at.unwrap_or(0);
        session.media = Some(Media {
            load,
            title: title.clone(),
            poster: request.poster.clone(),
            image: request.mime.as_deref().is_some_and(is_image),
            mime: request.mime.clone(),
            duration: None,
            live: false,
            seekable: false,
            position: start_at,
            position_at: now,
        });
        session.first_media_by = None;
        session.wants_play = !request.paused;
        session.ordered = None;
        session.played = None;
        session.seek_later = None;
        // From `loading` to `loading` is a new start too.
        session.state = PlaybackState::Connecting;
        session.enter(now, PlaybackState::Loading);
        if session.mode == Mode::File && !session.rtc.up {
            // The offer may come after this, or never.
            session.rtc.fail_at = Some(now + RTC_FIRST);
        }
        let order = LoadOrder {
            load,
            sid: request.sid,
            source: request.source,
            mime: request.mime,
            title,
            poster: request.poster,
            start_at,
            paused: request.paused || covered,
        };
        self.next_load += 1;
        self.orders.push_back(PlayerOrder::Load(order));
        Ok(())
    }

    pub fn play(&mut self, sid: Option<&SessionId>, play: bool) -> Answer {
        let session = self.session(sid)?;
        if session.controls()?.image && !play {
            return Err(refuse(
                ErrorCode::NotSupported,
                "a still image cannot be paused",
            ));
        }
        session.wants_play = play;
        self.steer();
        Ok(())
    }

    pub fn seek(&mut self, sid: Option<&SessionId>, position: Millis) -> Answer {
        let session = self.session(sid)?;
        let waits = matches!(
            session.state,
            PlaybackState::Loading | PlaybackState::Buffering
        );
        let media = session.controls()?;
        if waits {
            session.seek_later = Some(position);
        } else if media.seekable {
            let position = media
                .duration
                .map_or(position, |duration| position.min(duration));
            self.orders.push_back(PlayerOrder::Seek { position });
        } else {
            return Err(refuse(ErrorCode::NotSupported, "this cannot seek"));
        }
        Ok(())
    }

    pub fn set_volume(&mut self, level: Option<u8>, muted: Option<bool>, caps: &Caps) -> Answer {
        if level.is_none() && muted.is_none() {
            return Err(refuse(
                ErrorCode::BadRequest,
                "there is neither a level nor muted",
            ));
        }
        if !caps.volume {
            return Err(refuse(
                ErrorCode::NotSupported,
                "this receiver has no volume",
            ));
        }
        self.volume = Volume {
            level: level.unwrap_or(self.volume.level),
            muted: muted.unwrap_or(self.volume.muted),
        };
        self.orders.push_back(PlayerOrder::Volume(self.volume));
        Ok(())
    }

    pub fn offer(&mut self, now: Millis, from: &DeviceId, offer: RtcDescription) -> Answer {
        let session = self.owned(from, &offer.sid)?;
        if session.mode == Mode::Url {
            return Err(refuse(
                ErrorCode::NotSupported,
                "a URL cast has no media connection",
            ));
        }
        if offer.generation <= session.rtc.generation {
            return Err(refuse(
                ErrorCode::BadRequest,
                "gen has to be higher than the last one",
            ));
        }
        session.rtc.generation = offer.generation;
        session.first_media_by = None;
        if session.is_over() && session.mode == Mode::Mirror {
            session.enter(now, PlaybackState::Connecting);
            session.rtc.was_up = false;
        }
        if !session.is_over() {
            let limit = now + RTC_FIRST;
            // A connection that is down already does not get more time by another offer.
            let lost = session.rtc.fail_at.filter(|_| session.rtc.was_up);
            session.rtc.fail_at = Some(lost.map_or(limit, |at| at.min(limit)));
        }
        let early = std::mem::take(&mut session.rtc.early);
        let (now_due, still_early) = early
            .into_iter()
            .filter(|ice| ice.generation >= offer.generation)
            .partition(|ice| ice.generation == offer.generation);
        session.rtc.early = still_early;
        self.orders.push_back(PlayerOrder::RtcOffer(offer));
        let now_due: Vec<RtcIce> = now_due;
        self.orders
            .extend(now_due.into_iter().map(PlayerOrder::RtcIce));
        Ok(())
    }

    /// The player has answered the current offer.
    pub fn answered(&mut self, sdp: &str) {
        let Some(session) = &mut self.session else {
            return;
        };
        let rtc = &mut session.rtc;
        let connection = session_of(sdp);
        if connection.is_none() || connection != rtc.connection {
            rtc.up = false;
        } else if rtc.up {
            // The player goes on with the connection it had, which never went down, so
            // there is nothing that it will report.
            rtc.fail_at = None;
        }
        rtc.connection = connection;
    }

    pub fn ice(&mut self, from: &DeviceId, ice: RtcIce) -> Answer {
        let session = self.owned(from, &ice.sid)?;
        if ice.generation == session.rtc.generation {
            self.orders.push_back(PlayerOrder::RtcIce(ice));
        } else if ice.generation > session.rtc.generation && session.rtc.early.len() < EARLY_ICE {
            session.rtc.early.push(ice);
        }
        Ok(())
    }

    /// The `gen` that answers and candidates of the receiver may have.
    pub fn generation(&self) -> Option<(&SessionId, u64)> {
        self.session
            .as_ref()
            .map(|session| (&session.sid, session.rtc.generation))
    }

    pub fn stop(&mut self, sid: Option<&SessionId>) -> Result<Option<Over>, Refusal> {
        self.session(sid)?;
        Ok(self.end(CloseReason::Stopped))
    }

    pub fn close(&mut self, from: &DeviceId, sid: &SessionId) -> Result<Option<Over>, Refusal> {
        self.owned(from, sid)?;
        Ok(self.end(CloseReason::Done))
    }

    /// Ends the session, if there is one.
    pub fn end(&mut self, reason: CloseReason) -> Option<Over> {
        let session = self.session.take()?;
        self.orders.push_back(PlayerOrder::Close {
            sid: session.sid.clone(),
            reason: reason.clone(),
        });
        Some(Over {
            sid: session.sid,
            owner: session.owner,
            reason,
        })
    }

    // ------------------------------------------------------------ the player

    /// Makes the player do what senders want, as far as a page allows.
    fn steer(&mut self) {
        let covered = self.page_since.is_some();
        let Some(session) = &mut self.session else {
            return;
        };
        let playing = match session.state {
            PlaybackState::Playing => true,
            PlaybackState::Paused => false,
            _ => return,
        };
        if session.mode == Mode::Mirror || session.media.is_none() || session.is_image() {
            return;
        }
        let should = session.wants_play && !covered;
        if session.ordered.unwrap_or(playing) != should {
            session.ordered = Some(should);
            self.orders.push_back(if should {
                PlayerOrder::Play
            } else {
                PlayerOrder::Pause
            });
        }
    }

    pub fn report(&mut self, now: Millis, update: PlayerUpdate) {
        let covered = self.page_since.is_some();
        let Some(session) = &mut self.session else {
            return;
        };
        if session.is_over() {
            return;
        }
        if let Some(load) = update.load
            && session
                .media
                .as_ref()
                .is_none_or(|media| media.load != load)
        {
            return;
        }
        if let Some(media) = &mut session.media {
            media.live = update.live.unwrap_or(media.live);
            media.duration = update.duration.or(media.duration).filter(|_| !media.live);
            let seekable = media.duration.is_some() && !media.live;
            media.seekable = update.seekable.unwrap_or(media.seekable || seekable);
            if let Some(position) = update.position {
                media.position = position;
            } else if session.state == PlaybackState::Playing {
                media.position = media
                    .position
                    .saturating_add(now.saturating_sub(media.position_at));
            }
            media.position_at = now;
        } else if session.mode != Mode::Mirror {
            // Nothing is loaded, so there is nothing to report but a failure.
            if let PlayerState::Error { code, message } = update.state {
                session.fail(now, code, &message);
            }
            return;
        }
        let state = match update.state {
            PlayerState::Loading if session.mode == Mode::Mirror => PlaybackState::Connecting,
            PlayerState::Loading => PlaybackState::Loading,
            PlayerState::Playing => PlaybackState::Playing,
            PlayerState::Paused => PlaybackState::Paused,
            PlayerState::Buffering => PlaybackState::Buffering,
            PlayerState::Ended => PlaybackState::Ended,
            PlayerState::Error { code, message } => return session.fail(now, code, &message),
        };
        if let PlaybackState::Playing | PlaybackState::Paused = state {
            let playing = state == PlaybackState::Playing;
            // Loading in between does not hide it: that is when people press the button most.
            let moved = session
                .played
                .replace(playing)
                .is_some_and(|before| before != playing);
            if session.ordered == Some(playing) {
                session.ordered = None;
            } else if moved && session.ordered.is_none() && !covered {
                // Someone used the display's own controls.
                session.wants_play = playing;
            }
            // A film goes on from what has been read ahead when its sender is gone, so this
            // says nothing about the connection once the player does.
            if session.mode != Mode::Url && playing && !session.rtc.is_told {
                session.rtc.connected();
            }
        }
        session.enter(now, state);
        if matches!(state, PlaybackState::Playing | PlaybackState::Paused)
            && let Some(position) = session.seek_later.take()
            && session.media.as_ref().is_some_and(|media| media.seekable)
        {
            self.orders.push_back(PlayerOrder::Seek { position });
        }
        self.steer();
    }

    /// Some media data has come.
    pub fn data(&mut self, now: Millis) {
        if let Some(by) = self
            .session
            .as_mut()
            .and_then(|session| session.data_by.as_mut())
        {
            *by = now + NO_DATA;
        }
    }

    /// The media connection of a mirror or a file cast has come up or gone down.
    pub fn rtc_connected(&mut self, now: Millis, up: bool) {
        let Some(session) = &mut self.session else {
            return;
        };
        if session.mode == Mode::Url || session.is_over() {
            return;
        }
        session.rtc.is_told = true;
        if up {
            session.rtc.connected();
        } else if std::mem::replace(&mut session.rtc.up, false) {
            let limit = now + RTC_DOWN;
            session.rtc.fail_at = Some(session.rtc.fail_at.map_or(limit, |at| at.min(limit)));
        }
        if session.mode == Mode::Mirror && session.rtc.was_up {
            session.enter(
                now,
                if up {
                    PlaybackState::Playing
                } else {
                    PlaybackState::Buffering
                },
            );
        }
    }

    pub fn volume_is(&mut self, volume: Volume) {
        self.volume = volume;
    }

    /// A page from the local API covers the display, or is gone.
    pub fn cover(&mut self, now: Millis, covered: bool) {
        match (self.page_since, covered) {
            (None, true) => self.page_since = Some(now),
            (Some(since), false) => {
                self.page_since = None;
                // Time under a page does not count.
                if let Some(still) = self.session.as_mut().and_then(|s| s.still_since.as_mut()) {
                    *still += now - since.max(*still);
                }
            }
            _ => {}
        }
        self.steer();
    }

    pub fn display(&mut self, on: bool) {
        self.display_off = !on;
    }

    // ------------------------------------------------------------ time and status

    pub fn tick(&mut self, now: Millis) -> Option<Over> {
        let covered = self.page_since.is_some();
        let session = self.session.as_mut()?;
        let due = |at: Option<Millis>| at.is_some_and(|at| at <= now);
        if due(session.over_at) {
            let failed = session.state == PlaybackState::Error;
            return self.end(if failed {
                CloseReason::Error
            } else {
                CloseReason::Ended
            });
        }
        let still = session
            .still_since
            .filter(|_| !covered)
            .map(|since| since + IDLE_MEDIA);
        if due(session.first_media_by) || due(still) {
            return self.end(CloseReason::Timeout);
        }
        let failure = if due(session.data_by) {
            Some((ErrorCode::LoadFailed, "no data came for 30 seconds"))
        } else if due(session.rtc.fail_at) {
            Some((
                ErrorCode::RtcFailed,
                "the media connection did not come up, or was lost",
            ))
        } else {
            None
        };
        if let Some((code, message)) = failure {
            session.fail(now, code.clone(), message);
            self.orders.push_back(PlayerOrder::Halt { code });
        }
        None
    }

    pub fn deadline(&self) -> Option<Millis> {
        let session = self.session.as_ref()?;
        let still = session.still_since.filter(|_| self.page_since.is_none());
        [
            session.over_at,
            session.first_media_by,
            still.map(|since| since + IDLE_MEDIA),
            session.data_by,
            session.rtc.fail_at,
        ]
        .into_iter()
        .flatten()
        .min()
    }

    /// Everything a `status` says, for the owner. The caller sets `rev`.
    pub fn status(&self, now: Millis) -> Status {
        let Some(session) = &self.session else {
            return Status {
                rev: 0,
                state: PlaybackState::Idle,
                session: None,
                media: None,
                volume: self.volume,
                hidden: None,
                error: None,
            };
        };
        let playing = session.state == PlaybackState::Playing;
        let media = match &session.media {
            Some(media) => {
                let since = if playing {
                    now.saturating_sub(media.position_at)
                } else {
                    0
                };
                let position = media.position.saturating_add(since);
                Some(StatusMedia {
                    title: media.title.clone(),
                    poster: media.poster.clone(),
                    mime: media.mime.clone(),
                    duration: media.duration.filter(|_| !media.image),
                    position: match (media.image, media.duration) {
                        (true, _) => 0,
                        (false, Some(duration)) => position.min(duration),
                        (false, None) => position,
                    },
                    live: media.live && !media.image,
                    seekable: media.seekable && !media.image,
                })
            }
            None if session.mode == Mode::Mirror && session.rtc.was_up => Some(StatusMedia {
                title: session.title.clone(),
                poster: None,
                mime: None,
                duration: None,
                position: 0,
                live: true,
                seekable: false,
            }),
            None => None,
        };
        let hidden = match (self.page_since, self.display_off) {
            (Some(_), _) => Some(Hidden::Page),
            (None, true) => Some(Hidden::DisplayOff),
            (None, false) => None,
        };
        Status {
            rev: 0,
            state: session.state,
            session: Some(StatusSession {
                sid: session.sid.clone(),
                mode: session.mode.clone(),
                owner: session.owner.clone(),
                owner_name: session.owner_name.clone(),
            }),
            media,
            volume: self.volume,
            hidden,
            error: session.error.clone(),
        }
    }
}

impl Rtc {
    fn connected(&mut self) {
        self.up = true;
        self.was_up = true;
        self.fail_at = None;
    }
}

/// The number of the session in the `o=` line. A peer connection keeps it for as long as it
/// lives (RFC 8829, section 5.2.1).
fn session_of(sdp: &str) -> Option<String> {
    let origin = sdp.lines().find_map(|line| line.strip_prefix("o="))?;
    Some(origin.split(' ').nth(1)?.to_owned())
}

/// Whether a URL is one the receiver may be asked to fetch.
fn is_web_url(url: &str) -> bool {
    let rest = url.split_once("://").filter(|(scheme, _)| {
        scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https")
    });
    let plain = !url.chars().any(|c| c.is_control() || c.is_whitespace());
    url.len() <= MAX_URL
        && plain
        && rest.is_some_and(|(_, rest)| !rest.is_empty() && !rest.starts_with('/'))
}

/// A MIME type without its parameters.
fn is_image(mime: &str) -> bool {
    essence(mime).starts_with("image/")
}

/// The type of a picture, from the end of its address or name. Nobody presses stop on
/// a picture, so the receiver has to know one when the sender does not say.
fn picture_type(source: &MediaSource) -> Option<String> {
    let name = match source {
        MediaSource::Url(url) => url.split(['?', '#']).next().unwrap_or_default(),
        MediaSource::File { name, .. } => name,
    };
    let (_, extension) = name.rsplit_once('.')?;
    match extension.to_ascii_lowercase().as_str() {
        "jpg" | "jpeg" => Some("image/jpeg".to_owned()),
        known @ ("png" | "webp" | "gif" | "bmp") => Some(format!("image/{known}")),
        _ => None,
    }
}

fn essence(mime: &str) -> String {
    mime.split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase()
}

/// Whether a receiver lists a MIME type. One that lists none has not said.
fn plays(caps: &Caps, mime: &str) -> bool {
    let mime = essence(mime);
    caps.mime.is_empty() || caps.mime.iter().any(|known| essence(known) == mime)
}
