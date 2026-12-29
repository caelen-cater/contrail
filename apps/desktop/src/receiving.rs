//! This computer as a display.
//!
//! That is a program of its own, `contrail-receiver`. On Linux it draws with GTK 4, and this
//! window with GTK 3, and the two cannot be in one process. On Windows it is one too, so
//! that a film which takes it down does not take down what this program sends. It is run
//! with its usual settings, so it is the same display whichever way it is started.

use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, bail};
use contrail_display::{folders, state::API_KEY};
use serde::Serialize;
use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tokio::process::{Child, ChildStderr, ChildStdin, Command};
use tokio::sync::{mpsc, watch};
use tokio::task::JoinHandle;
use tokio::time::{Instant, timeout};

#[cfg(not(windows))]
const PROGRAM: &str = "contrail-receiver";
#[cfg(windows)]
const PROGRAM: &str = "contrail-receiver.exe";
/// It takes a second or two. A computer that is busy may take longer.
const START: Duration = Duration::from_secs(20);
/// Nobody closes it faster than this.
const TOO_SOON: Duration = Duration::from_secs(3);
/// One that breaks after it has been there for this long is started again.
const LASTED: Duration = Duration::from_secs(10);
const LOOK_EVERY: Duration = Duration::from_millis(700);
const GOODBYE: Duration = Duration::from_secs(2);
const LAST_WORDS: Duration = Duration::from_secs(1);

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    #[default]
    Off,
    Starting,
    On,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Receiving {
    pub state: State,
    /// There is no program for it here.
    pub missing: bool,
    /// It ended by itself, right after its start.
    pub failed: bool,
    pub code: Option<String>,
    pub site: Option<String>,
    /// `home`, `cast` or `show`.
    pub showing: Option<String>,
    /// Who is showing something.
    pub by: Option<String>,
}

/// Where the display has its settings page, and the key for it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Page {
    pub port: u16,
    pub key: String,
}

enum Ask {
    Start { relay: String },
    Stop,
}

#[derive(Clone)]
pub struct Receiver {
    asks: mpsc::UnboundedSender<Ask>,
    pub view: watch::Receiver<Arc<Receiving>>,
    pub page: watch::Receiver<Option<Page>>,
}

impl Receiver {
    /// Has to be called inside a runtime.
    pub fn new() -> Self {
        let (asks, inbox) = mpsc::unbounded_channel();
        let first = Receiving {
            missing: program().is_none(),
            ..Receiving::default()
        };
        let (view, view_state) = watch::channel(Arc::new(first));
        let (page, page_state) = watch::channel(None);
        tokio::spawn(run(inbox, view, page));
        Self {
            asks,
            view: view_state,
            page: page_state,
        }
    }

    /// `relay` is where its codes come from, unless its own settings name another place.
    pub fn start(&self, relay: &str) {
        let _ = self.asks.send(Ask::Start {
            relay: relay.to_owned(),
        });
    }

    pub fn stop(&self) {
        let _ = self.asks.send(Ask::Stop);
    }

    pub fn is_on(&self) -> bool {
        self.view.borrow().state != State::Off
    }

    /// Stops it, and waits until it is gone.
    pub async fn finish(&self) {
        self.stop();
        let mut view = self.view.clone();
        let gone = view.wait_for(|view| view.state == State::Off);
        let _ = timeout(Duration::from_secs(3), gone).await;
    }
}

/// Next to this program, where the package puts it, or anywhere on the path.
fn program() -> Option<PathBuf> {
    let beside = std::env::current_exe()
        .ok()
        .and_then(|own| Some(own.parent()?.join(PROGRAM)));
    let path = std::env::var_os("PATH").unwrap_or_default();
    beside
        .into_iter()
        .chain(std::env::split_paths(&path).map(|folder| folder.join(PROGRAM)))
        .find(|file| file.is_file())
}

async fn run(
    mut asks: mpsc::UnboundedReceiver<Ask>,
    view: watch::Sender<Arc<Receiving>>,
    page: watch::Sender<Option<Page>>,
) {
    while let Some(ask) = asks.recv().await {
        let Ask::Start { relay } = ask else { continue };
        let say = |state, failed| {
            view.send_replace(Arc::new(Receiving {
                state,
                failed,
                ..Receiving::default()
            }));
        };
        let mut failed;
        loop {
            say(State::Starting, false);
            let mut end = End::Broke;
            let started = Instant::now();
            match start(&relay).await {
                Ok(mut display) => {
                    page.send_replace(Some(display.page.clone()));
                    end = follow(&mut display, &mut asks, &view).await;
                    let log = display.end().await;
                    // The processes of its pages can outlive it for a while, with its log in
                    // their hands.
                    if end != End::Wanted
                        && let Ok(Ok(last)) = timeout(LAST_WORDS, log).await
                    {
                        tracing::error!(%last, "the display ended by itself");
                    }
                    page.send_replace(None);
                }
                Err(error) => {
                    tracing::error!(error = %format!("{error:#}"), "the display did not start")
                }
            }
            failed = end != End::Wanted;
            if end != End::Broke || started.elapsed() < LASTED {
                break;
            }
        }
        say(State::Off, failed);
    }
}

struct Display {
    child: Child,
    /// It ends when nobody can write to it any more, which is also how it finds out that
    /// this program is gone.
    input: ChildStdin,
    page: Page,
    /// The last thing that it said comes out of the task.
    log: JoinHandle<String>,
}

impl Display {
    /// Lets it say goodbye first.
    async fn end(mut self) -> JoinHandle<String> {
        drop(self.input);
        if timeout(GOODBYE, self.child.wait()).await.is_err() {
            let _ = self.child.kill().await;
        }
        self.log
    }
}

async fn start(relay: &str) -> anyhow::Result<Display> {
    let program = program().context("contrail-receiver is not installed")?;
    let mut command = Command::new(program);
    // Without this, Windows opens a black window for its log.
    #[cfg(windows)]
    command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
    let mut child = command
        .args(["--usual-relay", relay, "--until-input-ends"])
        // Whoever looks into our window with it does not mean that one, and the address is
        // taken.
        .env_remove("WEBKIT_INSPECTOR_SERVER")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    // Waiting for its end would close it.
    let input = child.stdin.take().context("no input")?;
    let errors = child.stderr.take().context("no log")?;
    let mut lines = BufReader::new(errors).lines();
    let port = match timeout(START, port_of(&mut lines)).await {
        Ok(port) => port?,
        Err(_) => bail!("it says nothing"),
    };
    // It would stop at a full pipe.
    let log = tokio::spawn(async move {
        let mut last = String::new();
        while let Ok(Some(line)) = lines.next_line().await {
            tracing::debug!(target: "display", "{line}");
            last = line;
        }
        last
    });
    let key = key().context("its key is missing")?;
    Ok(Display {
        child,
        input,
        page: Page { port, key },
        log,
    })
}

/// It says where its settings page is before anything else.
async fn port_of(lines: &mut tokio::io::Lines<BufReader<ChildStderr>>) -> anyhow::Result<u16> {
    let mut last = String::new();
    while let Some(line) = lines.next_line().await? {
        if let Some(port) = port_in(&line) {
            return Ok(port);
        }
        last = line;
    }
    bail!("{last}")
}

fn port_in(line: &str) -> Option<u16> {
    let (_, rest) = line.split_once("http://localhost:")?;
    let digits = rest.split(|c: char| !c.is_ascii_digit()).next()?;
    digits.parse().ok()
}

/// Where the receiver keeps it for programs of the same person.
fn key() -> Option<String> {
    let key = std::fs::read_to_string(folders::state()?.join(API_KEY)).ok()?;
    Some(key.trim().to_owned())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum End {
    /// By somebody, here or in its own window.
    Wanted,
    TooSoon,
    /// A film that a library does not take can end the whole program.
    Broke,
}

/// Looks at what it is doing until it ends or has to.
async fn follow(
    display: &mut Display,
    asks: &mut mpsc::UnboundedReceiver<Ask>,
    view: &watch::Sender<Arc<Receiving>>,
) -> End {
    let started = Instant::now();
    loop {
        if let Ok(status) = status(&display.page).await {
            let new = Arc::new(describe(&status));
            view.send_if_modified(|old| {
                let changed = *old != new;
                *old = new;
                changed
            });
        }
        let next = Instant::now() + LOOK_EVERY;
        loop {
            tokio::select! {
                ended = display.child.wait() => {
                    return match ended {
                        Ok(status) if !status.success() => End::Broke,
                        Ok(_) if started.elapsed() >= TOO_SOON => End::Wanted,
                        _ => End::TooSoon,
                    };
                }
                ask = asks.recv() => match ask {
                    Some(Ask::Start { .. }) => {}
                    Some(Ask::Stop) | None => return End::Wanted,
                },
                () = tokio::time::sleep_until(next) => break,
            }
        }
    }
}

fn describe(status: &Value) -> Receiving {
    let text = |value: &Value| value.as_str().map(str::to_owned);
    let relay = &status["relay"];
    Receiving {
        state: State::On,
        missing: false,
        failed: false,
        code: text(&status["pairing"]["code"]),
        site: relay["online"]
            .as_bool()
            .unwrap_or_default()
            .then(|| text(&relay["host"]))
            .flatten(),
        showing: text(&status["showing"]),
        by: text(&status["cast"]["session"]["owner"]["name"]),
    }
}

/// `GET /v1/status` of the display's local API. Everything about it is known, so it takes
/// no library.
async fn status(page: &Page) -> anyhow::Result<Value> {
    let ask = async {
        let mut stream = TcpStream::connect(("127.0.0.1", page.port)).await?;
        let request = format!(
            "GET /v1/status HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer {}\r\nConnection: close\r\n\r\n",
            page.key
        );
        stream.write_all(request.as_bytes()).await?;
        let mut answer = Vec::new();
        stream.read_to_end(&mut answer).await?;
        let answer = String::from_utf8(answer)?;
        let (head, body) = answer.split_once("\r\n\r\n").context("not HTTP")?;
        if !head.starts_with("HTTP/1.1 200") {
            bail!("{}", head.lines().next().unwrap_or_default());
        }
        Ok(serde_json::from_str(body)?)
    };
    timeout(Duration::from_secs(3), ask).await?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn finds_the_port_in_what_it_says() {
        let line = "2026-12-28T05:00:00.000000Z  INFO settings: http://localhost:27272 (key: contrail-receiver key)";
        assert_eq!(port_in(line), Some(27272));
        assert_eq!(port_in("INFO something else"), None);
    }

    #[test]
    fn the_window_is_told_what_people_have_to_type() {
        let status = json!({
            "relay": { "host": "contrail.sh", "online": true },
            "pairing": { "code": "K74M9X" },
            "showing": "cast",
            "cast": { "session": { "owner": { "name": "Ana’s phone" } } },
        });
        let view = describe(&status);
        assert_eq!(view.code.as_deref(), Some("K74M9X"));
        assert_eq!(view.site.as_deref(), Some("contrail.sh"));
        assert_eq!(view.by.as_deref(), Some("Ana’s phone"));
        // Without the site the code only works nearby.
        assert_eq!(
            describe(&json!({ "relay": { "host": "a", "online": false } })).site,
            None
        );
    }

    #[test]
    fn the_page_gets_the_names_it_knows() {
        let page = serde_json::to_value(Receiving::default()).unwrap();
        assert_eq!(page["state"], "off");
        assert_eq!(page["missing"], false);
        assert!(page["code"].is_null());
    }
}
