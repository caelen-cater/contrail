//! The command line.

use std::ffi::OsString;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::PathBuf;
use std::time::Duration;

use anyhow::{Context, bail};
use serde_json::{Value, json};

use crate::config::Store;

pub const HELP: &str = "\
Contrail receiver: puts screens, videos and files from other devices on this display.

contrail-receiver [options]            start it
contrail-receiver status               what it is doing
contrail-receiver key                  the key for the settings page and the local API
contrail-receiver set <name> <value>   change a setting, such as: set home.screen board
contrail-receiver show <url> <seconds> show a page for a while
contrail-receiver end                  end the cast
contrail-receiver code                 make a new code
contrail-receiver devices              the devices it remembers
contrail-receiver forget <id>          forget one of them

Options
  --relay <host>                        the relay to use, such as 192.168.1.5:8443. Remembered
  --name <name>                         what people see when they pick this display. Remembered
  --display auto|window|kiosk|headless  where to show things (auto)
  --windowed                            a window instead of the full screen
  --config <file>                       settings (~/.config/contrail/receiver.toml)
  --state <folder>                      keys and paired devices (~/.local/state/contrail)
  --version, --help

Settings are explained in the settings file. While the receiver runs there is a
page for them at http://localhost:27272.
";

#[derive(Debug, PartialEq, Eq)]
pub enum Command {
    Run(Options),
    Help,
    Version,
    Status,
    Key,
    Set { name: String, value: String },
    Show { url: String, seconds: u64 },
    End,
    Code,
    Devices,
    Forget(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Display {
    Auto,
    Window,
    Kiosk,
    Headless,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Options {
    pub display: Display,
    pub windowed: bool,
    pub relay: Option<String>,
    pub name: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Paths {
    pub config: PathBuf,
    pub state: PathBuf,
}

pub fn parse(arguments: impl IntoIterator<Item = OsString>) -> anyhow::Result<(Command, Paths)> {
    use lexopt::prelude::*;
    let mut parser = lexopt::Parser::from_args(arguments);
    let mut options = Options {
        display: Display::Auto,
        windowed: false,
        relay: None,
        name: None,
    };
    let (mut config, mut state) = (None, None);
    let mut words: Vec<String> = Vec::new();
    while let Some(argument) = parser.next()? {
        match argument {
            Long("help") | Short('h') => return Ok((Command::Help, paths(config, state)?)),
            Long("version") | Short('V') => return Ok((Command::Version, paths(config, state)?)),
            Long("windowed") => options.windowed = true,
            Long("relay") => options.relay = Some(parser.value()?.string()?),
            Long("name") => options.name = Some(parser.value()?.string()?),
            Long("config") => config = Some(PathBuf::from(parser.value()?)),
            Long("state") => state = Some(PathBuf::from(parser.value()?)),
            Long("display") => {
                options.display = match parser.value()?.string()?.as_str() {
                    "auto" => Display::Auto,
                    "window" => Display::Window,
                    "kiosk" => Display::Kiosk,
                    "headless" => Display::Headless,
                    other => bail!("--display is auto, window, kiosk or headless, not {other}"),
                }
            }
            Value(word) => words.push(word.string()?),
            _ => return Err(argument.unexpected().into()),
        }
    }
    let words: Vec<&str> = words.iter().map(String::as_str).collect();
    let command = match words[..] {
        [] => Command::Run(options),
        ["status"] => Command::Status,
        ["key"] => Command::Key,
        ["set", name, value] => Command::Set {
            name: name.into(),
            value: value.into(),
        },
        ["show", url, seconds] => Command::Show {
            url: url.into(),
            seconds: seconds.parse().context("the time is in seconds")?,
        },
        ["end"] => Command::End,
        ["code"] => Command::Code,
        ["devices"] => Command::Devices,
        ["forget", id] => Command::Forget(id.into()),
        _ => bail!("that is not a command. Try contrail-receiver --help"),
    };
    Ok((command, paths(config, state)?))
}

fn paths(config: Option<PathBuf>, state: Option<PathBuf>) -> anyhow::Result<Paths> {
    let folder = |variable: &str, fallback: &str| {
        let set = std::env::var_os(variable)
            .map(PathBuf::from)
            .filter(|path| path.is_absolute());
        set.or_else(|| Some(PathBuf::from(std::env::var_os("HOME")?).join(fallback)))
            .context("there is no home folder. Use --config and --state")
    };
    Ok(Paths {
        config: config.map_or_else(
            || folder("XDG_CONFIG_HOME", ".config").map(|path| path.join("contrail/receiver.toml")),
            Ok,
        )?,
        state: state.map_or_else(
            || folder("XDG_STATE_HOME", ".local/state").map(|path| path.join("contrail")),
            Ok,
        )?,
    })
}

/// Carries out everything except running the receiver.
pub fn carry_out(command: &Command, paths: &Paths) -> anyhow::Result<()> {
    let key = || {
        std::fs::read_to_string(paths.state.join(crate::state::API_KEY))
            .map(|key| key.trim().to_owned())
            .context("this display has not been set up yet. Start contrail-receiver once")
    };
    let settings = || Ok::<_, anyhow::Error>(Store::open(&paths.config)?.settings().clone());
    let call = |method: &str, path: &str, body: Option<Value>| {
        request(settings()?.port, &key()?, method, path, body)
    };
    match command {
        Command::Run(_) => Ok(()),
        Command::Help => say(HELP.trim_end()),
        Command::Version => say(&format!("contrail-receiver {}", env!("CARGO_PKG_VERSION"))),
        Command::Key => say(&key()?),
        Command::Status => say(&describe(&call("GET", "status", None)?)),
        Command::End => call("POST", "session/end", Some(json!({}))).map(drop),
        Command::Code => say(&describe(&call("POST", "code/rotate", Some(json!({})))?)),
        Command::Show { url, seconds } => call(
            "POST",
            "show",
            Some(json!({ "url": url, "durationSec": seconds })),
        )
        .map(drop),
        Command::Forget(id) => call("DELETE", &format!("devices/{id}"), None).map(drop),
        Command::Devices => {
            let answer = call("GET", "devices", None)?;
            let devices = answer["devices"].as_array().cloned().unwrap_or_default();
            if devices.is_empty() {
                return say("No devices yet.");
            }
            devices.iter().try_for_each(|device| {
                say(&format!(
                    "{}  {}",
                    text(&device["id"]),
                    text(&device["name"])
                ))
            })
        }
        Command::Set { name, value } => set(paths, name, value, &call),
    }
}

type Call<'a> = &'a dyn Fn(&str, &str, Option<Value>) -> anyhow::Result<Value>;

/// Tells the running receiver when it can take the change at once, and edits the file otherwise.
fn set(paths: &Paths, name: &str, value: &str, call: Call) -> anyhow::Result<()> {
    let is_text = matches!(
        name,
        "name" | "relay" | "relay_ca" | "home.url" | "home.screen"
    );
    let parsed: toml_edit::Value = match value {
        text if is_text => text.into(),
        "true" => true.into(),
        "false" => false.into(),
        number if number.parse::<i64>().is_ok() => number.parse::<i64>().unwrap_or_default().into(),
        text => text.into(),
    };
    // A dry run first: a mistake is reported the same way whether or not it is running.
    let folder = std::env::temp_dir().join(format!("contrail-check-{}", std::process::id()));
    std::fs::create_dir_all(&folder)?;
    let copy = folder.join("receiver.toml");
    let checked = Store::open(&paths.config).and_then(|_| {
        std::fs::copy(&paths.config, &copy)?;
        Store::open(&copy)?.set(&[(name, parsed.clone())])
    });
    let _ = std::fs::remove_dir_all(&folder);
    checked.with_context(|| format!("{name} was not changed"))?;

    if let Some((path, body)) = live_change(name, value)
        && call("PUT", path, Some(body)).is_ok()
    {
        return say("Changed.");
    }
    Store::open(&paths.config)?.set(&[(name, parsed)])?;
    say("Changed. It takes effect when the receiver starts again.")
}

/// The local API call for a setting that a running receiver can change.
fn live_change(name: &str, value: &str) -> Option<(&'static str, Value)> {
    let (table, key) = name.split_once('.')?;
    let path = match table {
        "home" => "home",
        "policy" => "policy",
        "overlay" => "overlay",
        _ => return None,
    };
    let camel: String = key
        .split('_')
        .enumerate()
        .map(|(at, part)| {
            if at == 0 {
                part.to_owned()
            } else {
                part[..1].to_uppercase() + &part[1..]
            }
        })
        .collect();
    let value = match value {
        "" if name == "home.url" => Value::Null,
        "true" => true.into(),
        "false" => false.into(),
        text => text
            .parse::<u64>()
            .map_or_else(|_| Value::from(text), Value::from),
    };
    Some((path, json!({ camel: value })))
}

fn say(text: &str) -> anyhow::Result<()> {
    // Ending early, as in `contrail-receiver status | head -1`, is not an error.
    let _ = writeln!(std::io::stdout(), "{text}");
    Ok(())
}

fn text(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}

fn describe(status: &Value) -> String {
    let cast = &status["cast"];
    let doing = match (
        text(&status["showing"]),
        text(&cast["session"]["owner"]["name"]),
    ) {
        ("show", _) => format!("showing {}", text(&status["show"]["url"])),
        (_, "") => "showing the home screen".to_owned(),
        (_, owner) => format!(
            "showing {} from {owner} ({})",
            text(&cast["media"]["title"]),
            text(&cast["state"])
        )
        .replace("  ", " a screen "),
    };
    let relay = match (
        status["relay"]["host"].as_str(),
        status["relay"]["online"].as_bool(),
    ) {
        (None, _) => "no relay".to_owned(),
        (Some(host), Some(true)) => format!("connected to {host}"),
        (Some(host), _) => format!("cannot reach {host}"),
    };
    let code = text(&status["pairing"]["code"]);
    let code = if code.len() > 4 {
        format!(
            "\nCode: {} {}",
            &code[..code.len() - 4],
            &code[code.len() - 4..]
        )
    } else {
        String::new()
    };
    format!("{} is {doing}, {relay}.{code}", text(&status["name"]))
}

/// One request to the receiver on this machine.
fn request(
    port: u16,
    key: &str,
    method: &str,
    path: &str,
    body: Option<Value>,
) -> anyhow::Result<Value> {
    let mut stream = TcpStream::connect(("127.0.0.1", port))
        .with_context(|| format!("the receiver is not running (nothing answers on port {port})"))?;
    stream.set_read_timeout(Some(Duration::from_secs(10)))?;
    let body = body.map(|body| body.to_string()).unwrap_or_default();
    write!(
        stream,
        "{method} /v1/{path} HTTP/1.1\r\nHost: localhost:{port}\r\nAuthorization: Bearer {key}\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    )?;
    let mut answer = String::new();
    stream.read_to_string(&mut answer)?;
    let (head, body) = answer
        .split_once("\r\n\r\n")
        .context("the receiver gave no answer")?;
    let json: Value = serde_json::from_str(body).unwrap_or_default();
    match head.split(' ').nth(1) {
        Some(status) if status.starts_with('2') => Ok(json),
        _ => bail!(
            "{}",
            json["error"]["message"]
                .as_str()
                .unwrap_or("the receiver refused")
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn command(line: &str) -> anyhow::Result<Command> {
        parse(line.split_whitespace().map(OsString::from)).map(|(command, _)| command)
    }

    #[test]
    fn reads_commands_and_options() {
        assert_eq!(
            command("").unwrap(),
            Command::Run(Options {
                display: Display::Auto,
                windowed: false,
                relay: None,
                name: None
            })
        );
        let chosen = Options {
            display: Display::Headless,
            windowed: true,
            relay: Some("box.lan:8443".into()),
            name: Some("Den".into()),
        };
        assert_eq!(
            command("--display headless --windowed --relay box.lan:8443 --name Den").unwrap(),
            Command::Run(chosen)
        );
        assert_eq!(
            command("set home.screen board").unwrap(),
            Command::Set {
                name: "home.screen".into(),
                value: "board".into()
            }
        );
        assert_eq!(
            command("show https://example.org 300").unwrap(),
            Command::Show {
                url: "https://example.org".into(),
                seconds: 300
            }
        );
        assert!(command("show https://example.org soon").is_err());
        assert!(command("dance").is_err());
        assert!(command("--display tv").is_err());
    }

    #[test]
    fn settings_map_onto_the_local_api() {
        assert_eq!(
            live_change("home.refresh_sec", "60"),
            Some(("home", json!({ "refreshSec": 60 })))
        );
        assert_eq!(
            live_change("home.url", ""),
            Some(("home", json!({ "url": null })))
        );
        assert_eq!(
            live_change("policy.rotate_code", "false"),
            Some(("policy", json!({ "rotateCode": false })))
        );
        assert_eq!(live_change("name", "TV"), None);
    }

    #[test]
    fn describes_what_is_going_on() {
        let idle = json!({ "name": "TV", "showing": "home", "relay": { "host": "contrail.sh", "online": true }, "pairing": { "code": "K74M9X" }, "cast": { "state": "idle" } });
        assert_eq!(
            describe(&idle),
            "TV is showing the home screen, connected to contrail.sh.\nCode: K7 4M9X"
        );
        let busy = json!({ "name": "TV", "showing": "cast", "relay": { "host": null, "online": false }, "pairing": { "code": null },
            "cast": { "state": "playing", "session": { "owner": { "name": "Sam" } }, "media": { "title": "Film" } } });
        assert_eq!(
            describe(&busy),
            "TV is showing Film from Sam (playing), no relay."
        );
    }
}
