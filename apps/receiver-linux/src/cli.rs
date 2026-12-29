//! The command line.

use std::ffi::OsString;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::PathBuf;
use std::time::Duration;

use anyhow::{Context, bail};
use serde_json::{Value, json};

use crate::config::{Place, Store};
use crate::folders;
use crate::state::StateFolder;
use crate::weather::{self, Found};

pub const HELP: &str = "\
Contrail receiver: puts screens, videos and files from other devices on this display.

contrail-receiver [options]            start it
contrail-receiver status               what it is doing
contrail-receiver key                  the key for the settings page and the local API
contrail-receiver set <name> <value>   change a setting, such as: set home.screen board
contrail-receiver set place <town>     where it is, for the weather: set place \"Chicago\", or
                                       set place 41.88,-87.63. set place \"\" makes it forget
contrail-receiver show <url> <seconds> show a page for a while
contrail-receiver end                  end the cast
contrail-receiver code                 make a new code
contrail-receiver devices              the devices it remembers
contrail-receiver forget <id>          forget one of them

Options
  --relay <host>                        the relay to use, such as 192.168.1.5:8443. Remembered
  --usual-relay <host>                  the relay to use if the settings name none. Not remembered
  --name <name>                         what people see when they pick this display. Remembered
  --display auto|window|kiosk|headless  where to show things (auto)
  --windowed                            a window instead of the full screen
  --until-input-ends                    stop when the standard input is closed, for programs
                                        that start this one
  --config <file>                       settings (~/.config/contrail/receiver.toml, or
                                        %APPDATA%\\Contrail\\receiver.toml on Windows)
  --state <folder>                      keys and paired devices (~/.local/state/contrail, or
                                        %LOCALAPPDATA%\\Contrail on Windows)
  --version, --help

What the home screen shows: contrail-receiver set <name> <value>
  home.show_name on|off                 the name of this display (on)
  home.show_clock on|off                the time (on)
  home.show_date on|off                 the date (off)
  home.weather off|simple|detailed      how much of the weather, once it has a place (simple).
                                        Off asks nobody for it
  home.card tall|wide                   the code under the QR code, or beside it (tall)
  home.view ground|above|turns          the sky from a hill, from above the clouds, or each
                                        for a while (ground)

iPhones, iPads and Macs, with UxPlay, which you install yourself
  airplay.enabled on|off                show this display in their AirPlay list (off)
  airplay.code <four digits>            what they ask for the first time. \"\" for nothing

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
    pub until_input_ends: bool,
    pub relay: Option<String>,
    pub usual_relay: Option<String>,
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
        until_input_ends: false,
        relay: None,
        usual_relay: None,
        name: None,
    };
    let (mut config, mut state) = (None, None);
    let mut words: Vec<String> = Vec::new();
    while let Some(argument) = parser.next()? {
        match argument {
            Long("help") | Short('h') => return Ok((Command::Help, paths(config, state)?)),
            Long("version") | Short('V') => return Ok((Command::Version, paths(config, state)?)),
            Long("windowed") => options.windowed = true,
            Long("until-input-ends") => options.until_input_ends = true,
            Long("relay") => options.relay = Some(parser.value()?.string()?),
            Long("usual-relay") => options.usual_relay = Some(parser.value()?.string()?),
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
    let nowhere = "there is no home folder. Use --config and --state";
    let usual = || Some(folders::settings()?.join("receiver.toml"));
    Ok(Paths {
        config: config.or_else(usual).context(nowhere)?,
        state: state.or_else(folders::state).context(nowhere)?,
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
        // It may have found the port of the settings taken, or run since before a change.
        let port = match StateFolder::port_of(&paths.state) {
            Some(port) => port,
            None => settings()?.port,
        };
        request(port, &key()?, method, path, body)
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
        Command::Set { name, value } if name == "place" => set_place(paths, value, &call),
        Command::Set { name, value } => set(paths, name, value, &call),
    }
}

type Call<'a> = &'a dyn Fn(&str, &str, Option<Value>) -> anyhow::Result<Value>;

/// The settings that are on or off.
const SWITCHES: [&str; 8] = [
    "airplay.enabled",
    "home.show_name",
    "home.show_clock",
    "home.show_date",
    "policy.rotate_code",
    "policy.remember",
    "overlay.qr",
    "overlay.during_cast",
];

/// On or off, as people type it.
fn switch(word: &str) -> Option<bool> {
    match word.to_ascii_lowercase().as_str() {
        "on" | "true" | "yes" => Some(true),
        "off" | "false" | "no" => Some(false),
        _ => None,
    }
}

/// Tells the running receiver when it can take the change at once, and edits the file otherwise.
fn set(paths: &Paths, name: &str, value: &str, call: Call) -> anyhow::Result<()> {
    let is_text = matches!(
        name,
        "name"
            | "relay"
            | "relay_ca"
            | "home.url"
            | "home.screen"
            | "home.weather"
            | "home.card"
            | "home.view"
            | "place.name"
            | "place.country"
            | "weather.service"
            | "weather.lookup"
            | "airplay.code"
            | "airplay.program"
    );
    let is_degrees = matches!(name, "place.latitude" | "place.longitude");
    let parsed: toml_edit::Value = match value {
        text if is_text => text.into(),
        word if SWITCHES.contains(&name) => switch(word)
            .with_context(|| format!("{name} is on or off, not {word}"))?
            .into(),
        "true" => true.into(),
        "false" => false.into(),
        number if number.parse::<i64>().is_ok() => number.parse::<i64>().unwrap_or_default().into(),
        number if is_degrees && number.parse::<f64>().is_ok() => {
            number.parse::<f64>().unwrap_or_default().into()
        }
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

/// Says where the display is: a town to look up, `41.88,-87.63`, or nothing.
fn set_place(paths: &Paths, value: &str, call: Call) -> anyhow::Result<()> {
    let later = "It takes effect when the receiver starts again.";
    let value = value.trim();
    let settings = Store::open(&paths.config)?.settings().clone();
    if value.is_empty() {
        if call("DELETE", "place", None).is_ok() {
            return say("This display no longer knows where it is.");
        }
        Store::open(&paths.config)?.set_place(None)?;
        return say(&format!(
            "This display no longer knows where it is. {later}"
        ));
    }
    let (place, mut words) = match weather::coordinates(value) {
        Some(place) => {
            let words = format!("This display is now at {}.", place.coordinates());
            (place, words)
        }
        None => {
            let path = format!("places?q={}", weather::escape(value));
            let found = match call("GET", &path, None) {
                Ok(answer) => serde_json::from_value(answer["places"].clone())?,
                // The receiver is not running, or cannot ask. This program can ask too.
                Err(_) => look_up(&settings, value)?,
            };
            took(value, &found)?
        }
    };
    let body = json!({
        "name": place.name, "lat": place.lat, "lon": place.lon, "country": place.country,
    });
    if call("PUT", "place", Some(body)).is_err() {
        Store::open(&paths.config)?.set_place(Some(&place))?;
        words = format!("{words} {later}");
    }
    say(&words)
}

/// The first of the places that were found, and what to tell the owner about it.
fn took(asked: &str, found: &[Found]) -> anyhow::Result<(Place, String)> {
    let (first, place) = found
        .iter()
        .find_map(|found| Some((found, found.place()?)))
        .with_context(|| {
            format!("no place called {asked:?} was found. Try a larger town nearby, or numbers such as 41.88,-87.63")
        })?;
    let mut words = format!(
        "This display is now in {} ({}).",
        first.full_name(),
        place.coordinates()
    );
    if found.len() > 1 {
        words.push_str(" There are others of that name: the settings page lets you choose, and numbers such as 41.88,-87.63 work for any place.");
    }
    Ok((place, words))
}

fn look_up(settings: &crate::config::Settings, name: &str) -> anyhow::Result<Vec<Found>> {
    let tls = weather::Trust::new(settings.relay_ca.as_deref()).config();
    let search = weather::search(&settings.weather.lookup, name, tls, weather::PATIENCE);
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?
        .block_on(search)
        .map_err(|failure| {
            anyhow::anyhow!(
                "towns cannot be looked up now: the service {}",
                failure.words()
            )
        })
}

/// The local API call for a setting that a running receiver can change.
fn live_change(name: &str, value: &str) -> Option<(&'static str, Value)> {
    match name {
        // One may be called 42.
        "name" => return Some(("display", json!({ "name": value }))),
        "volume" => return Some(("display", json!({ "volume": value.parse::<u8>().ok()? }))),
        _ => {}
    }
    let (table, key) = name.split_once('.')?;
    let path = match table {
        "home" => "home",
        "policy" => "policy",
        "overlay" => "overlay",
        "weather" => "weather",
        "airplay" => "airplay",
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
        // It may start with a nought.
        code if name == "airplay.code" => code.into(),
        word if SWITCHES.contains(&name) => switch(word)?.into(),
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
    let settings = match text(&status["address"]).rsplit_once(':') {
        Some((_, port)) => format!("\nSettings: http://localhost:{port}"),
        None => String::new(),
    };
    format!(
        "{} is {doing}, {relay}.{code}{}{}{}{settings}",
        text(&status["name"]),
        whereabouts(status),
        home_screen(status),
        airplay(status)
    )
}

/// A line about AirPlay, for a display whose owner has switched it on.
fn airplay(status: &Value) -> String {
    let airplay = &status["airplay"];
    let problem = &airplay["problem"];
    let state = match text(&airplay["state"]) {
        "" | "off" => return String::new(),
        "ready" => "this display is in the list".to_owned(),
        "casting" => "somebody is casting".to_owned(),
        "waiting" => "not in the list while something else is being cast".to_owned(),
        "starting" => "starting".to_owned(),
        _ => match (text(&problem["kind"]), text(&problem["detail"])) {
            ("missing", _) => {
                "UxPlay is not installed. On Debian and Ubuntu: sudo apt install uxplay".to_owned()
            }
            ("old", version) => {
                format!("this is UxPlay {version}, and it takes 1.68 or later")
            }
            ("unable", _) => {
                "this takes GStreamer 1.24 or later with its \"bad\" plugins".to_owned()
            }
            (_, "") => "UxPlay ended".to_owned(),
            (_, words) => format!("UxPlay ended with: {words}"),
        },
    };
    let code = match text(&airplay["code"]) {
        "" => "It asks for no code.".to_owned(),
        code => format!("Its code is {code}."),
    };
    format!("\nAirPlay: {}. {code}", state.trim_end_matches('.'))
}

/// A line about what the home screen shows, in the words that `set` takes.
fn home_screen(status: &Value) -> String {
    let home = &status["home"];
    let switches = ["showName", "showClock", "showDate"].map(|key| home[key].as_bool());
    let [Some(name), Some(clock), Some(date)] = switches else {
        return String::new();
    };
    if home["problem"] == "not_loaded" {
        return format!(
            "\nHome screen: {} did not load. It is tried again every 15 seconds, and until then this display has its own.",
            text(&home["url"])
        );
    }
    if let Some(url) = home["url"].as_str() {
        return format!("\nHome screen: {url}");
    }
    let on = |on| if on { "on" } else { "off" };
    let weather = text(&home["weather"]);
    // Asked for and not there: the owner would look for it on the display.
    let waits = if weather != "off" && status["place"].is_null() {
        " (no place yet)"
    } else {
        ""
    };
    format!(
        "\nHome screen: name {}, clock {}, date {}, weather {weather}{waits}, card {}{}.",
        on(name),
        on(clock),
        on(date),
        text(&home["card"]),
        // A display that is older than this setting does not say.
        match home["view"].as_str() {
            Some(view) => format!(", view {view}"),
            None => String::new(),
        }
    )
}

/// A line about the place and its weather, for a display that has been told one.
fn whereabouts(status: &Value) -> String {
    let place = &status["place"];
    let (Some(lat), Some(lon)) = (place["lat"].as_f64(), place["lon"].as_f64()) else {
        return String::new();
    };
    let name = match text(&place["name"]) {
        "" => format!("{lat:.2}, {lon:.2}"),
        name => format!("{name} ({lat:.2}, {lon:.2})"),
    };
    if status["weather"]["asks"] == false {
        return format!("\nPlace: {name}. Nobody is asked for the weather there.");
    }
    let now = &status["weather"]["now"];
    let weather = match (now["temp"].as_f64(), text(&status["weather"]["problem"])) {
        // Rounded as a whole number, or half a degree of frost would be "-0".
        (Some(degrees), _) => format!(
            "{} °{} there now",
            degrees.round() as i64,
            text(&now["unit"])
        ),
        (None, "") => "the weather is on its way".to_owned(),
        (None, "busy") => "no weather: the service has been asked too often".to_owned(),
        (None, "unreadable") => {
            "no weather: the service gave an answer that makes no sense".to_owned()
        }
        (None, _) => "no weather: the service does not answer".to_owned(),
    };
    format!("\nPlace: {name}, {weather}.")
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
        Some("401") => bail!(
            "what answers on port {port} does not know the key of this display. It may be another display on this computer"
        ),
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
                until_input_ends: false,
                relay: None,
                usual_relay: None,
                name: None
            })
        );
        let chosen = Options {
            display: Display::Headless,
            windowed: true,
            until_input_ends: false,
            relay: Some("box.lan:8443".into()),
            usual_relay: Some("contrail.sh".into()),
            name: Some("Den".into()),
        };
        assert_eq!(
            command("--display headless --windowed --relay box.lan:8443 --usual-relay contrail.sh --name Den").unwrap(),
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
        assert_eq!(
            live_change("name", "42"),
            Some(("display", json!({ "name": "42" })))
        );
        assert_eq!(
            live_change("volume", "50"),
            Some(("display", json!({ "volume": 50 })))
        );
        assert_eq!(live_change("volume", "loud"), None);
        // These wait for a restart.
        assert_eq!(live_change("port", "27273"), None);
        assert_eq!(live_change("relay", "contrail.sh"), None);
        assert_eq!(
            live_change("weather.unit", "f"),
            Some(("weather", json!({ "unit": "f" })))
        );
        assert_eq!(
            live_change("home.clock", "24"),
            Some(("home", json!({ "clock": 24 })))
        );
        assert_eq!(
            live_change("airplay.code", "0417"),
            Some(("airplay", json!({ "code": "0417" })))
        );
    }

    #[test]
    fn the_help_lists_what_the_home_screen_shows() {
        for setting in [
            "home.show_name on|off",
            "home.show_clock on|off",
            "home.show_date on|off",
            "home.weather off|simple|detailed",
            "home.card tall|wide",
            "home.view ground|above|turns",
        ] {
            assert!(HELP.contains(setting), "{setting}");
        }
    }

    #[test]
    fn a_switch_is_typed_as_people_say_it() {
        for word in ["on", "true", "yes", "ON", "Yes"] {
            assert_eq!(switch(word), Some(true), "{word}");
        }
        for word in ["off", "false", "no", "Off", "NO"] {
            assert_eq!(switch(word), Some(false), "{word}");
        }
        for word in ["", "maybe", "1", "0", "simple", "onn"] {
            assert_eq!(switch(word), None, "{word}");
        }
        for (name, word, body) in [
            ("home.show_name", "off", json!({ "showName": false })),
            ("home.show_clock", "no", json!({ "showClock": false })),
            ("home.show_date", "yes", json!({ "showDate": true })),
            ("home.show_date", "true", json!({ "showDate": true })),
            ("policy.rotate_code", "on", json!({ "rotateCode": true })),
            // The weather has an "off" of its own, which is one of three words.
            ("home.weather", "off", json!({ "weather": "off" })),
            ("home.weather", "detailed", json!({ "weather": "detailed" })),
            ("home.card", "wide", json!({ "card": "wide" })),
            ("home.view", "above", json!({ "view": "above" })),
            ("airplay.enabled", "on", json!({ "enabled": true })),
        ] {
            let (path, _) = name.split_once('.').unwrap();
            assert_eq!(live_change(name, word), Some((path, body)), "{name}");
        }
        assert_eq!(live_change("home.show_name", "maybe"), None);
    }

    #[test]
    fn set_writes_what_the_home_screen_shows_and_refuses_other_words() {
        let folder = tempfile::tempdir().unwrap();
        let paths = Paths {
            config: folder.path().join("receiver.toml"),
            state: folder.path().join("state"),
        };
        let nobody = |_: &str, _: &str, _: Option<Value>| -> anyhow::Result<Value> {
            bail!("the receiver is not running")
        };
        let home = || Store::open(&paths.config).unwrap().settings().home.clone();
        let usual = home();
        for (name, word) in [
            ("home.show_name", "off"),
            ("home.show_clock", "no"),
            ("home.show_date", "on"),
            ("home.weather", "detailed"),
            ("home.card", "wide"),
            ("home.view", "turns"),
        ] {
            set(&paths, name, word, &nobody).unwrap();
        }
        let changed = crate::config::Home {
            show_name: false,
            show_clock: false,
            show_date: true,
            weather: crate::config::HomeWeather::Detailed,
            card: crate::config::Card::Wide,
            view: crate::config::Outlook::Turns,
            ..usual
        };
        assert_eq!(home(), changed);
        set(&paths, "home.weather", "off", &nobody).unwrap();
        assert_eq!(home().weather, crate::config::HomeWeather::Off);

        let before = std::fs::read_to_string(&paths.config).unwrap();
        for (name, word, right) in [
            (
                "home.show_name",
                "maybe",
                "home.show_name is on or off, not maybe",
            ),
            ("home.show_date", "2", "home.show_date is on or off, not 2"),
            (
                "home.weather",
                "loud",
                "expected \"off\", \"simple\" or \"detailed\"",
            ),
            (
                "home.weather",
                "on",
                "expected \"off\", \"simple\" or \"detailed\"",
            ),
            (
                "home.weather",
                "false",
                "expected \"off\", \"simple\" or \"detailed\"",
            ),
            ("home.card", "square", "expected \"tall\" or \"wide\""),
            (
                "home.view",
                "space",
                "expected \"ground\", \"above\" or \"turns\"",
            ),
        ] {
            let refused = format!("{:#}", set(&paths, name, word, &nobody).unwrap_err());
            assert!(refused.contains(right), "{name} {word}: {refused}");
        }
        assert_eq!(std::fs::read_to_string(&paths.config).unwrap(), before);
    }

    /// A display that gives every request the same answer, and what it was asked first.
    fn stand_in(answer: &'static str) -> (u16, std::sync::mpsc::Receiver<String>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let (sender, asked) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let mut head = String::new();
                while !head.ends_with("\r\n\r\n") {
                    let mut more = [0; 1024];
                    let length = stream.read(&mut more).unwrap();
                    head.push_str(&String::from_utf8_lossy(&more[..length]));
                }
                let _ = sender.send(head);
                let _ = stream.write_all(answer.as_bytes());
            }
        });
        (port, asked)
    }

    #[test]
    fn talks_to_the_port_that_the_display_has_and_not_to_the_one_in_the_settings() {
        let folder = tempfile::tempdir().unwrap();
        let paths = Paths {
            config: folder.path().join("receiver.toml"),
            state: folder.path().join("state"),
        };
        let state = StateFolder::open(&paths.state).unwrap();
        let key = state.api_key().unwrap();
        let (other, asked_other) = stand_in("HTTP/1.1 401 Unauthorized\r\n\r\n{}");
        let (own, asked) = stand_in("HTTP/1.1 200 OK\r\n\r\n{}");
        std::fs::write(&paths.config, format!("port = {other}\n")).unwrap();

        state.save_port(own).unwrap();
        carry_out(&Command::Status, &paths).unwrap();
        let request = asked.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(request.contains(&key), "{request}");
        assert!(
            asked_other.try_recv().is_err(),
            "the key went to a stranger"
        );

        // It has ended, and another program answers where the settings say.
        state.forget_port(own);
        let refused = carry_out(&Command::Status, &paths).unwrap_err().to_string();
        assert!(
            refused.contains("does not know the key of this display"),
            "{refused}"
        );
    }

    #[test]
    fn a_place_is_a_command_with_an_empty_value_too() {
        assert_eq!(
            parse(["set", "place", ""].map(OsString::from)).unwrap().0,
            Command::Set {
                name: "place".into(),
                value: String::new()
            }
        );
    }

    #[test]
    fn says_which_town_it_took() {
        let chicago = |region: &str, country: &str, code: &str, lat: f64, lon: f64| Found {
            name: "Chicago".into(),
            region: Some(region.into()),
            country: Some(country.into()),
            country_code: Some(code.into()),
            lat: crate::config::Degrees::new(lat).unwrap(),
            lon: crate::config::Degrees::new(lon).unwrap(),
        };
        let illinois = chicago("Illinois", "United States", "US", 41.85003, -87.65005);
        let (place, words) = took("chicago", std::slice::from_ref(&illinois)).unwrap();
        assert_eq!(
            words,
            "This display is now in Chicago, Illinois, United States (41.85, -87.65)."
        );
        assert_eq!(
            (place.name.as_str(), place.country.as_deref()),
            ("Chicago", Some("US"))
        );

        let jalisco = chicago("Jalisco", "Mexico", "MX", 22.33944, -104.15972);
        let (place, words) = took("chicago", &[illinois, jalisco]).unwrap();
        assert_eq!(place.coordinates(), "41.85, -87.65");
        assert!(words.contains("others of that name"), "{words}");

        let nowhere = took("Xyzzyville", &[]).unwrap_err().to_string();
        assert!(
            nowhere.starts_with("no place called \"Xyzzyville\" was found"),
            "{nowhere}"
        );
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

        let mut elsewhere = idle.clone();
        elsewhere["address"] = json!("[::]:33595");
        assert!(describe(&elsewhere).ends_with("\nSettings: http://localhost:33595"));

        let mut placed = idle.clone();
        placed["place"] =
            json!({ "name": "Chicago", "lat": 41.85, "lon": -87.65, "country": "US" });
        placed["weather"] = json!({ "unit": "auto", "problem": null, "now": { "temp": 24.8, "unit": "F", "code": 3 } });
        assert!(
            describe(&placed)
                .ends_with("\nCode: K7 4M9X\nPlace: Chicago (41.85, -87.65), 25 °F there now."),
            "{}",
            describe(&placed)
        );
        placed["weather"]["now"]["temp"] = json!(-0.4);
        assert!(describe(&placed).ends_with(", 0 °F there now."));
        placed["place"]["name"] = json!("");
        placed["weather"] = json!({ "unit": "auto", "problem": "silent", "now": null });
        assert!(
            describe(&placed)
                .ends_with("\nPlace: 41.85, -87.65, no weather: the service does not answer."),
            "{}",
            describe(&placed)
        );

        placed["weather"] = json!({ "unit": "auto", "asks": false, "problem": null, "now": null });
        assert!(
            describe(&placed)
                .ends_with("\nPlace: 41.85, -87.65. Nobody is asked for the weather there."),
            "{}",
            describe(&placed)
        );
        placed["weather"] =
            json!({ "unit": "auto", "asks": true, "problem": "silent", "now": null });

        // What the home screen shows, in the words that `set` takes.
        placed["home"] = json!({ "showName": true, "showClock": false, "showDate": true, "weather": "detailed", "card": "wide", "view": "above" });
        assert!(
            describe(&placed).ends_with(
                "does not answer.\nHome screen: name on, clock off, date on, weather detailed, card wide, view above."
            ),
            "{}",
            describe(&placed)
        );
        let mut nowhere = idle.clone();
        nowhere["home"] = json!({ "showName": false, "showClock": true, "showDate": false, "weather": "simple", "card": "tall" });
        assert!(
            describe(&nowhere).ends_with(
                "\nCode: K7 4M9X\nHome screen: name off, clock on, date off, weather simple (no place yet), card tall."
            ),
            "{}",
            describe(&nowhere)
        );
        nowhere["home"]["weather"] = json!("off");
        assert!(describe(&nowhere).ends_with(", weather off, card tall."));

        nowhere["home"]["url"] = json!("https://board.example");
        assert!(describe(&nowhere).ends_with("\nHome screen: https://board.example"));
        nowhere["home"]["problem"] = json!("not_loaded");
        assert!(
            describe(&nowhere)
                .contains("\nHome screen: https://board.example did not load. It is tried again")
        );

        let mut tv = idle.clone();
        for (airplay, line) in [
            (json!({ "state": "off" }), "\nCode: K7 4M9X"),
            (
                json!({ "state": "ready", "code": "0417" }),
                "\nAirPlay: this display is in the list. Its code is 0417.",
            ),
            (
                json!({ "state": "failed", "code": "", "problem": { "kind": "missing" } }),
                "\nAirPlay: UxPlay is not installed. On Debian and Ubuntu: sudo apt install uxplay. It asks for no code.",
            ),
            (
                json!({ "state": "failed", "code": "", "problem": { "kind": "old", "detail": "1.46" } }),
                "\nAirPlay: this is UxPlay 1.46, and it takes 1.68 or later. It asks for no code.",
            ),
        ] {
            tv["airplay"] = airplay;
            let words = describe(&tv);
            assert!(words.ends_with(line), "{words}");
        }
    }
}
