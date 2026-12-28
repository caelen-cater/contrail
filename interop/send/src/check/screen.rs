//! The part about live screens, for systems that this program can make one for.

use std::{
    io::{self, Write},
    time::{Duration, Instant},
};

use anyhow::{Result, bail};
use contrail_core::{
    backend::{Cast, Command},
    message::PlaybackState,
};
use tokio::time::{interval, timeout};

use super::{Check, IN_A_TERMINAL, PATIENCE};
use crate::{
    live::{self, Live, News},
    play::ask,
};

const MIRROR_FOR: Duration = Duration::from_secs(12);

pub async fn show(check: &mut Check<'_>, system: &str, replace: bool) -> Result<()> {
    for way in live::ways(system) {
        let mut live = match Live::new(check.displays, &check.on, *way) {
            Ok(live) => live,
            Err(error) => bail!(error),
        };
        let cast = Cast::Mirror { title: None };
        check.ask(Command::Cast { cast, replace }).await;
        if !check.state(way.name(), PlaybackState::Playing).await {
            check.ask(Command::Stop).await;
            let _ = check
                .wait(|playback| playback.state == PlaybackState::Idle)
                .await;
            continue;
        }
        match timeout(PATIENCE, live.next()).await {
            Ok(Some(News::Ready(limits))) => {
                println!("        it takes                          {limits}");
            }
            _ => bail!("The device took the screen, and then nothing more came from it."),
        }

        let start = Instant::now();
        let (mut keys, mut least) = (0, None);
        let mut soon = interval(Duration::from_millis(5));
        while start.elapsed() < MIRROR_FOR {
            tokio::select! {
                _ = soon.tick() => if !live.send(start.elapsed()) {
                    break;
                },
                news = live.next() => match news {
                    Some(News::NewStart) => keys += 1,
                    Some(News::Bitrate(rate)) => {
                        least = Some(least.map_or(rate, |least: u32| least.min(rate)));
                    }
                    Some(News::Ready(_)) => {}
                    None => break,
                },
            }
        }
        let lasted = start.elapsed() >= MIRROR_FOR;
        let mut words = format!("{keys} new starts asked for");
        if let Some(least) = least {
            words += &format!(", never less than {} kbit/s", least / 1000);
        }
        check.began = start;
        check.report("it lasts", if lasted { Ok(words) } else { Err(words) });
        if check.has_person {
            check.began = Instant::now();
            let question = "        Did a number count up, with a beep each second? [y/n]";
            let answer = ask(&mut check.lines, question, IN_A_TERMINAL).await?;
            let saw = answer.to_lowercase().starts_with('y');
            check.report(
                "somebody saw it",
                if saw { Ok(String::new()) } else { Err(answer) },
            );
        }
        // The live screen ends with its last frame.
        check.began = Instant::now();
        drop(live);
        check
            .state("the home screen comes back", PlaybackState::Idle)
            .await;
        let _ = io::stdout().flush();
    }
    Ok(())
}
