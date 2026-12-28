//! The sender without a window, for tests and for a computer without a desktop.
//!
//!     cargo run -p contrail-sender --example send -- <folder for keys> <relay>
//!
//! It takes one command a line, and says on a line what has changed, as JSON:
//!
//!     open <link>          code <code>          display <id>      home
//!     share screen         play <address>       file <path>       pick <id>
//!     number <digits>      pause                resume            seek <milliseconds>
//!     volume <level>       stop                 replace           cancel
//!     retry                again                else              forget <id>
//!     quit
//!     share region, and then region <x> <y> <width> <height>
//!
//! With `CONTRAIL_SHARE_PATTERN` set, a picture that GStreamer draws stands for the screen,
//! and with `CONTRAIL_STAND_IN` something of ours for a hardware encoder (`stand_in.rs`).

mod stand_in;

use std::io::Write;

use anyhow::Context;
use contrail_core::address::RelayAddress;
use contrail_core::ids::DeviceId;
use contrail_core::message::DeviceKind;
use contrail_sender::media::{Area, Surface};
use contrail_sender::{Ask, Options, Sender, Settings};
use tokio::io::{AsyncBufReadExt, BufReader};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .with_writer(std::io::stderr)
        .init();
    let mut words = std::env::args().skip(1);
    let folder = words.next().context("say where the keys go")?;
    let relay = words.next().unwrap_or_else(|| "contrail.sh".into());
    contrail_sender::prepare()?;
    stand_in::register()?;
    let settings = Settings {
        relay: RelayAddress::parse(&relay)?,
        name: "A test".into(),
        sound: true,
    };
    let sender = Sender::start(Options {
        folder: folder.into(),
        settings: settings.clone(),
        kind: DeviceKind::Desktop,
        app: concat!("contrail-send/", env!("CARGO_PKG_VERSION")).into(),
    })?;

    let mut view = sender.view();
    tokio::spawn(async move {
        loop {
            let line = serde_json::to_string(&**view.borrow_and_update()).unwrap_or_default();
            println!("{line}");
            let _ = std::io::stdout().flush();
            if view.changed().await.is_err() {
                return;
            }
        }
    });

    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    while let Some(line) = lines.next_line().await? {
        let (word, rest) = line.split_once(' ').unwrap_or((&line, ""));
        let rest = rest.trim();
        let ask = match word {
            "open" => Ask::Open(rest.into()),
            "code" => Ask::Code(rest.into(), None),
            "display" => Ask::Display(DeviceId::parse(rest)?),
            "home" => Ask::Home,
            "share" => Ask::Share(match rest {
                "window" => Surface::Window,
                "region" => Surface::Region,
                _ => Surface::Screen,
            }),
            "region" => {
                let sides: Vec<u32> = rest.split(' ').map(str::parse).collect::<Result<_, _>>()?;
                let [x, y, width, height] = sides[..] else {
                    anyhow::bail!("region <x> <y> <width> <height>");
                };
                Ask::Region(Some(Area {
                    x,
                    y,
                    width,
                    height,
                }))
            }
            "pick" => Ask::Pick(rest.parse()?),
            "play" => Ask::Play(rest.into()),
            "file" => Ask::File(rest.into()),
            "number" => Ask::Number(rest.into()),
            "pause" => Ask::Paused(true),
            "resume" => Ask::Paused(false),
            "seek" => Ask::Seek(rest.parse()?),
            "volume" => Ask::Volume {
                level: Some(rest.parse()?),
                muted: None,
            },
            "stop" => Ask::Stop,
            "replace" => Ask::Replace,
            "cancel" => Ask::Cancel,
            "retry" => Ask::Retry,
            "again" => Ask::Again,
            "else" => Ask::Else,
            "name" => Ask::Settings(Settings {
                name: rest.into(),
                ..settings.clone()
            }),
            "forget" => Ask::Forget(DeviceId::parse(rest)?),
            "quit" => break,
            "" => continue,
            other => {
                eprintln!("not a command: {other}");
                continue;
            }
        };
        sender.ask(ask);
    }
    let (done, gone) = tokio::sync::oneshot::channel();
    sender.ask(Ask::Quit(done));
    let _ = gone.await;
    Ok(())
}
