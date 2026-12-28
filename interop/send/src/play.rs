//! Puts something on a display, and stays to control it.

use std::{
    io::{self, BufRead, IsTerminal, Write},
    path::Path,
    time::{Duration, Instant},
};

use anyhow::{Result, bail};
use contrail_core::{
    Millis,
    backend::{BackendError, BackendEvent, Cast, Command, Connection, ConnectionState, Playback},
    message::PlaybackState,
};
use contrail_interop_serve::{FileServer, Offer};
use tokio::{sync::mpsc, time::interval};

use crate::{
    Wish,
    displays::{Choice, Displays},
    words::{self, Source},
};

pub type Lines = mpsc::UnboundedReceiver<String>;

/// Lines that the person types. A thread of its own, because reading cannot be stopped.
pub fn lines() -> Lines {
    let (send, receive) = mpsc::unbounded_channel();
    std::thread::spawn(move || {
        for line in io::stdin().lock().lines() {
            let Ok(line) = line else { return };
            if send.send(line.trim().to_owned()).is_err() {
                return;
            }
        }
    });
    receive
}

/// The next line, or never, when there is nobody to type one.
async fn line(lines: &mut Lines) -> String {
    match lines.recv().await {
        Some(line) => line,
        None => std::future::pending().await,
    }
}

pub async fn ask(lines: &mut Lines, question: &str) -> Result<String> {
    print!("{question} ");
    io::stdout().flush()?;
    match lines.recv().await {
        Some(line) => Ok(line),
        None => bail!("There is nobody to answer that here."),
    }
}

pub async fn choose(displays: &mut Displays, lines: &mut Lines, wish: &Wish) -> Result<Choice> {
    if let Some(wanted) = &wish.on {
        return displays.find(wanted).await;
    }
    let mut devices = displays.look(Duration::from_secs(3)).await;
    match devices.len() {
        0 => bail!(
            "There is no display on this network, or it hides them. Name one with --on, and the link behind its QR code."
        ),
        1 => {}
        _ => {
            for (number, device) in devices.iter().enumerate() {
                println!("{}  {}", number + 1, device.name);
            }
            let answer = ask(lines, "Which one?").await?;
            let number = answer
                .parse::<usize>()
                .ok()
                .filter(|n| (1..=devices.len()).contains(n));
            let Some(number) = number else {
                bail!("{answer} is not one of them.");
            };
            devices.swap(0, number - 1);
        }
    }
    Ok(devices.swap_remove(0).into())
}

/// The last thing that the display said, and when.
struct Shown {
    playback: Playback,
    at: Instant,
}

impl Shown {
    fn position(&self) -> Millis {
        let playback = &self.playback;
        let gone = match playback.state {
            PlaybackState::Playing => self.at.elapsed().as_millis() as Millis,
            _ => 0,
        };
        let position = playback.position.saturating_add(gone);
        playback.duration.map_or(position, |end| position.min(end))
    }
}

/// One line that is written over in a terminal, and one for each change elsewhere.
struct Screen {
    is_terminal: bool,
    last: String,
}

impl Screen {
    fn show(&mut self, shown: &Shown, is_change: bool) {
        let line = words::state(&shown.playback, shown.position());
        if self.is_terminal && line != self.last {
            print!("\r\x1b[K{line}");
            let _ = io::stdout().flush();
        } else if !self.is_terminal && is_change {
            println!("{line}");
        }
        self.last = line;
    }

    fn say(&mut self, words: &str) {
        if self.is_terminal {
            print!("\r\x1b[K");
        }
        println!("{words}");
        self.last.clear();
    }
}

pub async fn play(displays: &mut Displays, mut wish: Wish) -> Result<()> {
    let mut lines = lines();
    let mut choice = choose(displays, &mut lines, &wish).await?;
    if choice.code.is_none() {
        choice.code = wish.code.take();
    }
    if choice.needs_code && choice.code.is_none() {
        // The only AirPlay device that wants something in advance has a password.
        let question = match choice.needs_company() {
            true => format!("Type the AirPlay password of {}:", choice.name),
            false => format!("Type the code on {}:", choice.name),
        };
        choice.code = Some(ask(&mut lines, &question).await?);
    }
    let name = choice.name.clone();
    if wish.leave && choice.needs_company() {
        bail!("{name} plays only while this computer is there. Leave out --leave.");
    }
    let refused = |error: &BackendError| words::refused(error, &name);
    let on = match displays.connect(&choice).await {
        Ok(on) => on,
        Err(error) => bail!(refused(&error)),
    };

    let mut screen = Screen {
        is_terminal: io::stdout().is_terminal(),
        last: String::new(),
    };
    // It is served for as long as this lives.
    let mut file = None;
    let mut shown: Option<Shown> = None;
    let mut asks_for_number = false;
    let mut is_cast = false;
    let mut has_started = false;
    let mut second = interval(Duration::from_secs(1));
    loop {
        tokio::select! {
            event = displays.next() => match event {
                None => bail!(refused(&BackendError::Unreachable)),
                Some(BackendEvent::Connection(_, state)) => match state {
                    ConnectionState::Connecting => {}
                    ConnectionState::WaitingForApproval { number } => {
                        asks_for_number = number;
                        if number && displays.knows(&choice) {
                            screen.say(&words::doubt(&name));
                        }
                        screen.say(&if number {
                            format!("Type the number on {name}, and press Enter.")
                        } else {
                            format!("Say yes on {name}. It is asking about this computer.")
                        });
                    }
                    ConnectionState::Ready => {
                        asks_for_number = false;
                        if !is_cast && let Some(what) = &wish.what {
                            is_cast = true;
                            let cast = cast(displays, &on, what, &wish, &mut file, &name).await?;
                            put_on(displays, &on, cast, wish.replace).await?;
                        }
                    }
                    ConnectionState::Ended(error) => bail!(refused(&error)),
                },
                Some(BackendEvent::Playback(_, playback)) => {
                    let now = Shown { playback, at: Instant::now() };
                    let changed = shown.as_ref().is_none_or(|shown| {
                        let (old, new) = (&shown.playback, &now.playback);
                        old.position != new.position || old.state != new.state || old.volume != new.volume
                    });
                    screen.show(&now, changed);
                    let playback = &now.playback;
                    if playback.own && playback.state == PlaybackState::Error {
                        let source = file.as_ref().map_or(Source::Link, |file: &Offer| {
                            Source::File { was_asked_for: file.was_asked_for() }
                        });
                        let words = words::failed(playback.error.as_ref(), source, &name);
                        displays.command(&on, Command::Stop).await.map_err(|error| anyhow::anyhow!(refused(&error)))?;
                        displays.leave(&on).await;
                        screen.say("");
                        bail!(words);
                    }
                    if playback.own && playback.state == PlaybackState::Playing {
                        has_started = true;
                        if wish.leave && file.is_none() {
                            screen.say(&format!("It plays on {name} without this computer."));
                            displays.leave(&on).await;
                            return Ok(());
                        }
                    }
                    let is_over = has_started && !playback.own && wish.what.is_some();
                    shown = Some(now);
                    if is_over {
                        screen.say(&format!("Nothing of yours is on {name} any more."));
                        displays.leave(&on).await;
                        return Ok(());
                    }
                }
                Some(BackendEvent::Refused(_, BackendError::Busy { by })) if !wish.replace && !lines.is_closed() => {
                    let who = by.as_deref().unwrap_or("Someone");
                    screen.say(&format!("{who} is showing something on {name}."));
                    let answer = ask(&mut lines, "Replace it? [y/N]").await?;
                    if !matches!(answer.to_lowercase().as_str(), "y" | "yes") {
                        displays.leave(&on).await;
                        return Ok(());
                    }
                    if let Some(what) = &wish.what {
                        let cast = cast(displays, &on, what, &wish, &mut file, &name).await?;
                        put_on(displays, &on, cast, true).await?;
                    }
                }
                Some(BackendEvent::Refused(_, error)) => {
                    screen.say(&refused(&error));
                    if wish.what.is_some() && !has_started {
                        displays.leave(&on).await;
                        bail!("Nothing was played.");
                    }
                }
                Some(_) => {}
            },
            line = line(&mut lines) => {
                if asks_for_number {
                    let _ = displays.command(&on, Command::ApprovalNumber(line)).await;
                    continue;
                }
                match read(&line, shown.as_ref()) {
                    Typed::Command(command) => {
                        if let Err(error) = displays.command(&on, command).await {
                            screen.say(&refused(&error));
                        }
                    }
                    Typed::Leave => {
                        if choice.needs_company() {
                            screen.say("AirPlay needs this computer for it, so it stops now.");
                        } else if file.is_some() {
                            screen.say("The file is on this computer, so it stops now.");
                            let _ = displays.command(&on, Command::Stop).await;
                        }
                        displays.leave(&on).await;
                        return Ok(());
                    }
                    Typed::Nothing => {}
                    Typed::Nonsense => screen.say("pause, play, stop, seek 1:30, volume 40, mute, unmute or leave"),
                }
            },
            _ = second.tick() => if let Some(shown) = &shown && screen.is_terminal {
                screen.show(shown, false);
            },
            _ = tokio::signal::ctrl_c() => {
                screen.say("");
                if file.is_some() {
                    let _ = displays.command(&on, Command::Stop).await;
                }
                displays.leave(&on).await;
                return Ok(());
            }
        }
    }
}

async fn put_on(displays: &Displays, on: &Connection, cast: Cast, replace: bool) -> Result<()> {
    let sent = displays.command(on, Command::Cast { cast, replace }).await;
    sent.map_err(|error| anyhow::anyhow!(error))
}

async fn cast(
    displays: &Displays,
    on: &Connection,
    what: &str,
    wish: &Wish,
    file: &mut Option<Offer>,
    name: &str,
) -> Result<Cast> {
    let (url, mime, usual) = if what.starts_with("http://") || what.starts_with("https://") {
        (what.to_owned(), None, None)
    } else {
        let path = Path::new(what);
        if !path.is_file() {
            bail!(
                "{what} is not a file on this computer, and not a link. A link starts with http:// or https://."
            );
        }
        let Some(display) = displays.direct_address(on).await else {
            bail!(
                "{name} is not on this network, so it cannot get a file from here. A link works."
            );
        };
        let offer = match file.take() {
            Some(offer) => offer,
            None => FileServer::start().await?.offer(path)?,
        };
        let (url, mime) = (offer.url(display)?, offer.mime().to_owned());
        *file = Some(offer);
        let title = path
            .file_stem()
            .map(|name| name.to_string_lossy().into_owned());
        (url, Some(mime), title)
    };
    Ok(Cast::Url {
        url,
        mime,
        title: wish.title.clone().or(usual),
        poster: None,
        start_at: wish.start,
    })
}

enum Typed {
    Command(Command),
    Leave,
    Nothing,
    Nonsense,
}

fn read(line: &str, shown: Option<&Shown>) -> Typed {
    let (word, rest) = line.split_once(' ').unwrap_or((line, ""));
    let volume = |level, muted| Typed::Command(Command::Volume { level, muted });
    match (word, rest.trim()) {
        ("", _) => Typed::Nothing,
        ("play", "") => Typed::Command(Command::Play),
        ("pause", "") => Typed::Command(Command::Pause),
        ("stop", "") => Typed::Command(Command::Stop),
        ("leave" | "quit" | "exit", "") => Typed::Leave,
        ("mute", "") => volume(None, Some(true)),
        ("unmute", "") => volume(None, Some(false)),
        ("volume", level) => match level.parse() {
            Ok(level @ 0..=100) => volume(Some(level), None),
            _ => Typed::Nonsense,
        },
        ("seek", to) => {
            let here = shown.map_or(0, Shown::position);
            let step = |text| words::time(text);
            let time = if let Some(on) = to.strip_prefix('+') {
                step(on).map(|time| here.saturating_add(time))
            } else if let Some(back) = to.strip_prefix('-') {
                step(back).map(|time| here.saturating_sub(time))
            } else {
                words::time(to)
            };
            time.map_or(Typed::Nonsense, |time| Typed::Command(Command::Seek(time)))
        }
        _ => Typed::Nonsense,
    }
}
