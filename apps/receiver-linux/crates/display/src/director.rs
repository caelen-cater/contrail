//! Decides what is on the display and when it changes hands.
//!
//! The UI page animates between the home screen, black and the cast. Video is
//! put in place or taken away only while the page says it is black, so nobody
//! sees it happen. This is plain state without I/O: events go in, stage orders
//! come out.

use crate::stage::Order;
use crate::web::Shown;

/// How long the page may take before the show goes on without it.
const PATIENCE_MS: u64 = 1600;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Phase {
    Home,
    Starting,
    Live,
    Ending,
}

impl Phase {
    pub fn name(self) -> &'static str {
        match self {
            Self::Home => "home",
            Self::Starting => "starting",
            Self::Live => "live",
            Self::Ending => "ending",
        }
    }

    /// What the page has to show in this phase.
    pub fn wants(self) -> Shown {
        match self {
            Self::Home => Shown::Home,
            Self::Live => Shown::Cast,
            Self::Starting | Self::Ending => Shown::Black,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Cast {
    None,
    /// There is a cast, and nothing to see yet.
    Waiting,
    /// Its first picture is there.
    Ready,
    /// It has no picture. The page stays black and says what is playing.
    SoundOnly,
}

#[derive(Debug)]
pub struct Director {
    cast: Cast,
    video_on: bool,
    /// The picture on the display is of the last cast, or of what this one had on before.
    is_old: bool,
    page: Shown,
    phase: Phase,
    asked_at: Option<u64>,
    home_url: Option<String>,
    /// The page of `home_url` did not load, and there is nothing of it to see.
    home_failed: bool,
    show_url: Option<String>,
    orders: Vec<Order>,
}

impl Director {
    pub fn new(home_url: Option<String>) -> Self {
        let orders = home_url
            .iter()
            .map(|url| Order::Home(Some(url.clone())))
            .collect();
        Self {
            cast: Cast::None,
            video_on: false,
            is_old: false,
            page: Shown::Home,
            phase: Phase::Home,
            asked_at: None,
            home_url,
            home_failed: false,
            show_url: None,
            orders,
        }
    }

    pub fn phase(&self) -> Phase {
        self.phase
    }

    /// Whether someone else's page is under the UI, which then has to be clear.
    pub fn over_a_page(&self) -> bool {
        self.show_url.is_some() || self.home_url.is_some() && !self.home_failed
    }

    /// Until the page of the owner is there, the display has its own home screen.
    pub fn home_page(&mut self, loaded: bool) {
        self.home_failed = !loaded && self.home_url.is_some();
    }

    pub fn home_failed(&self) -> bool {
        self.home_failed
    }

    pub fn cast_started(&mut self, now: u64) {
        self.cast = Cast::Waiting;
        self.is_old = self.video_on;
        self.settle(now);
    }

    pub fn picture_ready(&mut self, now: u64) {
        if self.cast != Cast::None {
            self.cast = Cast::Ready;
            self.settle(now);
        }
    }

    pub fn sound_only(&mut self, now: u64) {
        if self.cast == Cast::Waiting {
            self.cast = Cast::SoundOnly;
            self.settle(now);
        }
    }

    /// The cast failed or starts over. Its last picture goes, and it is still a cast.
    pub fn picture_gone(&mut self, now: u64) {
        if self.cast != Cast::None {
            self.cast_started(now);
        }
    }

    /// Whether video is on the display, or was left there until the page covers it.
    pub fn video_on(&self) -> bool {
        self.video_on
    }

    pub fn cast_ended(&mut self, now: u64) {
        self.cast = Cast::None;
        self.settle(now);
    }

    pub fn page_shows(&mut self, shown: Shown, now: u64) {
        self.page = shown;
        self.settle(now);
    }

    pub fn set_home(&mut self, url: Option<String>) {
        if url != self.home_url {
            self.home_url = url.clone();
            self.home_failed = false;
            self.orders.push(Order::Home(url));
        }
    }

    pub fn set_show(&mut self, url: Option<String>) {
        if url != self.show_url {
            self.show_url = url.clone();
            self.orders.push(Order::Show(url));
        }
    }

    pub fn deadline(&self) -> Option<u64> {
        self.asked_at.map(|at| at + PATIENCE_MS)
    }

    /// A page that crashed or hangs must not keep a cast off the display.
    pub fn tick(&mut self, now: u64) {
        if self.deadline().is_some_and(|deadline| now >= deadline) {
            tracing::warn!(
                phase = self.phase.name(),
                "the page did not answer, going on without it"
            );
            self.page_shows(self.phase.wants(), now);
        }
    }

    pub fn take_orders(&mut self) -> Vec<Order> {
        std::mem::take(&mut self.orders)
    }

    fn settle(&mut self, now: u64) {
        let wants_video = self.cast == Cast::Ready;
        if self.page == Shown::Black {
            if self.video_on && (self.is_old || !wants_video) {
                self.video_on = false;
                self.orders.push(Order::Video(false));
            }
            self.is_old = false;
            if wants_video && !self.video_on {
                self.video_on = true;
                self.orders.push(Order::Video(true));
            }
        }
        let phase = match (self.cast, self.video_on) {
            (Cast::Ready, true) if !self.is_old => Phase::Live,
            (_, true) => Phase::Ending,
            (Cast::None, false) => Phase::Home,
            (Cast::Ready | Cast::Waiting | Cast::SoundOnly, false) => Phase::Starting,
        };
        if phase != self.phase {
            self.phase = phase;
            self.asked_at = Some(now);
        }
        if self.page == self.phase.wants() {
            self.asked_at = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at_home() -> Director {
        Director::new(None)
    }

    fn live() -> Director {
        let mut director = at_home();
        director.cast_started(0);
        director.picture_ready(10);
        director.page_shows(Shown::Black, 500);
        director.page_shows(Shown::Cast, 700);
        director.take_orders();
        director
    }

    #[test]
    fn a_cast_from_start_to_end() {
        let mut d = at_home();
        d.cast_started(0);
        assert_eq!((d.phase(), d.take_orders()), (Phase::Starting, vec![]));
        d.page_shows(Shown::Black, 520);
        assert_eq!(
            (d.phase(), d.take_orders()),
            (Phase::Starting, vec![]),
            "no picture yet"
        );
        d.picture_ready(900);
        assert_eq!(
            (d.phase(), d.take_orders()),
            (Phase::Live, vec![Order::Video(true)])
        );
        d.page_shows(Shown::Cast, 1200);

        d.cast_ended(5000);
        assert_eq!(
            (d.phase(), d.take_orders()),
            (Phase::Ending, vec![]),
            "the video stays until the page is black"
        );
        d.page_shows(Shown::Black, 5200);
        assert_eq!(
            (d.phase(), d.take_orders()),
            (Phase::Home, vec![Order::Video(false)])
        );
        d.page_shows(Shown::Home, 5900);
        assert_eq!(d.deadline(), None);
    }

    #[test]
    fn a_picture_that_comes_first_waits_for_black() {
        let mut d = at_home();
        d.cast_started(0);
        d.picture_ready(50);
        assert_eq!((d.phase(), d.take_orders()), (Phase::Starting, vec![]));
        d.page_shows(Shown::Black, 520);
        assert_eq!(
            (d.phase(), d.take_orders()),
            (Phase::Live, vec![Order::Video(true)])
        );
    }

    #[test]
    fn a_replaced_cast_goes_through_black_and_never_shows_home() {
        let mut d = live();
        d.cast_ended(1000);
        d.cast_started(1000);
        assert_eq!(d.phase(), Phase::Ending);
        d.picture_ready(1100);
        assert_eq!(
            (d.phase(), d.take_orders()),
            (Phase::Ending, vec![]),
            "the new picture came first, and waits for black"
        );
        d.page_shows(Shown::Black, 1200);
        assert_eq!(
            (d.phase(), d.take_orders()),
            (Phase::Live, vec![Order::Video(false), Order::Video(true)])
        );

        let mut d = live();
        d.cast_ended(1000);
        d.cast_started(1000);
        d.page_shows(Shown::Black, 1200);
        assert_eq!(
            (d.phase(), d.take_orders()),
            (Phase::Starting, vec![Order::Video(false)])
        );
        d.picture_ready(1300);
        assert_eq!(
            (d.phase(), d.take_orders()),
            (Phase::Live, vec![Order::Video(true)])
        );
    }

    #[test]
    fn the_next_photo_of_a_cast_goes_through_black_too() {
        let mut d = live();
        d.picture_gone(1000);
        d.picture_ready(1010);
        assert_eq!((d.phase(), d.take_orders()), (Phase::Ending, vec![]));
        d.page_shows(Shown::Black, 1200);
        assert_eq!(
            (d.phase(), d.take_orders()),
            (Phase::Live, vec![Order::Video(false), Order::Video(true)])
        );
        d.page_shows(Shown::Cast, 1500);
        assert_eq!(d.deadline(), None);
    }

    #[test]
    fn a_cast_that_never_had_a_picture_leaves_no_trace() {
        let mut d = at_home();
        d.cast_started(0);
        d.page_shows(Shown::Black, 500);
        d.cast_ended(900);
        assert_eq!((d.phase(), d.take_orders()), (Phase::Home, vec![]));
    }

    #[test]
    fn a_silent_page_does_not_stop_the_show() {
        let mut d = at_home();
        d.cast_started(0);
        d.picture_ready(100);
        d.tick(1599);
        assert_eq!(d.take_orders(), vec![]);
        d.tick(1600);
        assert_eq!(
            (d.phase(), d.take_orders()),
            (Phase::Live, vec![Order::Video(true)])
        );
        d.tick(3200);
        assert_eq!(d.deadline(), None);
    }

    #[test]
    fn music_keeps_the_page_and_no_video() {
        let mut d = at_home();
        d.cast_started(0);
        d.page_shows(Shown::Black, 500);
        d.sound_only(700);
        assert_eq!((d.phase(), d.take_orders()), (Phase::Starting, vec![]));
        d.cast_ended(900);
        assert_eq!(d.phase(), Phase::Home);
    }

    #[test]
    fn pages_are_changed_once() {
        let mut d = Director::new(Some("https://a.example".into()));
        assert!(d.over_a_page());
        assert_eq!(
            d.take_orders(),
            vec![Order::Home(Some("https://a.example".into()))]
        );
        d.set_home(Some("https://a.example".into()));
        assert_eq!(d.take_orders(), vec![]);
        d.home_page(false);
        assert!(!d.over_a_page(), "there is nothing of it to see");
        d.home_page(true);
        assert!(d.over_a_page());
        d.home_page(false);
        d.set_home(None);
        d.set_show(Some("https://b.example".into()));
        assert!(d.over_a_page());
        d.set_show(None);
        assert!(!d.over_a_page());
        assert_eq!(
            d.take_orders(),
            vec![
                Order::Home(None),
                Order::Show(Some("https://b.example".into())),
                Order::Show(None)
            ]
        );
    }
}
