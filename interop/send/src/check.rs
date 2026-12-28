//! Tries everything on one display, and says how it went in words that can be passed on:
//! no names, no addresses, nothing about the network.

use std::{
    io::{IsTerminal, Write},
    time::{Duration, Instant},
};

use anyhow::{Result, bail};
use contrail_core::{
    backend::{BackendEvent, Cast, Command, Connection, ConnectionState, Playback},
    message::PlaybackState,
};
use contrail_interop_cast::{Codec, Frame, MirrorEvent, MirrorOffer};
use contrail_interop_serve::FileServer;
use tokio::time::{interval, timeout};

use crate::{
    Wish, clip,
    displays::Displays,
    play::{Lines, ask, choose, lines},
    words,
};

const PATIENCE: Duration = Duration::from_secs(40);
const MIRROR_FOR: Duration = Duration::from_secs(12);

struct Check<'a> {
    displays: &'a mut Displays,
    on: Connection,
    last: Option<Playback>,
    began: Instant,
    failures: u32,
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
                    Some(BackendEvent::Playback(_, playback)) => {
                        let found = fits(&playback);
                        let has_failed = playback.state == PlaybackState::Error;
                        self.last = Some(playback.clone());
                        if found {
                            return Ok(String::new());
                        }
                        if has_failed {
                            return Err(format!("{:?}", playback.error));
                        }
                    }
                    Some(BackendEvent::Refused(_, error)) => return Err(error.to_string()),
                    Some(BackendEvent::Connection(_, ConnectionState::Ended(error))) => {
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

    async fn state(&mut self, what: &str, state: PlaybackState) -> bool {
        let how = self.wait(|playback| playback.state == state).await;
        self.report(what, how)
    }
}

pub async fn check(displays: &mut Displays, wish: Wish) -> Result<()> {
    let mut lines = lines();
    let choice = choose(displays, &mut lines, &wish).await?;
    if choice.needs_code {
        bail!("Play something on this display first, so that it knows this computer.");
    }
    println!(
        "contrail-send {} on {}",
        env!("CARGO_PKG_VERSION"),
        std::env::consts::OS
    );
    println!("{}", displays.describe(&choice.key).await);
    println!();
    let began = Instant::now();
    let on = match displays.connect(&choice).await {
        Ok(on) => on,
        Err(error) => bail!(words::refused(&error, "The display")),
    };
    let mut check = Check {
        displays,
        on,
        last: None,
        began,
        failures: 0,
    };
    let how = check.wait(|_| true).await;
    if !check.report("it answers", how) {
        bail!("Nothing else was tried.");
    }
    let is_quiet = |playback: &Playback| playback.state == PlaybackState::Idle;
    if !check.last.as_ref().is_some_and(is_quiet) && !wish.replace {
        bail!("Something is on. Stop it first, or add --replace.");
    }
    film(&mut check, wish.replace).await?;
    if choice.can_mirror {
        mirror(&mut check, &mut lines, wish.replace).await?;
    } else {
        println!(
            "        a live screen                     not tried: this program can only do that on Google Cast devices"
        );
    }

    let failures = check.failures;
    let on = check.on.clone();
    displays.leave(&on).await;
    println!();
    match failures {
        0 => println!("Everything worked."),
        1 => println!("One thing did not work."),
        _ => println!("{failures} things did not work."),
    }
    if failures > 0 {
        bail!("Please pass this on as it is. Nothing in it is about you or your network.");
    }
    Ok(())
}

async fn film(check: &mut Check<'_>, replace: bool) -> Result<()> {
    let path = std::env::temp_dir().join(format!("contrail-check-{}.mp4", std::process::id()));
    std::fs::write(&path, include_bytes!("../assets/film.mp4"))?;
    let offer = FileServer::start().await?.offer(&path)?;
    let Some(display) = check.displays.direct_address(&check.on).await else {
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
    if check.state("a film starts", PlaybackState::Playing).await {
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
        if !check.report(what, how) {
            return;
        }
    }
}

async fn mirror(check: &mut Check<'_>, lines: &mut Lines, replace: bool) -> Result<()> {
    for codec in [Codec::H264, Codec::Vp8] {
        let what = MirrorOffer {
            video: vec![codec],
            width: 1280,
            height: 720,
            ..MirrorOffer::default()
        };
        let (frames, mut events) = match check.displays.mirror(&check.on, what) {
            Ok(mirror) => mirror,
            Err(error) => bail!(error),
        };
        let cast = Cast::Mirror { title: None };
        check.ask(Command::Cast { cast, replace }).await;
        let name = match codec {
            Codec::H264 => "a live screen in H.264",
            _ => "a live screen in VP8",
        };
        if !check.state(name, PlaybackState::Playing).await {
            check.ask(Command::Stop).await;
            let _ = check
                .wait(|playback| playback.state == PlaybackState::Idle)
                .await;
            continue;
        }
        let limits = match timeout(PATIENCE, events.recv()).await {
            Ok(Some(MirrorEvent::Ready(limits))) => limits,
            other => bail!("The device took the screen, and then {other:?}."),
        };
        let sound = if limits.sound {
            "with sound"
        } else {
            "no sound"
        };
        println!(
            "        it takes                          {}x{} at {}, {} kbit/s, {sound}",
            limits.width,
            limits.height,
            limits.fps,
            limits.bitrate / 1000
        );

        let (picture, sound) = (clip::picture(codec), clip::sound());
        let start = Instant::now();
        let (mut keys, mut least) = (0, limits.bitrate);
        let (mut pictures, mut sounds) = (0, 0);
        let mut soon = interval(Duration::from_millis(5));
        while start.elapsed() < MIRROR_FOR {
            tokio::select! {
                _ = soon.tick() => {
                    let now = start.elapsed();
                    let mut ended = false;
                    while let Some(frame) = next(&picture, &mut pictures, now) {
                        ended |= !frames.picture(frame);
                    }
                    while let Some(frame) = next(&sound, &mut sounds, now) {
                        ended |= !frames.sound(frame);
                    }
                    if ended {
                        break;
                    }
                }
                event = events.recv() => match event {
                    Some(MirrorEvent::KeyFrame) => keys += 1,
                    Some(MirrorEvent::Bitrate(rate)) => least = least.min(rate),
                    Some(MirrorEvent::Ready(_)) => {}
                    None => break,
                },
            }
        }
        let lasted = start.elapsed() >= MIRROR_FOR;
        let words = format!(
            "{keys} new starts asked for, never less than {} kbit/s",
            least / 1000
        );
        check.began = start;
        check.report("it lasts", if lasted { Ok(words) } else { Err(words) });
        if std::io::stdin().is_terminal() {
            check.began = Instant::now();
            let question = "        Did a number count up, with a beep each second? [y/n]";
            let answer = ask(lines, question).await?;
            let saw = answer.to_lowercase().starts_with('y');
            check.report(
                "somebody saw it",
                if saw { Ok(String::new()) } else { Err(answer) },
            );
        }
        // The mirror ends with its last frame.
        check.began = Instant::now();
        drop(frames);
        check
            .state("the home screen comes back", PlaybackState::Idle)
            .await;
        let _ = std::io::stdout().flush();
    }
    Ok(())
}

/// The next frame of a clip that is played over and over.
fn next(clip: &[Frame], number: &mut usize, now: Duration) -> Option<Frame> {
    let step = clip.get(1)?.time;
    let time = step * u32::try_from(*number).ok()?;
    if time > now {
        return None;
    }
    let frame = clip[*number % clip.len()].clone();
    *number += 1;
    Some(Frame { time, ..frame })
}
