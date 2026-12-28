//! AirPlay, by way of UxPlay (<https://github.com/FDH2/UxPlay>). That is a program by
//! other people, under the GNU General Public License. The owner of a display installs
//! it and switches this on, and it then runs beside the receiver as a program of its
//! own. Nothing of it is in here. All that goes between the two is its command line, its
//! pictures, through a socket that GStreamer has for that, and whether it still runs.
//!
//! It runs while the display is free, and once for each cast: when someone else casts,
//! or someone ends its cast, it is stopped. So this display is in the AirPlay list of a
//! phone only while it can be used, and nobody has to ask that program for anything.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use contrail_core::Millis;
use serde::Serialize;
use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

use crate::config;

/// Who casts, for the people in front of the display and for other senders.
pub const NAME: &str = "AirPlay";
/// The first UxPlay that knows every option used here.
const OLDEST: (u32, u32) = (1, 68);
/// After something went wrong. The owner may be installing it right now.
const TRY_AGAIN: Millis = 30_000;
const TO_START: Duration = Duration::from_secs(15);
const LOOK_EVERY: Duration = Duration::from_secs(1);
/// What fits into the address of a socket.
const LONGEST_SOCKET: usize = 107;

/// Why this display is not in the list, although its owner wants it to be.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", content = "detail", rename_all = "lowercase")]
pub enum Problem {
    /// It is not installed.
    Missing,
    /// It is, in this version, which is too old.
    Old(String),
    /// GStreamer cannot hand pictures from one program to another here.
    Unable,
    /// It ended by itself. These were its last words, unless they were about somebody.
    Ended(String),
}

impl Problem {
    /// For the log, which is passed on more easily than the settings page.
    fn kind(&self) -> &'static str {
        match self {
            Self::Missing => "UxPlay is not installed",
            Self::Old(_) => "this UxPlay is too old",
            Self::Unable => "GStreamer cannot do it here",
            Self::Ended(_) => "UxPlay ended by itself",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum What {
    /// It is in the list. Its pictures will come through this socket.
    Ready(PathBuf),
    /// Whoever cast is not connected any more.
    Left,
    Gone(Problem),
}

/// Something that happened to one run of the program.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Event {
    run: u64,
    pub what: What,
}

pub struct AirPlay {
    events: mpsc::UnboundedSender<Event>,
    /// Where the socket goes, and what the program has to remember.
    folder: PathBuf,
    size: (u32, u32),
    last_run: u64,
    /// The program that ran last. It has to be gone before the next can take its place.
    before: Option<JoinHandle<()>>,
    now: Now,
    /// The last problem that the log has heard of.
    logged: Option<&'static str>,
}

enum Now {
    /// Not wanted, or somebody else has the display.
    Off,
    Starting(Run),
    Ready(Run),
    Casting(Run),
    Failed {
        problem: Problem,
        again_at: Millis,
    },
}

struct Run {
    id: u64,
    /// Dropped, it stops the program.
    orders: mpsc::UnboundedSender<Watch>,
    task: JoinHandle<()>,
}

/// From here on, look whether anybody is still connected.
struct Watch;

impl AirPlay {
    /// `size` is that of the display.
    pub fn new(folder: PathBuf, size: (u32, u32), events: mpsc::UnboundedSender<Event>) -> Self {
        Self {
            events,
            folder,
            size,
            last_run: 0,
            before: None,
            now: Now::Off,
            logged: None,
        }
    }

    /// To be told after everything that happens. `is_free` is whether the display is
    /// there for the taking, or taken by AirPlay itself.
    pub fn settle(&mut self, now: Millis, settings: &config::Settings, is_free: bool) {
        let wanted = settings.airplay.enabled && is_free;
        if let Now::Failed { again_at, .. } = &mut self.now
            && !wanted
        {
            // It is not tried while somebody casts, so nothing is due either.
            *again_at = (*again_at).max(now + TRY_AGAIN);
        }
        let is_time = match &self.now {
            Now::Off => true,
            Now::Failed { again_at, .. } => now >= *again_at,
            Now::Starting(_) | Now::Ready(_) | Now::Casting(_) => false,
        };
        // A problem stays on the settings page for as long as somebody else casts.
        let is_failed = matches!(self.now, Now::Failed { .. });
        if !settings.airplay.enabled || !wanted && !is_failed {
            self.stop();
        } else if wanted && is_time {
            self.start(settings);
        }
    }

    /// Other settings are for the next run, so this one ends.
    pub fn stop(&mut self) {
        match std::mem::replace(&mut self.now, Now::Off) {
            Now::Starting(run) | Now::Ready(run) | Now::Casting(run) => {
                self.before = Some(run.task);
            }
            Now::Off | Now::Failed { .. } => {}
        }
    }

    /// Before this program ends.
    pub async fn finish(&mut self) {
        self.stop();
        if let Some(last) = self.before.take() {
            let _ = last.await;
        }
    }

    pub fn is_ready(&self) -> bool {
        matches!(self.now, Now::Ready(_))
    }

    /// Its first picture is on the display.
    pub fn casts(&mut self) {
        self.now = match std::mem::replace(&mut self.now, Now::Off) {
            Now::Ready(run) => {
                let _ = run.orders.send(Watch);
                Now::Casting(run)
            }
            other => other,
        };
    }

    /// Whether an event still counts, and what to do about it.
    pub fn event(&mut self, now: Millis, event: Event) -> Option<What> {
        let run = match &self.now {
            Now::Starting(run) | Now::Ready(run) | Now::Casting(run) => run.id,
            Now::Off | Now::Failed { .. } => return None,
        };
        if event.run != run {
            return None;
        }
        self.now = match (std::mem::replace(&mut self.now, Now::Off), &event.what) {
            (Now::Starting(run), What::Ready(_)) => {
                tracing::info!("this display is in the AirPlay list of phones nearby");
                self.logged = None;
                Now::Ready(run)
            }
            // After a cast it is free to start at once.
            (Now::Starting(_) | Now::Ready(_), What::Gone(problem)) => {
                if self.logged != Some(problem.kind()) {
                    tracing::warn!("AirPlay does not work: {}", problem.kind());
                    self.logged = Some(problem.kind());
                }
                Now::Failed {
                    problem: problem.clone(),
                    again_at: now + TRY_AGAIN,
                }
            }
            (Now::Casting(_), What::Gone(_)) => Now::Off,
            (other, _) => other,
        };
        Some(event.what)
    }

    /// The pictures did not come through, for a reason of our own.
    pub fn fail(&mut self, now: Millis, detail: String) {
        self.stop();
        self.now = Now::Failed {
            problem: Problem::Ended(detail),
            again_at: now + TRY_AGAIN,
        };
    }

    pub fn deadline(&self) -> Option<Millis> {
        match &self.now {
            Now::Failed { again_at, .. } => Some(*again_at),
            _ => None,
        }
    }

    /// For the settings page.
    pub fn state(&self, settings: &config::AirPlay) -> &'static str {
        match &self.now {
            Now::Off if settings.enabled => "waiting",
            Now::Off => "off",
            Now::Starting(_) => "starting",
            Now::Ready(_) => "ready",
            Now::Casting(_) => "casting",
            Now::Failed { .. } => "failed",
        }
    }

    pub fn problem(&self) -> Option<&Problem> {
        match &self.now {
            Now::Failed { problem, .. } => Some(problem),
            _ => None,
        }
    }

    fn start(&mut self, settings: &config::Settings) {
        self.last_run += 1;
        let run = self.last_run;
        let (orders, inbox) = mpsc::unbounded_channel();
        let before = self.before.take();
        let plan = Plan::new(&self.folder, settings, self.size);
        let events = self.events.clone();
        let task = tokio::spawn(async move {
            if let Some(before) = before {
                let _ = before.await;
            }
            let tell = |what| {
                let _ = events.send(Event { run, what });
            };
            if let Err(problem) = plan.carry_out(inbox, &tell).await {
                tell(What::Gone(problem));
            }
        });
        self.now = Now::Starting(Run {
            id: run,
            orders,
            task,
        });
    }
}

/// Everything about one run.
struct Plan {
    program: String,
    arguments: Vec<String>,
    folder: PathBuf,
    socket: PathBuf,
}

impl Plan {
    fn new(folder: &Path, settings: &config::Settings, (width, height): (u32, u32)) -> Self {
        let socket = folder.join("video");
        // It reads the name of the element that shows the pictures as a piece of a
        // GStreamer pipeline, in which a path can stand in quotes. Its pictures have to be
        // written anew into memory that two programs can share, which is only sure to
        // happen when they change their format on the way.
        let quoted = socket
            .display()
            .to_string()
            .replace('\\', "\\\\")
            .replace('"', "\\\"");
        let show = format!("video/x-raw,format=I420 ! unixfdsink socket-path=\"{quoted}\"");
        // More than this few phones send, and few small computers decode.
        let (long, short) = (width.max(height).max(1), width.min(height));
        let fit = |side: u32| {
            let scale = (1920.0 / f64::from(long)).min(1080.0 / f64::from(short.max(1)));
            (f64::from(side) * scale.min(1.0) / 2.0).round() as u32 * 2
        };
        let config::AirPlay {
            code,
            program,
            arguments,
            ..
        } = &settings.airplay;
        let mut all: Vec<String> = ["-n", &settings.name, "-nh", "-vs", &show, "-vsync", "no"]
            .map(str::to_owned)
            .into();
        all.extend(["-s".into(), format!("{}x{}", fit(width), fit(height))]);
        if let Some(code) = code.as_deref().filter(|code| !code.is_empty()) {
            let file = |name: &str| folder.join(name).display().to_string();
            all.extend(["-pin".into(), code.to_owned()]);
            all.extend(["-key".into(), file("key.pem")]);
            all.extend(["-reg".into(), file("devices")]);
        }
        // The owner has the last word.
        all.extend(arguments.iter().cloned());
        Self {
            program: program.clone(),
            arguments: all,
            folder: folder.to_owned(),
            socket,
        }
    }

    fn command(&self) -> Command {
        let mut command = Command::new(&self.program);
        command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            // The owner's own file of options is for when he runs it himself.
            .env("UXPLAYRC", self.folder.join("options"));
        // It may be a script around the program. All of it ends together.
        #[cfg(unix)]
        command.process_group(0);
        #[cfg(target_os = "linux")]
        // SAFETY: a single system call, which may be made between fork and exec.
        unsafe {
            use rustix::process::{Signal, set_parent_process_death_signal};
            // If this program is killed, nobody else would stop that one.
            command.pre_exec(|| Ok(set_parent_process_death_signal(Some(Signal::KILL))?));
        }
        command
    }

    /// Runs until the orders end, which is no problem, or until there is one.
    async fn carry_out(
        &self,
        mut orders: mpsc::UnboundedReceiver<Watch>,
        tell: &impl Fn(What),
    ) -> Result<(), Problem> {
        if gst::ElementFactory::find("unixfdsrc").is_none() {
            return Err(Problem::Unable);
        }
        self.check_version().await?;
        self.clear_up()
            .map_err(|error| Problem::Ended(error.to_string()))?;
        let mut child = self.spawn(self.command().args(&self.arguments))?;
        let pid = child.id();
        let output = tokio::spawn(last_words(child.stdout.take(), child.stderr.take()));

        let deadline = tokio::time::Instant::now() + TO_START;
        let mut is_ready = false;
        let mut is_watched = false;
        let mut alone = 0;
        let ended = loop {
            let wait = if is_ready {
                LOOK_EVERY
            } else {
                Duration::from_millis(50)
            };
            tokio::select! {
                _ = child.wait() => break true,
                order = orders.recv() => match order {
                    Some(Watch) => is_watched = true,
                    None => break false,
                },
                () = tokio::time::sleep(wait), if !is_ready || is_watched => {
                    if is_ready {
                        // Twice, because a phone may connect once more for something else.
                        alone = if connections(pid) == Some(0) { alone + 1 } else { 0 };
                        if alone == 2 {
                            tell(What::Left);
                        }
                    } else if self.socket.exists() {
                        is_ready = true;
                        tell(What::Ready(self.socket.clone()));
                    } else if tokio::time::Instant::now() >= deadline {
                        break true;
                    }
                }
            }
        };
        stop(&mut child).await;
        // Something it has started itself may hold on to its output for longer.
        let words = tokio::time::timeout(LOOK_EVERY, output).await;
        let words = words.ok().and_then(Result::ok).unwrap_or_default();
        if ended {
            Err(Problem::Ended(words))
        } else {
            Ok(())
        }
    }

    fn spawn(&self, command: &mut Command) -> Result<Child, Problem> {
        command.spawn().map_err(|error| match error.kind() {
            std::io::ErrorKind::NotFound => Problem::Missing,
            _ => Problem::Ended(format!("{} does not start: {error}", self.program)),
        })
    }

    async fn check_version(&self) -> Result<(), Problem> {
        let child = self.spawn(self.command().arg("-v"))?;
        let answer = tokio::time::timeout(TO_START, child.wait_with_output()).await;
        let Ok(Ok(answer)) = answer else {
            return Err(Problem::Ended(String::new()));
        };
        let words = [answer.stdout, answer.stderr].concat();
        match version(&String::from_utf8_lossy(&words)) {
            Some(version) if version < OLDEST => {
                Err(Problem::Old(format!("{}.{}", version.0, version.1)))
            }
            _ => Ok(()),
        }
    }

    /// Makes the folder, for the owner's eyes only, and removes the last run's socket.
    fn clear_up(&self) -> std::io::Result<()> {
        if self.socket.as_os_str().len() > LONGEST_SOCKET {
            return Err(std::io::Error::other(format!(
                "{} is too long for a socket. --state takes a shorter folder",
                self.socket.display()
            )));
        }
        let mut folder = std::fs::DirBuilder::new();
        folder.recursive(true);
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut folder, 0o700);
        folder.create(&self.folder)?;
        std::fs::write(self.folder.join("options"), "")?;
        match std::fs::remove_file(&self.socket) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        }
    }
}

/// Asks first, because the program may have something to write down, such as who has typed
/// the code. It takes about half a second, which nobody waits for.
async fn stop(child: &mut Child) {
    #[cfg(target_os = "linux")]
    if let Some(group) = child
        .id()
        .and_then(|pid| rustix::process::Pid::from_raw(pid.cast_signed()))
    {
        use rustix::process::{Signal, kill_process_group};
        const TO_STOP: Duration = Duration::from_millis(1500);
        let _ = kill_process_group(group, Signal::TERM);
        let _ = tokio::time::timeout(TO_STOP, child.wait()).await;
        let _ = kill_process_group(group, Signal::KILL);
    }
    let _ = child.kill().await;
}

/// `UxPlay 1.68: An open-source AirPlay mirroring server.`
fn version(words: &str) -> Option<(u32, u32)> {
    words.split_whitespace().find_map(|word| {
        let word = word.trim_matches(|c: char| !c.is_ascii_digit());
        let mut numbers = word.split('.').map(str::parse);
        Some((numbers.next()?.ok()?, numbers.next()?.ok()?))
    })
}

/// Reads what a program says, so that it can go on, and keeps only its last line. Nothing
/// is kept from the moment when a phone connects: from then on it is about that phone, with
/// its name and address, and whatever went wrong before that was not the end.
async fn last_words(
    output: Option<impl AsyncRead + Unpin>,
    errors: Option<impl AsyncRead + Unpin>,
) -> String {
    let (Some(output), Some(errors)) = (output, errors) else {
        return String::new();
    };
    let (mut output, mut errors) = (
        BufReader::new(output).lines(),
        BufReader::new(errors).lines(),
    );
    let (mut last, mut open) = (String::new(), (true, true));
    let mut is_about_somebody = false;
    while open.0 || open.1 {
        let line = tokio::select! {
            line = output.next_line(), if open.0 => {
                let line = line.ok().flatten();
                open.0 = line.is_some();
                line
            }
            line = errors.next_line(), if open.1 => {
                let line = line.ok().flatten();
                open.1 = line.is_some();
                line
            }
        };
        if let Some(line) = line.filter(|line| !line.trim().is_empty()) {
            is_about_somebody |= names_somebody(&line);
            last = line.trim().chars().take(200).collect();
        }
    }
    if is_about_somebody {
        last.clear();
    }
    last
}

/// A phone that connects is `Accepted IPv4 client on socket 24` at first, and then
/// `connection request from Somebody's iPhone (iPhone14,3) with deviceID = 02:..`.
fn names_somebody(line: &str) -> bool {
    let line = line.to_lowercase();
    ["client", "connection request", "deviceid"]
        .iter()
        .any(|words| line.contains(words))
}

/// How many devices are connected to a program, or to one that it has started, because it
/// may be a script around the real one. Nothing if this system does not say.
#[cfg(target_os = "linux")]
fn connections(pid: Option<u32>) -> Option<usize> {
    let program = pid?.to_string();
    let mut family = vec![program.clone()];
    let mut sockets = std::collections::HashSet::new();
    while let Some(process) = family.pop() {
        let Ok(files) = std::fs::read_dir(format!("/proc/{process}/fd")) else {
            if process == program {
                return None;
            }
            // It has just ended.
            continue;
        };
        sockets.extend(files.filter_map(|file| {
            let what = std::fs::read_link(file.ok()?.path()).ok()?;
            let number = what.to_str()?.strip_prefix("socket:[")?.strip_suffix(']')?;
            Some(number.to_owned())
        }));
        let children = std::fs::read_to_string(format!("/proc/{process}/task/{process}/children"));
        let children = children.unwrap_or_default();
        family.extend(children.split_whitespace().map(str::to_owned));
    }
    const ESTABLISHED: &str = "01";
    let mut count = 0;
    for table in ["net/tcp", "net/tcp6"] {
        let table = std::fs::read_to_string(format!("/proc/{program}/{table}"));
        let table = table.unwrap_or_default();
        count += table
            .lines()
            .skip(1)
            .map(|line| line.split_whitespace().collect::<Vec<_>>())
            .filter(|line| {
                line.get(3) == Some(&ESTABLISHED)
                    && line.get(9).is_some_and(|socket| sockets.contains(*socket))
            })
            .count();
    }
    Some(count)
}

#[cfg(not(target_os = "linux"))]
fn connections(_: Option<u32>) -> Option<usize> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    fn arguments(change: impl FnOnce(&mut config::Settings), size: (u32, u32)) -> Vec<String> {
        let mut settings = config::Settings {
            name: "Kitchen TV".into(),
            ..config::Settings::default()
        };
        change(&mut settings);
        Plan::new(Path::new("/state/air play"), &settings, size).arguments
    }

    #[cfg(unix)]
    #[test]
    fn it_is_told_the_name_the_size_and_where_the_pictures_go() {
        let plain = arguments(|_| {}, (1920, 1080));
        assert_eq!(
            plain,
            [
                "-n",
                "Kitchen TV",
                "-nh",
                "-vs",
                "video/x-raw,format=I420 ! unixfdsink socket-path=\"/state/air play/video\"",
                "-vsync",
                "no",
                "-s",
                "1920x1080"
            ]
        );
        let change = |settings: &mut config::Settings| {
            settings.airplay.code = Some("0417".into());
            settings.airplay.arguments = vec!["-p".into(), "7000".into()];
        };
        let more = arguments(change, (3840, 2160));
        assert_eq!(
            more[8..],
            [
                "1920x1080",
                "-pin",
                "0417",
                "-key",
                "/state/air play/key.pem",
                "-reg",
                "/state/air play/devices",
                "-p",
                "7000"
            ]
        );
        assert_eq!(arguments(|_| {}, (1080, 1920))[8], "1080x1920");
        assert_eq!(arguments(|_| {}, (1366, 768))[8], "1366x768");
        assert_eq!(arguments(|_| {}, (2560, 1080))[8], "1920x810");
    }

    #[tokio::test]
    async fn a_problem_waits_quietly_while_somebody_else_casts() {
        let (events, _) = mpsc::unbounded_channel();
        let mut settings = config::Settings::default();
        settings.airplay.enabled = true;
        let mut airplay = AirPlay::new("/nowhere".into(), (1920, 1080), events);
        airplay.fail(0, "it did not work".into());
        for now in [1, TRY_AGAIN, 5 * TRY_AGAIN] {
            airplay.settle(now, &settings, false);
            assert!(airplay.problem().is_some());
            assert!(
                airplay.deadline() > Some(now),
                "or the display never sleeps"
            );
        }
        airplay.settle(7 * TRY_AGAIN, &settings, true);
        assert_eq!(airplay.state(&settings.airplay), "starting");
        settings.airplay.enabled = false;
        airplay.settle(7 * TRY_AGAIN, &settings, true);
        assert_eq!(airplay.state(&settings.airplay), "off");
        airplay.finish().await;
    }

    #[tokio::test]
    async fn last_words_are_kept_unless_they_are_about_somebody() {
        async fn words(output: &str, errors: &str) -> String {
            last_words(Some(output.as_bytes()), Some(errors.as_bytes())).await
        }
        let start = "UxPlay 1.68: An Open-Source AirPlay mirroring server.\n";
        assert_eq!(
            words(start, "").await,
            start.trim(),
            "there is nothing better to say"
        );
        let error = "*** ERROR: No DNS-SD Server found\n\n";
        assert_eq!(words(error, "").await, error.trim());
        assert_eq!(words("", error).await, error.trim());
        let phone = "connection request from Anna's iPhone (iPhone14,3) with deviceID = 02:11:22:33:44:55\n";
        assert_eq!(words(&format!("{start}{phone}"), "").await, "");
        let more = format!("Accepted IPv4 client on socket 24\nRemote: 192.168.1.20\n{error}");
        assert_eq!(words(&more, "").await, "");
    }

    #[test]
    fn versions_are_read_in_every_way_it_writes_them() {
        assert_eq!(
            version("UxPlay version 1.68; for help, use option \"-h\"\n"),
            Some((1, 68))
        );
        assert_eq!(
            version("UxPlay 1.72.3: An Open-Source AirPlay mirroring"),
            Some((1, 72))
        );
        assert_eq!(version("no idea"), None);
        assert!((1, 46) < OLDEST && (1, 68) >= OLDEST && (2, 0) >= OLDEST);
    }

    /// The owner's program may be a few lines of shell that end with the real one.
    #[cfg(target_os = "linux")]
    #[test]
    fn connections_of_a_script_are_those_of_what_it_runs() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let line = format!("exec 3<>/dev/tcp/127.0.0.1/{port}; echo there; read; true");
        let mut script = std::process::Command::new("sh")
            .args(["-c", "bash -c \"$0\"; true", &line])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut there = [0; 5];
        std::io::Read::read_exact(script.stdout.as_mut().unwrap(), &mut there).unwrap();
        assert_eq!(connections(Some(script.id())), Some(1));
        drop(script.stdin.take());
        script.wait().unwrap();
        assert_eq!(connections(Some(script.id())), None);
        assert_eq!(connections(None), None);
    }
}
