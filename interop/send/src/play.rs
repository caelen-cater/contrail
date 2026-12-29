//! Puts something on a display, and stays to control it.

use std::{
    io::{self, BufRead, IsTerminal, Write},
    path::Path,
    time::{Duration, Instant},
};

use anyhow::{Context, Result, bail};
use contrail_core::{
    Millis,
    backend::{BackendError, BackendEvent, Cast, Command, Connection, ConnectionState, Playback},
    message::PlaybackState,
};
use contrail_interop_serve::{FileServer, Offer};
use tokio::{
    sync::mpsc,
    time::{interval, sleep_until},
};

use crate::{
    Wish,
    displays::{Choice, Displays},
    words::{self, Source, THE_DISPLAY},
};

/// A display that is switched on answers within a second or two.
const FIRST_ANSWER: Duration = Duration::from_secs(20);
/// Both ends keep a broken connection for a minute, and what is on goes on.
const COMING_BACK: Duration = Duration::from_secs(60);
/// How many numbers a Contrail display takes before it gets a new code (PROTOCOL.md, section 10.3).
const NUMBER_TRIES: u32 = 3;

pub type Lines = mpsc::UnboundedReceiver<String>;

/// What there is to play.
#[derive(Clone, Copy)]
enum What<'a> {
    Link(&'a str),
    File(&'a Path),
}

impl<'a> What<'a> {
    /// Looks at it before a display is asked for anything.
    fn read(text: &'a str) -> Result<Self> {
        if text.starts_with("http://") || text.starts_with("https://") {
            return Ok(Self::Link(text));
        }
        let path = Path::new(text);
        if !path.is_file() {
            bail!(
                "{text} is not a file on this computer, and not a link. A link starts with http:// or https://."
            );
        }
        std::fs::File::open(path).with_context(|| format!("{text} cannot be opened"))?;
        Ok(Self::File(path))
    }
}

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

/// `otherwise` is what to do where nobody can answer.
pub async fn ask(lines: &mut Lines, question: &str, otherwise: &str) -> Result<String> {
    print!("{question} ");
    io::stdout().flush()?;
    match lines.recv().await {
        Some(line) => Ok(line),
        None => bail!("There is nobody to answer that here. {otherwise}"),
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
                print!("{}  {}", number + 1, device.name);
                match displays.is_here(&device.key) {
                    true => println!(),
                    false => println!("  {}", words::NOT_SEEN),
                }
            }
            let answer = ask(lines, "Which one?", "Name one with --on.").await?;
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

pub async fn play(displays: &mut Displays, wish: Wish) -> Result<()> {
    let what = wish.what.as_deref().map(What::read).transpose()?;
    let mut lines = lines();
    match &wish.on {
        Some(link) if link.contains("://") => println!("Looking for {THE_DISPLAY}"),
        Some(name) => println!("Looking for {name}"),
        None => {}
    }
    let mut choice = choose(displays, &mut lines, &wish).await?;
    if choice.code.is_none() {
        choice.code.clone_from(&wish.code);
    }
    if choice.needs_code && choice.code.is_none() {
        // The only AirPlay device that wants something in advance has a password.
        let question = match choice.needs_company() {
            true => format!("Type the AirPlay password of {}:", choice.name),
            false => format!("Type the code {} shows:", choice.name),
        };
        let otherwise = "Add it with --code.";
        choice.code = Some(ask(&mut lines, &question, otherwise).await?);
    }
    let mut name = choice.name.clone();
    if let Some(part) = &wish.on
        && !part.contains("://")
        && part.to_lowercase() != name.to_lowercase()
    {
        println!("Found {name}");
    }
    if wish.leave && choice.needs_company() {
        bail!("{name} plays only while this computer is there. Leave out --leave.");
    }
    if wish.on.is_none() {
        println!("Looking for {name}");
    }
    let mut on = match displays.connect(&choice).await {
        Ok(on) => on,
        Err(error) => bail!(words::refused(&error, &name)),
    };

    let mut screen = Screen {
        is_terminal: io::stdout().is_terminal(),
        last: String::new(),
    };
    // It is served for as long as this lives.
    let mut file = None;
    let mut shown: Option<Shown> = None;
    let mut asks_for_number = false;
    let mut wrong_numbers = 0;
    let mut has_answered = false;
    let mut give_up = Some(Instant::now() + FIRST_ANSWER);
    let mut closer = 0..3;
    let mut is_cast = false;
    let mut has_started = false;
    let mut second = interval(Duration::from_secs(1));
    loop {
        tokio::select! {
            event = displays.next() => match event {
                None => bail!(words::refused(&BackendError::Unreachable, &name)),
                Some(BackendEvent::Connection(from, _) | BackendEvent::Playback(from, _)) if from != on => {}
                Some(BackendEvent::Connection(_, state)) => match state {
                    ConnectionState::Connecting => {
                        give_up = Some(Instant::now() + if has_answered { COMING_BACK } else { FIRST_ANSWER });
                        if has_answered {
                            screen.say(&format!("The connection to {name} dropped. Getting it back."));
                        }
                    }
                    ConnectionState::WaitingForApproval { number } => {
                        asks_for_number = number;
                        has_answered = true;
                        give_up = None;
                        if number && displays.knows(&choice) {
                            screen.say(&words::doubt(&name));
                        }
                        screen.say(&if number {
                            format!("Type the number {name} shows, and press Enter.")
                        } else {
                            format!("Say yes on {name}. It is asking about this computer.")
                        });
                    }
                    ConnectionState::Ready => {
                        asks_for_number = false;
                        give_up = None;
                        if name == THE_DISPLAY && let Some(its_own) = displays.name(&choice.key).await {
                            name = its_own;
                        }
                        let is_file = matches!(what, Some(What::File(_))) && !is_cast;
                        if is_file && displays.direct_address(&on).await.is_none() {
                            let next = match closer.next() {
                                Some(_) => displays.come_closer(&on, &choice).await,
                                None => None,
                            };
                            match next {
                                Some(Ok(next)) => on = next,
                                Some(Err(error)) => bail!(words::refused(&error, &name)),
                                None => bail!(words::elsewhere(&name)),
                            }
                            has_answered = false;
                            give_up = Some(Instant::now() + FIRST_ANSWER);
                            continue;
                        }
                        has_answered = true;
                        if !is_cast && let Some(what) = what {
                            is_cast = true;
                            let cast = cast(displays, &on, what, &wish, &mut file, &name).await?;
                            put_on(displays, &on, cast, wish.replace).await?;
                        }
                    }
                    ConnectionState::Ended(BackendError::Refused) if wrong_numbers >= NUMBER_TRIES => {
                        bail!(words::three_wrong_numbers(&name))
                    }
                    ConnectionState::Ended(error) => bail!(words::refused(&error, &name)),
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
                        displays.command(&on, Command::Stop).await.map_err(|error| anyhow::anyhow!(words::refused(&error, &name)))?;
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
                    let answer = ask(&mut lines, "Replace it? [y/N]", "Yours can replace it with --replace.").await?;
                    if !matches!(answer.to_lowercase().as_str(), "y" | "yes") {
                        displays.leave(&on).await;
                        return Ok(());
                    }
                    if let Some(what) = what {
                        let cast = cast(displays, &on, what, &wish, &mut file, &name).await?;
                        put_on(displays, &on, cast, true).await?;
                    }
                }
                // The display says itself when it was the last try.
                Some(BackendEvent::Refused(_, BackendError::Code)) if asks_for_number => {
                    wrong_numbers += 1;
                    if wrong_numbers < NUMBER_TRIES {
                        screen.say(&format!("That is not the number. Look at {name} again."));
                    }
                }
                Some(BackendEvent::Refused(_, error)) => {
                    screen.say(&words::refused(&error, &name));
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
                let is_quiet = (has_started || !is_cast)
                    && shown.as_ref().is_some_and(|shown| shown.playback.state == PlaybackState::Idle);
                match read(&line, shown.as_ref()) {
                    Typed::Command(command) if is_quiet && !matches!(command, Command::Volume { .. }) => {
                        screen.say(&format!("Nothing is on {name}."));
                    }
                    Typed::Command(command) => {
                        if let Err(error) = displays.command(&on, command).await {
                            screen.say(&words::refused(&error, &name));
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
            () = sleep_until(give_up.unwrap_or_else(Instant::now).into()), if give_up.is_some() => {
                displays.leave(&on).await;
                bail!(words::refused(&BackendError::Unreachable, &name));
            }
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
    what: What<'_>,
    wish: &Wish,
    file: &mut Option<Offer>,
    name: &str,
) -> Result<Cast> {
    let (url, mime, usual) = match what {
        What::Link(url) => (url.to_owned(), None, None),
        What::File(path) => {
            let Some(display) = displays.direct_address(on).await else {
                bail!(words::elsewhere(name));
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
        }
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
