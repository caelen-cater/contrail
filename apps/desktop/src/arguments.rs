//! What the program is started with, by a person or by the desktop. A second start passes
//! it on to the program that is running already.

use std::path::{Path, PathBuf};

use contrail_sender::Ask;
use contrail_sender::media::Surface;

pub const HELP: &str = "\
Contrail: puts a screen, a video or a file on a display, and is one.

contrail                     open the window
contrail <file>              show a file
contrail <link>              open the link of a display, or play one that leads to a video,
                             a picture or music
contrail --share <what>      share the screen, a window or a region
contrail --stop              stop what this computer is showing
contrail --display           use this computer as a display
contrail --quit              end the program

Options
  --hidden                   start without the window
  --settings <folder>        settings (~/.config/contrail, or %APPDATA%\\Contrail)
  --state <folder>           keys and known displays (~/.local/state/contrail, or
                             %LOCALAPPDATA%\\Contrail)
  --version, --help
";

#[derive(Debug, Default)]
pub struct Arguments {
    pub hidden: bool,
    pub quit: bool,
    /// Be a display.
    pub display: bool,
    pub settings: Option<PathBuf>,
    pub state: Option<PathBuf>,
    pub asks: Vec<Ask>,
}

impl Arguments {
    /// Nothing but an end to what may be running.
    pub fn is_only_an_end(&self) -> bool {
        !self.display && self.only_stops() && (self.quit || !self.asks.is_empty())
    }

    pub fn only_stops(&self) -> bool {
        self.asks.iter().all(|ask| matches!(ask, Ask::Stop))
    }
}

pub enum Start {
    Run(Arguments),
    Say(String),
    /// Take our place in Explorer's menus, or give it up. For the installer.
    #[cfg(windows)]
    Register(bool),
}

/// `folder` is where names of files are relative to.
pub fn parse(
    words: impl IntoIterator<Item = std::ffi::OsString>,
    folder: &Path,
) -> anyhow::Result<Start> {
    use lexopt::prelude::*;
    let mut parser = lexopt::Parser::from_args(words);
    let mut arguments = Arguments::default();
    while let Some(argument) = parser.next()? {
        match argument {
            Long("help") | Short('h') => return Ok(Start::Say(HELP.into())),
            Long("version") | Short('V') => {
                return Ok(Start::Say(format!(
                    "contrail {}\n",
                    env!("CARGO_PKG_VERSION")
                )));
            }
            #[cfg(windows)]
            Long("register") => return Ok(Start::Register(true)),
            #[cfg(windows)]
            Long("unregister") => return Ok(Start::Register(false)),
            Long("hidden") => arguments.hidden = true,
            Long("quit") => arguments.quit = true,
            Long("display") => arguments.display = true,
            Long("settings") => {
                arguments.settings = Some(folder.join(PathBuf::from(parser.value()?)))
            }
            Long("state") => arguments.state = Some(folder.join(PathBuf::from(parser.value()?))),
            Long("stop") => arguments.asks.push(Ask::Stop),
            Long("share") => {
                let surface = match parser.value()?.string()?.as_str() {
                    "screen" => Surface::Screen,
                    "window" => Surface::Window,
                    "region" => Surface::Region,
                    other => anyhow::bail!("--share takes screen, window or region, not {other}"),
                };
                arguments.asks.push(Ask::Share(surface));
            }
            Value(what) => arguments
                .asks
                .extend(thing(&what.to_string_lossy(), folder)),
            _ => return Err(argument.unexpected().into()),
        }
    }
    Ok(Start::Run(arguments))
}

/// A link of a display, an address to play, or a file.
pub fn thing(what: &str, folder: &Path) -> Option<Ask> {
    let what = what.trim();
    if what.is_empty() {
        return None;
    }
    let scheme = what
        .split_once(':')
        .map(|(scheme, _)| scheme.to_ascii_lowercase());
    match scheme.as_deref() {
        Some("contrail") => return Some(Ask::Open(what.to_owned())),
        Some("http" | "https") => {
            let is_display = contrail_core::pairing::PairingLink::parse(what).is_ok();
            let what = what.to_owned();
            return Some(if is_display {
                Ask::Open(what)
            } else {
                Ask::Play(what)
            });
        }
        Some("file") => {
            let url = tauri::Url::parse(what).ok()?;
            return url.to_file_path().ok().map(Ask::File);
        }
        _ => {}
    }
    Some(Ask::File(folder.join(what)))
}

#[cfg(test)]
mod tests {
    use super::*;

    const LINK: &str =
        "https://contrail.sh/c/mfrggzdfmztwq2lknnwg?r=contrail.sh#k=3q2-7wAAAAAAAAAAAAAAAA";

    fn run(words: &[&str]) -> Arguments {
        let words = words.iter().map(std::ffi::OsString::from);
        match parse(words, Path::new("/home/sam")).unwrap() {
            Start::Run(arguments) => arguments,
            _ => panic!("it does not start"),
        }
    }

    #[test]
    fn a_thing_is_a_display_an_address_or_a_file() {
        let of = |what: &str| format!("{:?}", thing(what, Path::new("/home/sam")).unwrap());
        assert_eq!(of(LINK), format!("Open({LINK:?})"));
        let app = LINK.replace("https://contrail.sh/", "contrail://");
        assert_eq!(of(&app), format!("Open({app:?})"));
        assert_eq!(
            of("https://example.org/a.mp4"),
            "Play(\"https://example.org/a.mp4\")"
        );
        assert!(thing(" ", Path::new("/")).is_none());
    }

    #[test]
    fn a_file_may_be_named_in_several_ways() {
        #[cfg(windows)]
        let (home, film, address) = (r"C:\Users\sam", r"D:\a b.mp4", "file:///D:/a%20b.mp4");
        #[cfg(not(windows))]
        let (home, film, address) = ("/home/sam", "/tmp/a b.mp4", "file:///tmp/a%20b.mp4");
        let of = |what: &str| match thing(what, Path::new(home)) {
            Some(Ask::File(path)) => path,
            other => panic!("{other:?}"),
        };
        assert_eq!(of("a.mp4"), Path::new(home).join("a.mp4"));
        assert_eq!(of(film), Path::new(film));
        assert_eq!(of(address), Path::new(film));
    }

    #[test]
    fn several_words_are_done_in_turn() {
        let arguments = run(&["--hidden", LINK, "--share", "screen"]);
        assert!(arguments.hidden);
        assert!(matches!(
            arguments.asks[..],
            [Ask::Open(_), Ask::Share(Surface::Screen)]
        ));
        assert!(matches!(run(&["--stop"]).asks[..], [Ask::Stop]));
        assert!(run(&["--quit"]).quit);
        for (words, end) in [
            (&["--stop"][..], true),
            (&["--quit"], true),
            (&[], false),
            (&["--hidden"], false),
            (&["--stop", "a.mp4"], false),
            (&["--stop", "--display"], false),
        ] {
            assert_eq!(run(words).is_only_an_end(), end, "{words:?}");
        }
        assert!(run(&["--display"]).display);
        let wrong = parse(["--share", "camera"].map(Into::into), Path::new("/"));
        assert!(wrong.is_err());
    }
}
