//! This computer as a display.
//!
//! On Linux that is a program of its own, `contrail-receiver`: it draws with GTK 4, and this
//! window with GTK 3, and the two cannot be in one process. It is run with its usual
//! settings, so it is the same display whichever way it is started.

use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, bail};
use serde::Serialize;
use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tokio::process::{Child, ChildStderr, Command};
use tokio::sync::{mpsc, watch};
use tokio::time::{Instant, sleep, timeout};

const PROGRAM: &str = "contrail-receiver";
/// It takes a second or two. A computer that is busy may take longer.
const START: Duration = Duration::from_secs(20);
/// Nobody closes it faster than this.
const TOO_SOON: Duration = Duration::from_secs(3);
const LOOK_EVERY: Duration = Duration::from_millis(700);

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

    /// `relay` is where its codes come from.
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
        say(State::Starting, false);
        let started = Instant::now();
        let mut failed = true;
        match start(&relay).await {
            Ok((mut child, place, log)) => {
                page.send_replace(Some(place.clone()));
                let asked = follow(&mut child, &place, &mut asks, &view).await;
                failed = !asked && started.elapsed() < TOO_SOON;
                end(child).await;
                if failed && let Ok(last) = log.await {
                    tracing::error!(%last, "the display ended by itself");
                }
                page.send_replace(None);
            }
            Err(error) => {
                tracing::error!(error = %format!("{error:#}"), "the display did not start")
            }
        }
        say(State::Off, failed);
    }
}

/// The last thing that its log says comes out of the task.
async fn start(relay: &str) -> anyhow::Result<(Child, Page, tokio::task::JoinHandle<String>)> {
    let program = program().context("contrail-receiver is not installed")?;
    let mut child = Command::new(program)
        .args(["--relay", relay])
        // Whoever looks into our window with it does not mean that one, and the address is
        // taken.
        .env_remove("WEBKIT_INSPECTOR_SERVER")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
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
    Ok((child, Page { port, key }, log))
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
    let set = std::env::var_os("XDG_STATE_HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute());
    let folder =
        set.or_else(|| Some(PathBuf::from(std::env::var_os("HOME")?).join(".local/state")))?;
    let key = std::fs::read_to_string(folder.join("contrail/api-key")).ok()?;
    Some(key.trim().to_owned())
}

/// Looks at what it is doing until it ends or has to. Says whether it had to.
async fn follow(
    child: &mut Child,
    page: &Page,
    asks: &mut mpsc::UnboundedReceiver<Ask>,
    view: &watch::Sender<Arc<Receiving>>,
) -> bool {
    loop {
        if let Ok(status) = status(page).await {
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
                // The person has closed its window.
                _ = child.wait() => return false,
                ask = asks.recv() => match ask {
                    Some(Ask::Start { .. }) => {}
                    Some(Ask::Stop) | None => return true,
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

/// Lets it say goodbye first.
async fn end(mut child: Child) {
    #[cfg(unix)]
    if let Some(id) = child.id() {
        let _ = Command::new("kill").arg(id.to_string()).status().await;
        if timeout(Duration::from_secs(2), child.wait()).await.is_ok() {
            return;
        }
    }
    let _ = child.kill().await;
    sleep(Duration::from_millis(50)).await;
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
