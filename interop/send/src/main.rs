//! Plays links and files on the displays around, whichever system they speak.

use std::{path::PathBuf, process::ExitCode, time::Duration};

use anyhow::{Result, bail};
use lexopt::prelude::*;

mod check;
#[cfg(any(feature = "airplay", feature = "google-cast"))]
mod clip;
mod displays;
#[cfg(any(feature = "airplay", feature = "google-cast"))]
mod live;
mod play;
mod store;
mod words;

use displays::Displays;

const HELP: &str = "\
Plays links and files on the displays around.

  contrail-send [list]                 the displays that are here
  contrail-send play <link or file>    play something, and control it
  contrail-send control                control what is already on
  contrail-send check                  try everything on one display, and say how it went
  contrail-send forget                 let an AirPlay device in as a new one, after it was
                                       reset or replaced

  --on <display>       its name, or a part of it. Also the link behind its QR code,
                       or the address of a Google Cast or AirPlay device
  --code <code>        the code on the display, or the password of an AirPlay device.
                       Without this you are asked for it
  --title <title>      what the display calls it. A file has its name
  --start <time>       where to start, such as 1:30
  --replace            do not ask before replacing what someone else is showing
  --leave              leave as soon as it plays. A link plays on without this computer,
                       but not with AirPlay
  --state <folder>     where this computer keeps its keys and the displays it knows
  --version, --help

While something is on, type one of these and press Enter:

  pause, play, stop, seek 1:30, volume 40, mute, unmute, leave
";

/// What the person has asked for.
#[derive(Default)]
pub struct Wish {
    pub what: Option<String>,
    pub on: Option<String>,
    pub code: Option<String>,
    pub title: Option<String>,
    pub start: u64,
    pub replace: bool,
    pub leave: bool,
}

enum Task {
    List,
    Play,
    Control,
    Check,
    Forget,
}

fn read() -> Result<Option<(Task, Wish, Option<PathBuf>)>> {
    let (mut task, mut wish, mut state) = (None, Wish::default(), None);
    let mut arguments = lexopt::Parser::from_env();
    while let Some(argument) = arguments.next()? {
        match argument {
            Long("on") => wish.on = Some(arguments.value()?.string()?),
            Long("code") => wish.code = Some(arguments.value()?.string()?),
            Long("title") => wish.title = Some(arguments.value()?.string()?),
            Long("start") => {
                let text = arguments.value()?.string()?;
                let Some(time) = words::time(&text) else {
                    bail!("{text} is not a time. It has to look like 90 or 1:30.");
                };
                wish.start = time;
            }
            Long("replace") => wish.replace = true,
            Long("leave") => wish.leave = true,
            Long("state") => state = Some(arguments.value()?.into()),
            Long("help") | Short('h') => {
                print!("{HELP}");
                return Ok(None);
            }
            Long("version") => {
                println!("contrail-send {}", env!("CARGO_PKG_VERSION"));
                return Ok(None);
            }
            Value(word) if task.is_none() => {
                task = Some(match word.to_str() {
                    Some("list") => Task::List,
                    Some("play") => Task::Play,
                    Some("control") => Task::Control,
                    Some("check") => Task::Check,
                    Some("forget") => Task::Forget,
                    _ => bail!("Try contrail-send --help."),
                });
            }
            Value(word) if matches!(task, Some(Task::Play)) && wish.what.is_none() => {
                wish.what = Some(word.string()?);
            }
            argument => return Err(argument.unexpected().into()),
        }
    }
    let task = task.unwrap_or(Task::List);
    if matches!(task, Task::Play) && wish.what.is_none() {
        bail!("Say what to play: contrail-send play <link or file>.");
    }
    Ok(Some((task, wish, state)))
}

async fn run() -> Result<()> {
    let Some((task, wish, state)) = read()? else {
        return Ok(());
    };
    let mut displays = Displays::new(state).await?;
    match task {
        Task::List => list(&mut displays).await,
        Task::Play | Task::Control => play::play(&mut displays, wish).await,
        Task::Check => check::check(&mut displays, wish).await,
        Task::Forget => forget(&mut displays, &wish).await,
    }
}

async fn forget(displays: &mut Displays, wish: &Wish) -> Result<()> {
    let choice = play::choose(displays, &mut play::lines(), wish).await?;
    if displays.forget(&choice) {
        println!("{} is a new device from here on.", choice.name);
    } else {
        println!("There is nothing to forget about {}.", choice.name);
    }
    Ok(())
}

async fn list(displays: &mut Displays) -> Result<()> {
    let devices = displays.look(Duration::from_secs(3)).await;
    if devices.is_empty() {
        println!("There is no display on this network, or it hides them.");
        println!("Use the link behind a display's QR code in place of its name.");
        return Ok(());
    }
    let width = |cells: &dyn Fn(&_) -> String| {
        let widths = devices.iter().map(|device| cells(device).chars().count());
        widths.max().unwrap_or_default()
    };
    let name = width(&|device: &contrail_core::backend::Device| device.name.clone());
    let kind = width(&|device| words::kind_of(device).to_owned());
    for device in &devices {
        let mut about = words::abilities(device);
        if !displays.is_here(&device.key) {
            words::NOT_SEEN.clone_into(&mut about);
        } else if device.needs_code {
            about += "  needs its code";
        }
        let system = words::kind_of(device);
        println!("{:name$}  {system:kind$}  {about}", device.name);
    }
    Ok(())
}

#[tokio::main]
async fn main() -> ExitCode {
    match run().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error:#}");
            ExitCode::FAILURE
        }
    }
}
