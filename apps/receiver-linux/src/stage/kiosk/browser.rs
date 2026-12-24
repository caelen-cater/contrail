//! Runs `cog`, the browser that shows our own UI page or someone else's, and
//! brings it back when it goes away. Pages are changed over the session bus with
//! `cogctl`, which keeps the old page up until the new one has something to show.

use std::net::{TcpStream, ToSocketAddrs};
use std::os::unix::process::CommandExt;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use anyhow::Context;
use rustix::process::{
    Pid, PidfdFlags, Signal, kill_process_group, pidfd_open, set_parent_process_death_signal,
};
use smithay_client_toolkit::reexports::calloop::channel::Sender;
use smithay_client_toolkit::reexports::calloop::generic::Generic;
use smithay_client_toolkit::reexports::calloop::{Interest, LoopHandle, Mode, PostAction};

use super::{Kiosk, Message};

/// More options for cog, separated by spaces. `cog --help-all` lists them.
const MORE_OPTIONS: &str = "CONTRAIL_COG_OPTIONS";
const FIRST_RETRY: Duration = Duration::from_millis(300);
const LAST_RETRY: Duration = Duration::from_secs(30);
/// After running this long, a crash counts as the first one again.
const SETTLED: Duration = Duration::from_secs(60);
const ASK_AGAIN: Duration = Duration::from_secs(5);
/// The receiver's own server is either up or about to be.
const ASK_OURS_AGAIN: Duration = Duration::from_millis(200);
/// How often `cogctl` may fail before cog is started afresh.
const PATIENCE: u32 = 4;
/// A page that takes this share of the memory is started again.
const RUNAWAY: f32 = 0.8;
const TIME_TO_QUIT: Duration = Duration::from_millis(1500);

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Page {
    pub url: String,
    pub from: From,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum From {
    /// The receiver itself.
    Us,
    /// Someone else, as the home screen.
    Home,
    /// Someone else, for a while. What was there before stays until it is ready.
    Show,
}

pub(super) struct Browser {
    handle: LoopHandle<'static, Kiosk>,
    messages: Sender<Message>,
    size: (u32, u32),
    want: Option<Page>,
    /// What cog was last told to show.
    shown: Option<Page>,
    cog: Option<(Child, Instant)>,
    control: Option<(Child, Act)>,
    next: Option<(Instant, Act)>,
    crashes: u32,
    refusals: u32,
    /// Counts the questions to servers, so that late answers can be told apart.
    question: u64,
    waiting: bool,
}

/// Something to do about the page.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Act {
    Open,
    Reload,
}

impl Browser {
    pub fn new(
        handle: LoopHandle<'static, Kiosk>,
        messages: Sender<Message>,
        size: (u32, u32),
    ) -> Self {
        Self {
            handle,
            messages,
            size,
            want: None,
            shown: None,
            cog: None,
            control: None,
            next: None,
            crashes: 0,
            refusals: 0,
            question: 0,
            waiting: false,
        }
    }

    pub fn set_size(&mut self, size: (u32, u32)) {
        self.size = size;
    }

    /// The page that is up, or on its way.
    pub fn shows(&self, page: &Page) -> bool {
        self.shown.as_ref() == Some(page)
    }

    /// The host that the wanted page is on, while it does not answer.
    pub fn waits_for(&self) -> Option<String> {
        self.want
            .as_ref()
            .filter(|page| self.waiting && page.from != From::Us)
            .and_then(|page| host(&page.url))
            .map(|(host, _)| host)
    }

    pub fn open(&mut self, page: Page) {
        if self.want.as_ref() == Some(&page) && (self.shows(&page) || self.waiting) {
            return;
        }
        self.want = Some(page);
        self.waiting = false;
        self.act(Act::Open);
    }

    pub fn reload(&mut self) {
        self.act(Act::Reload);
    }

    pub fn restart(&mut self) {
        if self.cog.is_some() {
            self.stop();
            self.act(Act::Open);
        }
    }

    /// Takes the page away, and everything it used.
    pub fn stop(&mut self) {
        self.shown = None;
        if let Some((mut cog, _)) = self.cog.take() {
            end(&mut cog);
        }
    }

    pub fn deadline(&self) -> Option<Instant> {
        self.next.map(|(at, _)| at)
    }

    pub fn advance(&mut self, now: Instant) {
        if let Some((_, act)) = self.next.take_if(|(at, _)| *at <= now) {
            self.act(act);
        }
    }

    /// The page's server is asked first. An error page would stay up all day, and a
    /// reload while the network is down would lose the page that is there.
    fn act(&mut self, act: Act) {
        self.next = None;
        self.question += 1;
        let Some(page) = &self.want else { return };
        let Some(address) = host(&page.url) else {
            self.carry_out(act);
            return;
        };
        let (messages, question) = (self.messages.clone(), self.question);
        let asked = std::thread::Builder::new()
            .name("page-check".into())
            .spawn(move || {
                let _ = messages.send(Message::PageIsThere {
                    question,
                    act,
                    there: answers(&address),
                });
            });
        if asked.is_err() {
            self.carry_out(act);
        }
    }

    pub fn page_is_there(&mut self, question: u64, act: Act, there: bool) {
        if question != self.question {
            return;
        }
        if there {
            self.waiting = false;
            self.carry_out(act);
        } else if act == Act::Open {
            self.waiting = true;
            let from = self.want.as_ref().map(|page| page.from);
            if from == Some(From::Home) {
                self.stop();
            }
            self.next = Some((
                Instant::now()
                    + if from == Some(From::Us) {
                        ASK_OURS_AGAIN
                    } else {
                        ASK_AGAIN
                    },
                act,
            ));
        } else {
            tracing::info!("the page's server does not answer, so the page is left as it is");
        }
    }

    fn carry_out(&mut self, act: Act) {
        let Some(page) = self.want.clone() else {
            return;
        };
        let done = if self.cog.is_none() {
            self.start(&page.url)
        } else {
            match act {
                Act::Open => self.tell(&["open", &page.url], act),
                Act::Reload => self.tell(&["reload"], act),
            }
        };
        match done {
            Ok(()) => self.shown = Some(page),
            Err(error) => {
                tracing::error!("{error:#}");
                self.next = Some((Instant::now() + LAST_RETRY, Act::Open));
            }
        }
    }

    fn start(&mut self, url: &str) -> anyhow::Result<()> {
        let mut command = Command::new("cog");
        command
            // Nobody goes back to the last page, so it need not be kept.
            .args([
                "--platform=wl",
                "--bg-color=black",
                "--webprocess-failure=exit",
                "--enable-page-cache=false",
            ])
            .env("COG_PLATFORM_WL_VIEW_FULLSCREEN", "1")
            .env("COG_PLATFORM_WL_VIEW_WIDTH", self.size.0.to_string())
            .env("COG_PLATFORM_WL_VIEW_HEIGHT", self.size.1.to_string());
        if let Some(jar) = cookie_jar() {
            command.arg(format!("--cookie-jar=sqlite:{}", jar.display()));
        }
        if let Some(memory) = memory() {
            command.args([
                format!("--web-mem-limit={memory}"),
                format!("--web-kill-threshold={RUNAWAY}"),
            ]);
        }
        if let Ok(more) = std::env::var(MORE_OPTIONS) {
            command.args(more.split_whitespace());
        }
        command.arg("--").arg(url);
        let cog = self
            .spawn(command)
            .context("could not start cog. It is in the package of the same name")?;
        // When the machine runs out of memory, the page goes and not the receiver.
        let _ = std::fs::write(format!("/proc/{}/oom_score_adj", cog.id()), "500");
        self.cog = Some((cog, Instant::now()));
        Ok(())
    }

    fn tell(&mut self, words: &[&str], act: Act) -> anyhow::Result<()> {
        let mut command = Command::new("cogctl");
        command.args(words);
        if let Some((mut old, _)) = self.control.take() {
            end(&mut old);
        }
        let control = self.spawn(command).context("could not start cogctl")?;
        self.control = Some((control, act));
        Ok(())
    }

    /// Starts a program that does not outlive the receiver, and reports its end.
    fn spawn(&self, mut command: Command) -> anyhow::Result<Child> {
        command.stdin(Stdio::null()).process_group(0);
        // SAFETY: a single system call, which may be made between fork and exec.
        unsafe {
            command.pre_exec(|| Ok(set_parent_process_death_signal(Some(Signal::TERM))?));
        }
        let child = command.spawn()?;
        let exited = pidfd_open(pid(&child), PidfdFlags::empty())?;
        let source = Generic::new(exited, Interest::READ, Mode::Level);
        self.handle
            .insert_source(source, |_, _: &mut _, kiosk: &mut Kiosk| {
                kiosk.browser.look_after();
                Ok(PostAction::Remove)
            })
            .map_err(|error| anyhow::anyhow!("{error}"))?;
        Ok(child)
    }

    /// One of the programs has ended.
    fn look_after(&mut self) {
        if let Some((control, act)) = &mut self.control
            && let Ok(Some(status)) = control.try_wait()
        {
            let act = *act;
            self.control = None;
            if status.success() {
                self.refusals = 0;
            } else {
                self.refused(act);
            }
        }
        if let Some((cog, since)) = &mut self.cog
            && let Ok(Some(status)) = cog.try_wait()
        {
            let ran = since.elapsed();
            let _ = kill_process_group(pid(cog), Signal::KILL);
            self.cog = None;
            self.shown = None;
            self.crashes = if ran > SETTLED { 0 } else { self.crashes + 1 };
            let wait = LAST_RETRY
                .min(FIRST_RETRY * 2u32.saturating_pow(self.crashes.saturating_sub(1).min(10)));
            tracing::warn!(%status, ran = ?ran, wait = ?wait, "cog has ended, starting it again");
            self.next = Some((Instant::now() + wait, Act::Open));
        }
    }

    /// Cog takes a moment after its start before it listens. If it never does, there
    /// may be no session bus, and a new cog with the right page does the same job.
    fn refused(&mut self, act: Act) {
        self.refusals += 1;
        if self.refusals < PATIENCE {
            self.next = Some((Instant::now() + Duration::from_millis(400), act));
            return;
        }
        tracing::warn!("cog does not listen, starting it again");
        self.refusals = 0;
        self.stop();
        self.act(Act::Open);
    }
}

impl Drop for Browser {
    fn drop(&mut self) {
        if let Some((mut control, _)) = self.control.take() {
            end(&mut control);
        }
        self.stop();
    }
}

fn pid(child: &Child) -> Pid {
    Pid::from_child(child)
}

/// Ends a program and everything it started.
fn end(child: &mut Child) {
    let group = pid(child);
    let _ = kill_process_group(group, Signal::TERM);
    let deadline = Instant::now() + TIME_TO_QUIT;
    while Instant::now() < deadline {
        if !matches!(child.try_wait(), Ok(None)) {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    let _ = kill_process_group(group, Signal::KILL);
    let _ = child.wait();
}

/// Lets the owner stay signed in to a page, such as a dashboard, over a restart.
fn cookie_jar() -> Option<PathBuf> {
    let data = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/share"))
        })?;
    let folder = data.join("contrail");
    std::fs::create_dir_all(&folder).ok()?;
    Some(folder.join("cookies.sqlite"))
}

/// What WebKit takes as all the memory there is, in MiB. These are its own numbers.
/// Saying them is what lets it end a page that keeps growing, see `RUNAWAY`.
fn memory() -> Option<u64> {
    let info = std::fs::read_to_string("/proc/meminfo").ok()?;
    let total: u64 = info
        .lines()
        .find_map(|line| line.strip_prefix("MemTotal:"))?
        .split_whitespace()
        .next()?
        .parse()
        .ok()?;
    Some((total / 1024).min(3072))
}

/// The host and port of a web address.
fn host(url: &str) -> Option<(String, u16)> {
    let (scheme, rest) = url.split_once("://")?;
    let port = if scheme.eq_ignore_ascii_case("https") {
        443
    } else {
        80
    };
    let authority = rest.split(['/', '?', '#']).next()?;
    let address = authority.rsplit('@').next()?;
    let (host, given) = match address.strip_prefix('[') {
        Some(six) => six.split_once(']')?,
        None => address
            .split_once(':')
            .map_or((address, ""), |(host, port)| (host, port)),
    };
    let port = given.trim_start_matches(':').parse().unwrap_or(port);
    (!host.is_empty()).then(|| (host.to_owned(), port))
}

fn answers((host, port): &(String, u16)) -> bool {
    let Ok(addresses) = (host.as_str(), *port).to_socket_addrs() else {
        return false;
    };
    addresses
        .take(4)
        .any(|address| TcpStream::connect_timeout(&address, Duration::from_secs(3)).is_ok())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_server_of_a_page() {
        for (url, expected) in [
            ("https://example.org/board?x=1", Some(("example.org", 443))),
            ("http://example.org", Some(("example.org", 80))),
            ("HTTP://10.0.0.7:3000/d/abc", Some(("10.0.0.7", 3000))),
            (
                "https://me:pass@example.org:8443#top",
                Some(("example.org", 8443)),
            ),
            ("http://[fe80::1]:8080/", Some(("fe80::1", 8080))),
            ("http://[fe80::1]/", Some(("fe80::1", 80))),
            ("https://", None),
            ("nonsense", None),
        ] {
            assert_eq!(
                host(url),
                expected.map(|(host, port): (&str, u16)| (host.to_owned(), port)),
                "{url}"
            );
        }
    }

    #[test]
    fn asks_whether_a_server_is_there() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        assert!(answers(&("localhost".into(), port)));
        drop(listener);
        assert!(!answers(&("localhost".into(), port)));
        assert!(!answers(&("nothing.invalid".into(), 80)));
    }
}
