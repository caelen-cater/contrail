//! The kiosk on a display that is not there: labwc without a screen, real cog,
//! real GStreamer, screenshots with grim and key presses with wtype.
//!
//! It needs those programs, so it is not part of a normal test run. `run.sh` runs
//! it in a container. Where they are installed:
//!
//!     cargo test -p contrail-receiver --no-default-features --features kiosk \
//!       --test kiosk -- --ignored --nocapture
//!
//! With `CONTRAIL_KIOSK_TEST_PICTURES=<folder>` it keeps a picture of the display
//! for everything it waited for, and of what was there when it gave up.
#![cfg(feature = "kiosk")]

use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, mpsc};
use std::time::{Duration, Instant};

use contrail_receiver::config::{Corner, Size};
use contrail_receiver::director::Phase;
use contrail_receiver::media::{self, MediaEvent, Player, Volume};
use contrail_receiver::stage::{
    self, Ask, CornerCode, Kind, Notice, Order, Overlay, Prompt, StageEvent, StageOptions, Started,
};
use contrail_receiver::web::Shown;
use gst::prelude::*;
use tokio::sync::mpsc::UnboundedReceiver;

const INSIDE: &str = "CONTRAIL_KIOSK_TEST_REPORT";
const PICTURES: &str = "CONTRAIL_KIOSK_TEST_PICTURES";
const WIDTH: usize = 1280;
const HEIGHT: usize = 720;

/// A row that the approval prompt covers and nothing else does: the card stands
/// six hundredths of the height above the foot, and this is a little higher.
const PROMPT_FOOT: usize = HEIGHT - 53;

const FILM: &str = "videotestsrc pattern=green is-live=true \
                    ! video/x-raw,width=1920,height=1080,framerate=30/1 ! identity";

type Colour = [u8; 3];
const OURS: Colour = [0, 128, 128];
const THEIRS: Colour = [240, 230, 200];
const NEWS: Colour = [120, 30, 80];
const BLACK: Colour = [0, 0, 0];
const GREEN: Colour = [0, 255, 0];
const BLUE: Colour = [0, 0, 255];
const SIGNAL: Colour = [20, 184, 166];
/// The words on the overlay's dark glass.
const INK: Colour = [242, 247, 250];

#[test]
#[ignore = "needs labwc, cog, grim and wtype. See run.sh"]
fn kiosk() {
    if let Some(report) = std::env::var_os(INSIDE) {
        let outcome = std::panic::catch_unwind(inside);
        std::fs::write(report, if outcome.is_ok() { "passed" } else { "failed" }).unwrap();
        return;
    }
    let folder = tempfile::tempdir().unwrap();
    let report = folder.path().join("report");
    let labwc = Path::new(env!("CARGO_MANIFEST_DIR")).join("packaging/labwc");
    let again = format!(
        "{} --ignored --exact --nocapture kiosk",
        std::env::current_exe().unwrap().display()
    );
    let status = Command::new("dbus-run-session")
        .args(["labwc", "-C"])
        .arg(labwc)
        .args(["-S", &again])
        .envs([
            ("WLR_BACKENDS", "headless"),
            ("WLR_RENDERER", "pixman"),
            ("WLR_LIBINPUT_NO_DEVICES", "1"),
        ])
        .env("XDG_RUNTIME_DIR", folder.path())
        .env("HOME", folder.path())
        .env(INSIDE, &report)
        .status()
        .unwrap();
    assert!(status.success());
    assert_eq!(
        std::fs::read_to_string(&report).unwrap_or_default(),
        "passed"
    );
}

fn inside() {
    gst::init().unwrap();
    let pages = serve();
    let (events, inbox) = tokio::sync::mpsc::unbounded_channel();
    let (ready, started) = mpsc::channel();
    let ui_url = format!("http://127.0.0.1:{pages}/ours");
    let options = StageOptions {
        ui_url,
        fullscreen: true,
        events,
        ready: Box::new(move |started| ready.send(started).unwrap()),
    };
    let running = std::thread::spawn(move || stage::run(Kind::Kiosk, options));
    let started = started.recv_timeout(Duration::from_secs(10)).unwrap();

    let mut kiosk = Kiosk {
        started,
        inbox,
        overlay: Overlay::default(),
        pages,
    };
    kiosk.shows_our_page_and_then_theirs();
    kiosk.puts_the_code_in_every_corner();
    kiosk.plays_over_their_page_and_asks();
    kiosk.turns_what_was_filmed_with_an_upright_phone();
    kiosk.brings_back_the_browser();
    kiosk.shows_a_page_over_a_cast();
    kiosk.shows_the_pictures_of_another_program();
    kiosk.has_a_home_screen_of_its_own_while_theirs_is_not_there();

    let Kiosk { started, .. } = kiosk;
    (started.control)(Order::Quit);
    drop(started);
    running.join().unwrap().unwrap();
    // They are gone or ending, and someone still has to collect them.
    let deadline = Instant::now() + Duration::from_secs(1);
    while processes("cog") + processes("WPEWebProcess") + processes("bwrap") > 0 {
        assert!(
            Instant::now() < deadline,
            "the browser outlived the receiver"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
}

struct Kiosk {
    started: Started,
    inbox: UnboundedReceiver<StageEvent>,
    overlay: Overlay,
    pages: u16,
}

impl Kiosk {
    fn order(&self, order: Order) {
        (self.started.control)(order);
    }

    fn overlay(&mut self, change: impl FnOnce(&mut Overlay)) {
        change(&mut self.overlay);
        self.order(Order::Overlay(Box::new(self.overlay.clone())));
    }

    fn page(&self, name: &str) -> String {
        format!("http://127.0.0.1:{}/{name}", self.pages)
    }

    /// The next event that is not just a key press.
    fn event(&mut self) -> StageEvent {
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            match self.inbox.try_recv() {
                Ok(StageEvent::Input) => {}
                Ok(event) => return event,
                Err(_) if Instant::now() > deadline => panic!("the stage said nothing"),
                Err(_) => std::thread::sleep(Duration::from_millis(5)),
            }
        }
    }

    fn shows_our_page_and_then_theirs(&mut self) {
        until("our own page", |screen| screen.is(640, 360, OURS));
        self.order(Order::Home(Some(self.page("theirs"))));
        until("their page", |screen| screen.is(640, 360, THEIRS));
    }

    fn puts_the_code_in_every_corner(&mut self) {
        let edge = 4 * HEIGHT / 100;
        for (corner, x, y) in [
            (Corner::TopLeft, edge, edge),
            (Corner::TopRight, WIDTH - edge, edge),
            (Corner::BottomLeft, edge, HEIGHT - edge),
            (Corner::BottomRight, WIDTH - edge, HEIGHT - edge),
        ] {
            let mut widths = Vec::new();
            for size in [Size::Small, Size::Medium, Size::Large] {
                let code = CornerCode {
                    code: Some(["K7".into(), "4M9X".into()]),
                    site: Some("contrail.sh".into()),
                    qr: Some(
                        (0..37)
                            .map(|y| {
                                (0..37)
                                    .map(|x| if (x * y) % 3 == 0 { '1' } else { '0' })
                                    .collect()
                            })
                            .collect(),
                    ),
                    corner,
                    size,
                };
                self.overlay(|overlay| overlay.corner = Some(code));
                // Just inside the card's outer side, clear of its round corner.
                let inward = |at: usize, middle: usize, by: usize| {
                    if at < middle { at + by } else { at - by }
                };
                let (x, y) = (inward(x, WIDTH / 2, 5), inward(y, HEIGHT / 2, 44));
                std::thread::sleep(Duration::from_millis(250));
                let screen = until("the code", |screen| screen.glass(x, y));
                assert!(
                    screen.is(640, 360, THEIRS),
                    "the rest of the page is not covered"
                );
                let glass: Vec<_> = (0..WIDTH).filter(|x| screen.glass(*x, y)).collect();
                widths.push(glass[glass.len() - 1] - glass[0]);
            }
            assert!(
                widths.is_sorted() && widths[0] < widths[2],
                "{corner:?}: {widths:?}"
            );
        }
        self.overlay(|overlay| overlay.corner = None);
        until("their page without the code", |screen| {
            screen.is(WIDTH - edge - 5, HEIGHT - edge - 44, THEIRS)
        });
    }

    fn plays_over_their_page_and_asks(&mut self) {
        let asked = Instant::now();
        self.overlay(|overlay| {
            (overlay.phase, overlay.by) = (Phase::Starting, Some("Sam's laptop".into()))
        });
        let screen = until("half a curtain", |screen| screen.is(200, 600, BLACK));
        if asked.elapsed() < Duration::from_millis(450) {
            assert!(
                screen.is(1200, 600, THEIRS),
                "the curtain comes from the left"
            );
        }
        assert_eq!(self.event(), StageEvent::Shown(Shown::Black));
        assert!(look().is(1200, 200, BLACK));

        let video = self.play(FILM);
        std::thread::sleep(Duration::from_millis(300));
        assert!(
            look().is(1200, 200, BLACK),
            "nothing of the video before it is wanted"
        );
        self.order(Order::Video(true));
        self.overlay(|overlay| overlay.phase = Phase::Live);
        assert_eq!(self.event(), StageEvent::Shown(Shown::Cast));
        until("the video", |screen| {
            screen.is(200, 100, GREEN) && screen.is(1200, 600, GREEN)
        });

        self.ask(Ask::Buttons);
        // A button of the colour of the signal, on a card that ends above the foot of the display.
        until("the prompt", |screen| {
            screen.has(SIGNAL) && screen.glass(640, PROMPT_FOOT)
        });
        std::thread::sleep(Duration::from_millis(600));
        press(&["Right", "Return"]);
        assert_eq!(
            self.event(),
            StageEvent::Answer {
                id: "someone".into(),
                allow: true,
                remember: false
            }
        );
        self.ask(Ask::Number("47".into()));
        // No button any more, and a number in large digits.
        until("the number", |screen| {
            !screen.has(SIGNAL) && screen.has(INK) && screen.glass(640, PROMPT_FOOT)
        });
        press(&["Return"]);
        self.overlay(|overlay| {
            overlay.approval = None;
            overlay.notice = Some(Notice {
                problem: true,
                text: "This display can’t play that format.".into(),
            });
        });
        until("the notice", |screen| {
            screen.is(640, PROMPT_FOOT, GREEN) && screen.glass(640, 47)
        });
        assert!(
            self.inbox
                .try_recv()
                .is_ok_and(|event| event == StageEvent::Input),
            "a number is not answered with a key"
        );
        while self.inbox.try_recv().is_ok() {}
        self.overlay(|overlay| overlay.notice = None);

        self.overlay(|overlay| overlay.phase = Phase::Ending);
        assert_eq!(self.event(), StageEvent::Shown(Shown::Black));
        self.order(Order::Video(false));
        self.overlay(|overlay| overlay.phase = Phase::Home);
        assert_eq!(self.event(), StageEvent::Shown(Shown::Home));
        assert!(look().is(1200, 600, THEIRS));
        video.set_state(gst::State::Null).unwrap();
    }

    /// Phones store a film as their sensor lies, and say how to turn it.
    fn turns_what_was_filmed_with_an_upright_phone(&mut self) {
        let video = self.play(
            "videotestsrc pattern=green is-live=true ! video/x-raw,width=640,height=720 \
             ! videobox right=-640 fill=blue ! taginject tags=image-orientation=rotate-90",
        );
        self.overlay(|overlay| overlay.phase = Phase::Starting);
        assert_eq!(self.event(), StageEvent::Shown(Shown::Black));
        self.order(Order::Video(true));
        self.overlay(|overlay| overlay.phase = Phase::Live);
        assert_eq!(self.event(), StageEvent::Shown(Shown::Cast));
        // What was on the left is above now, and there is nothing at the sides.
        until("the film upright", |screen| {
            screen.is(640, 100, GREEN)
                && screen.is(640, 620, BLUE)
                && screen.is(300, 360, BLACK)
                && screen.is(980, 360, BLACK)
        });
        self.overlay(|overlay| overlay.phase = Phase::Ending);
        assert_eq!(self.event(), StageEvent::Shown(Shown::Black));
        self.order(Order::Video(false));
        self.overlay(|overlay| overlay.phase = Phase::Home);
        assert_eq!(self.event(), StageEvent::Shown(Shown::Home));
        video.set_state(gst::State::Null).unwrap();
    }

    fn has_a_home_screen_of_its_own_while_theirs_is_not_there(&mut self) {
        let later = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = later.local_addr().unwrap().port();
        // It takes connections and hangs up, as a server that is only just starting.
        let is_up = Arc::new(AtomicBool::new(false));
        let up = is_up.clone();
        std::thread::spawn(move || serve_on(&later, &up));
        self.order(Order::Home(Some(format!("http://127.0.0.1:{port}/news"))));
        assert_eq!(self.event(), StageEvent::HomePage { loaded: false });
        until("our own page in its place", |screen| {
            screen.is(640, 360, OURS)
        });
        is_up.store(true, Ordering::Relaxed);
        until("their page after all", |screen| screen.is(640, 360, NEWS));
        assert_eq!(self.event(), StageEvent::HomePage { loaded: true });
    }

    fn brings_back_the_browser(&mut self) {
        Command::new("pkill")
            .args(["-KILL", "-x", "cog"])
            .status()
            .unwrap();
        until("nothing", |screen| screen.is(640, 360, BLACK));
        until("their page again", |screen| screen.is(640, 360, THEIRS));
    }

    fn shows_a_page_over_a_cast(&mut self) {
        let video = self.play(FILM);
        self.overlay(|overlay| overlay.phase = Phase::Starting);
        assert_eq!(self.event(), StageEvent::Shown(Shown::Black));
        self.order(Order::Video(true));
        self.overlay(|overlay| overlay.phase = Phase::Live);
        assert_eq!(self.event(), StageEvent::Shown(Shown::Cast));
        until("the video", |screen| screen.is(1200, 600, GREEN));

        self.order(Order::Show(Some("http://127.0.0.1:9/not-there".into())));
        std::thread::sleep(Duration::from_millis(1500));
        assert!(
            look().is(1200, 600, GREEN),
            "the cast stays while the page does not answer"
        );
        self.order(Order::Show(Some(self.page("news"))));
        until("the page over the cast", |screen| {
            screen.is(200, 600, NEWS) && screen.is(1200, 600, NEWS)
        });
        self.order(Order::Show(None));
        until("the cast again", |screen| screen.is(1200, 600, GREEN));
        video.set_state(gst::State::Null).unwrap();
    }

    /// As the owner's UxPlay hands them over, from a phone that is held upright.
    fn shows_the_pictures_of_another_program(&mut self) {
        let folder = tempfile::tempdir().unwrap();
        let socket = folder.path().join("video");
        let other = gst::parse::launch(&format!(
            "videotestsrc pattern=green is-live=true \
             ! video/x-raw,format=I420,width=720,height=1280,framerate=30/1 \
             ! unixfdsink sync=false async=false socket-path=\"{}\"",
            socket.display()
        ))
        .unwrap();
        other.set_state(gst::State::Playing).unwrap();
        while !socket.exists() {
            std::thread::sleep(Duration::from_millis(10));
        }

        let (events, mut inbox) = tokio::sync::mpsc::unbounded_channel();
        let volume = Volume {
            level: 100,
            muted: false,
        };
        let output = self.started.output.clone();
        let player = Player::new(output, media::probe(), volume, events);
        self.overlay(|overlay| overlay.phase = Phase::Starting);
        assert_eq!(self.event(), StageEvent::Shown(Shown::Black));
        player.watch(&socket).unwrap();
        self.order(Order::Video(true));
        self.overlay(|overlay| overlay.phase = Phase::Live);
        assert_eq!(self.event(), StageEvent::Shown(Shown::Cast));
        until("a phone's screen", |screen| {
            screen.is(640, 30, GREEN)
                && screen.is(640, 690, GREEN)
                && screen.is(200, 360, BLACK)
                && screen.is(1080, 360, BLACK)
        });
        assert_eq!(inbox.blocking_recv().unwrap().event, MediaEvent::FirstFrame);

        // The program is stopped, and the last picture stays until the curtain is down.
        other.set_state(gst::State::Null).unwrap();
        assert_eq!(inbox.blocking_recv().unwrap().event, MediaEvent::Ended);
        self.overlay(|overlay| overlay.phase = Phase::Ending);
        assert_eq!(self.event(), StageEvent::Shown(Shown::Black));
        self.order(Order::Video(false));
        player.stop();
        self.overlay(|overlay| overlay.phase = Phase::Home);
        assert_eq!(self.event(), StageEvent::Shown(Shown::Home));
        until("their page after the phone", |screen| {
            screen.is(640, 360, THEIRS)
        });
    }

    fn ask(&mut self, ask: Ask) {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64;
        let id = if ask == Ask::Buttons {
            "someone"
        } else {
            "another"
        };
        self.overlay(|overlay| {
            overlay.approval = Some(Prompt {
                id: id.into(),
                name: "Kim’s phone".into(),
                ask,
                expires_at: now + 60_000,
                waiting: 0,
            })
        });
    }

    /// Straight into the sink that the player would get.
    fn play(&self, pictures: &str) -> gst::Element {
        let pipeline = gst::Pipeline::new();
        let source = gst::parse::bin_from_description(pictures, true).unwrap();
        let sink = self.started.output.sink().unwrap();
        pipeline.add(&source).unwrap();
        pipeline.add(&sink).unwrap();
        source.link(&sink).unwrap();
        pipeline.set_state(gst::State::Playing).unwrap();
        pipeline.upcast()
    }
}

struct Screen {
    width: usize,
    pixels: Vec<u8>,
}

impl Screen {
    fn is(&self, x: usize, y: usize, colour: Colour) -> bool {
        let at = (y * self.width + x) * 3;
        near(&self.pixels[at..at + 3], colour)
    }

    /// The dark glass that every part of the overlay is made of. Its shadow is not as dark.
    fn glass(&self, x: usize, y: usize) -> bool {
        let at = (y * self.width + x) * 3;
        self.pixels[at..at + 3].iter().all(|channel| *channel < 70)
    }

    /// Writes what was seen into the folder that `CONTRAIL_KIOSK_TEST_PICTURES` names,
    /// for someone to look at when a check fails or the overlay has a new look.
    fn keep(&self, what: &str) {
        static NEXT: AtomicUsize = AtomicUsize::new(1);
        let Some(folder) = std::env::var_os(PICTURES) else {
            return;
        };
        let name =
            format!("{:02} {what}.ppm", NEXT.fetch_add(1, Ordering::Relaxed)).replace(' ', "-");
        let mut picture = format!(
            "P6 {} {} 255\n",
            self.width,
            self.pixels.len() / 3 / self.width
        )
        .into_bytes();
        picture.extend_from_slice(&self.pixels);
        if let Err(error) = std::fs::write(Path::new(&folder).join(name), picture) {
            eprintln!("could not keep a picture of {what}: {error}");
        }
    }

    /// Whether there is a fair amount of a colour.
    fn has(&self, colour: Colour) -> bool {
        self.pixels
            .as_chunks::<3>()
            .0
            .iter()
            .filter(|pixel| near(*pixel, colour))
            .count()
            > 1000
    }
}

fn near(pixel: &[u8], colour: Colour) -> bool {
    pixel.iter().zip(colour).all(|(a, b)| a.abs_diff(b) < 12)
}

fn look() -> Screen {
    let output = Command::new("grim")
        .args(["-t", "ppm", "-"])
        .output()
        .unwrap();
    // "P6 1280 720 255", with line breaks, and then the pixels.
    let mut words = output.stdout.splitn(4, |byte| byte.is_ascii_whitespace());
    let mut number = || {
        std::str::from_utf8(words.next().unwrap())
            .unwrap()
            .to_owned()
    };
    assert_eq!(number(), "P6");
    let width: usize = number().parse().unwrap();
    let height: usize = number().parse().unwrap();
    assert_eq!((width, height), (WIDTH, HEIGHT));
    let pixels = output.stdout[output.stdout.len() - width * height * 3..].to_vec();
    Screen { width, pixels }
}

fn until(what: &str, matches: impl Fn(&Screen) -> bool) -> Screen {
    let deadline = Instant::now() + Duration::from_secs(12);
    loop {
        let screen = look();
        if matches(&screen) {
            screen.keep(what);
            return screen;
        }
        if Instant::now() > deadline {
            screen.keep(&format!("never {what}"));
            panic!("never saw {what}");
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// One run of wtype for all of them. It brings a keyboard of its own, which the
/// receiver has to notice before the first key.
fn press(keys: &[&str]) {
    let mut command = Command::new("wtype");
    for key in keys {
        command.args(["-s", "300", "-k", key]);
    }
    assert!(command.status().unwrap().success());
    std::thread::sleep(Duration::from_millis(100));
}

fn processes(name: &str) -> usize {
    let output = Command::new("pgrep")
        .args(["-c", "-x", name])
        .stdout(Stdio::piped())
        .output()
        .unwrap();
    String::from_utf8(output.stdout)
        .unwrap()
        .trim()
        .parse()
        .unwrap()
}

/// Pages of one colour each.
fn serve() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || serve_on(&listener, &Arc::new(AtomicBool::new(true))));
    port
}

fn serve_on(listener: &TcpListener, is_up: &Arc<AtomicBool>) {
    for stream in listener.incoming() {
        let Ok(mut stream) = stream else { continue };
        let is_up = is_up.clone();
        std::thread::spawn(move || {
            let mut request = [0; 2048];
            let length = stream.read(&mut request).unwrap_or(0);
            if !is_up.load(Ordering::Relaxed) {
                return;
            }
            let request = String::from_utf8_lossy(&request[..length]);
            let [r, g, b] = match request.split(' ').nth(1) {
                Some("/ours") => OURS,
                Some("/news") => NEWS,
                _ => THEIRS,
            };
            let body = format!(
                "<!doctype html><title>page</title><body style=\"margin:0;background:rgb({r},{g},{b})\">"
            );
            let _ = write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
        });
    }
}
