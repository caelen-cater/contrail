//! Tries everything on one display, and says how it went in words that can be passed on:
//! no names, no addresses, nothing about the network.

use std::{
    io::{self, IsTerminal},
    net::IpAddr,
    time::{Duration, Instant},
};

use anyhow::{Result, bail};
use contrail_core::{
    backend::{BackendError, BackendEvent, Cast, Command, Connection, ConnectionState, Playback},
    message::{ErrorCode, PlaybackState},
};
use contrail_interop_serve::FileServer;
use tokio::time::timeout;

use crate::{
    Wish,
    displays::{Choice, Displays},
    play::{Lines, ask, choose, lines},
    words::{self, THE_DISPLAY},
};

#[cfg(any(feature = "airplay", feature = "google-cast"))]
mod screen;

const PATIENCE: Duration = Duration::from_secs(40);
/// For a question that nothing on the command line can answer in advance.
const IN_A_TERMINAL: &str = "Run it in a terminal.";

struct Check<'a> {
    displays: &'a mut Displays,
    lines: Lines,
    on: Connection,
    last: Option<Playback>,
    began: Instant,
    failures: u32,
    /// Something was left out that would have needed another program, or another network.
    is_partial: bool,
    /// The display did not get through to this computer.
    is_shut_out: bool,
    /// Somebody is there to say what the display shows.
    #[cfg_attr(
        not(any(feature = "airplay", feature = "google-cast")),
        allow(dead_code)
    )]
    has_person: bool,
}

impl Check<'_> {
    fn report(&mut self, what: &str, how: Result<String, String>) -> bool {
        let time = self.began.elapsed().as_secs_f64();
        let is_ok = how.is_ok();
        let (mark, words) = match how {
            Ok(words) => ("ok", words),
            Err(words) => ("FAILED", words),
        };
        println!("{mark:6}  {what:32}  {time:4.1} s  {words}");
        let trace = self.displays.trace();
        if !is_ok && !trace.is_empty() {
            println!("        before that: {}", trace.join(", "));
        }
        self.failures += u32::from(!is_ok);
        self.began = Instant::now();
        is_ok
    }

    async fn ask(&mut self, command: Command) {
        self.began = Instant::now();
        let _ = self.displays.command(&self.on, command).await;
    }

    /// Waits for a state that fits, or for the reason why it will not come.
    async fn wait(&mut self, fits: impl Fn(&Playback) -> bool) -> Result<String, String> {
        let wait = async {
            loop {
                match self.displays.next().await {
                    Some(BackendEvent::Connection(from, _) | BackendEvent::Playback(from, _))
                        if from != self.on => {}
                    Some(BackendEvent::Playback(_, playback)) => {
                        let found = fits(&playback);
                        let has_failed = playback.state == PlaybackState::Error;
                        self.last = Some(playback.clone());
                        if found {
                            return Ok(String::new());
                        }
                        if has_failed {
                            let code = playback.error.as_ref().map(ErrorCode::as_str);
                            return Err(code.unwrap_or("it did not say why").to_owned());
                        }
                    }
                    Some(BackendEvent::Refused(_, error)) => return Err(error.to_string()),
                    Some(BackendEvent::Connection(
                        _,
                        ConnectionState::WaitingForApproval { number: true },
                    )) => {
                        let question = "        Type the code the display shows:";
                        let code = ask(&mut self.lines, question, IN_A_TERMINAL).await;
                        let code = code.map_err(|error| error.to_string())?;
                        let code = Command::ApprovalNumber(code);
                        let _ = self.displays.command(&self.on, code).await;
                    }
                    Some(BackendEvent::Connection(_, ConnectionState::Ended(error))) => {
                        self.is_shut_out |= is_shut_out(&error);
                        return Err(format!("the connection ended: {error}"));
                    }
                    Some(_) => {}
                    None => return Err("the program is over".to_owned()),
                }
            }
        };
        let found = timeout(PATIENCE, wait).await;
        found.unwrap_or_else(|_| {
            let last = self.last.as_ref().map(|playback| playback.state);
            Err(format!("nothing in 40 seconds, and the last was {last:?}"))
        })
    }

    /// The address of the display, for a film that it has to fetch from here.
    async fn come_closer(&mut self, choice: &Choice) -> Option<IpAddr> {
        for _ in 0..3 {
            let address = self.displays.direct_address(&self.on).await;
            if address.is_some() {
                return address;
            }
            self.on = self.displays.come_closer(&self.on, choice).await?.ok()?;
            self.wait(|_| true).await.ok()?;
        }
        self.displays.direct_address(&self.on).await
    }

    async fn state(&mut self, what: &str, state: PlaybackState) -> bool {
        let how = self.wait(|playback| playback.state == state).await;
        self.report(what, how)
    }
}

pub async fn check(displays: &mut Displays, wish: Wish) -> Result<()> {
    // Before anything reads from there: Windows answers this for a pipe only once nobody
    // waits for a line from it, which is never.
    let has_person = io::stdin().is_terminal();
    let mut lines = lines();
    let mut choice = choose(displays, &mut lines, &wish).await?;
    choice.code = choice.code.or(wish.code);
    if choice.needs_code && choice.code.is_none() {
        bail!("Play something on this display first, so that it knows this computer.");
    }
    println!(
        "contrail-send {} on {}",
        env!("CARGO_PKG_VERSION"),
        std::env::consts::OS
    );
    let began = Instant::now();
    let on = match displays.connect(&choice).await {
        Ok(on) => on,
        Err(error) => bail!(words::refused(&error, THE_DISPLAY)),
    };
    let mut check = Check {
        displays,
        lines,
        on,
        last: None,
        began,
        failures: 0,
        is_partial: false,
        is_shut_out: false,
        has_person,
    };
    let how = check.wait(|_| true).await;
    let answers = check.report("it answers", how);
    // An address says nothing about what is there until it has been asked.
    println!("        {}", check.displays.describe(&choice.key));
    if !answers {
        bail!("Nothing else was tried.");
    }
    let is_quiet = |playback: &Playback| playback.state == PlaybackState::Idle;
    if !check.last.as_ref().is_some_and(is_quiet) && !wish.replace {
        bail!("Something is on. Stop it first, or add --replace.");
    }
    film(&mut check, &choice, wish.replace).await?;
    let list = check.displays.list().await;
    let device = list.iter().find(|device| device.key == choice.key);
    let why = match choice.key.system.as_str() {
        "contrail" => Some("this program has no browser to make one with"),
        _ if check.is_shut_out => Some("the film did not get through"),
        _ if device.is_some_and(|device| device.abilities.mirror) => None,
        _ => Some("the display says that it takes none"),
    };
    check.is_partial |= choice.key.system == "contrail" || check.is_shut_out;
    match why {
        Some(why) => println!("        a live screen                     not tried: {why}"),
        #[cfg(any(feature = "airplay", feature = "google-cast"))]
        None => screen::show(&mut check, &choice.key.system, wish.replace).await?,
        #[cfg(not(any(feature = "airplay", feature = "google-cast")))]
        None => {}
    }

    let (failures, is_partial) = (check.failures, check.is_partial);
    let is_shut_out = check.is_shut_out;
    let on = check.on.clone();
    displays.leave(&on).await;
    println!();
    match failures {
        0 if is_partial => println!("What was tried worked."),
        0 => println!("Everything worked."),
        1 => println!("One thing did not work."),
        _ => println!("{failures} things did not work."),
    }
    if is_shut_out {
        bail!(words::shut_out(THE_DISPLAY));
    }
    if failures > 0 {
        bail!("Please pass this on as it is. Nothing in it is about you or your network.");
    }
    Ok(())
}

async fn film(check: &mut Check<'_>, choice: &Choice, replace: bool) -> Result<()> {
    let path = std::env::temp_dir().join(format!("contrail-check-{}.mp4", std::process::id()));
    std::fs::write(&path, include_bytes!("../assets/film.mp4"))?;
    let offer = FileServer::start().await?.offer(&path)?;
    let Some(display) = check.come_closer(choice).await else {
        check.is_partial = true;
        println!(
            "        a film                            not tried: the display is not on this network"
        );
        return Ok(());
    };
    let cast = Cast::Url {
        url: offer.url(display)?,
        mime: Some(offer.mime().to_owned()),
        title: Some("Ten seconds".to_owned()),
        poster: None,
        start_at: 0,
    };
    check.ask(Command::Cast { cast, replace }).await;
    let is_on = |playback: &Playback| playback.state == PlaybackState::Playing;
    let mut how = check.wait(is_on).await;
    if let Err(why) = &mut how
        && !offer.was_asked_for()
    {
        check.is_shut_out |= why == ErrorCode::LoadFailed.as_str();
        *why += ", and the display never came to fetch the film";
    }
    if check.report("a film starts", how) {
        check.ask(Command::Pause).await;
        check.state("it pauses", PlaybackState::Paused).await;
        check.ask(Command::Seek(6_000)).await;
        let there = check.wait(|playback| playback.position.abs_diff(6_000) < 2_000);
        let there = there.await;
        check.report("it goes to another place", there);
        check.ask(Command::Play).await;
        check.state("it goes on", PlaybackState::Playing).await;
        volume(check).await;
        check.began = Instant::now();
        check
            .state("it comes to its end", PlaybackState::Ended)
            .await;
        check
            .state("the home screen comes back", PlaybackState::Idle)
            .await;
    }
    drop(offer);
    let _ = std::fs::remove_file(path);
    Ok(())
}

#[allow(unused_variables)]
fn is_shut_out(error: &BackendError) -> bool {
    #[cfg(feature = "airplay")]
    return *error == BackendError::Other(contrail_interop_airplay::SHUT_OUT.to_owned());
    #[cfg(not(feature = "airplay"))]
    false
}

async fn volume(check: &mut Check<'_>) {
    let before = check.last.as_ref().map_or(50, |last| last.volume.level);
    let other = if before > 50 { before - 5 } else { before + 5 };
    for (what, level) in [("the volume changes", other), ("and back", before)] {
        let volume = Command::Volume {
            level: Some(level),
            muted: None,
        };
        check.ask(volume).await;
        // Televisions have fewer steps than a hundred.
        let how = check.wait(|playback| playback.volume.level.abs_diff(level) <= 3);
        let how = how.await;
        if how == Err(BackendError::NotSupported.to_string()) {
            println!("        {what:32}  not possible: it keeps its volume to itself");
            return;
        }
        if !check.report(what, how) {
            return;
        }
    }
}
