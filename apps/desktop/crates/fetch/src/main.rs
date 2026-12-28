//! Gets the libraries that the installer for Windows does not bring along.
//!
//! Most of GStreamer is under the LGPL, so we hand out none of it. Its project publishes the
//! libraries for Windows as packages for Python, which are zip archives, and this takes the
//! files that we need straight out of them. `packaging/windows/stage.ts` writes the list:
//! where each file is in its archive, and what its hash has to be.
//!
//!     contrail-fetch <list> <folder> [--have <folder>] [--bar <window> <from> <to>]
//!
//! Files that are in `--have` already are taken from there. `--bar` is the progress bar of
//! the installer. The network is left to curl, which every Windows has had since 2018 and
//! which goes by the certificates of the system.

#![cfg_attr(windows, windows_subsystem = "windows")]

mod list;

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode, Stdio};
use std::time::Duration;

use anyhow::Context;
use data_encoding::HEXLOWER;
use flate2::read::DeflateDecoder;
use sha2::{Digest, Sha256};

use crate::list::{Entry, Span};

const TRIES: u32 = 4;

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("contrail-fetch: {error:#}");
            ExitCode::FAILURE
        }
    }
}

struct Arguments {
    list: PathBuf,
    folder: PathBuf,
    have: Option<PathBuf>,
    bar: Option<Bar>,
}

fn arguments() -> anyhow::Result<Arguments> {
    let mut words = std::env::args_os().skip(1);
    let list = words.next().context("say which list")?.into();
    let folder = words.next().context("say into which folder")?.into();
    let (mut have, mut bar) = (None, None);
    while let Some(word) = words.next() {
        let mut number = || -> anyhow::Result<isize> {
            let word = words.next().context("a number is missing")?;
            Ok(word.to_string_lossy().parse()?)
        };
        match word.to_str() {
            Some("--bar") => {
                bar = Some(Bar {
                    window: number()?,
                    from: number()?,
                    to: number()?,
                });
            }
            Some("--have") => have = words.next().map(PathBuf::from),
            _ => anyhow::bail!("what is {}?", word.display()),
        }
    }
    Ok(Arguments {
        list,
        folder,
        have,
        bar,
    })
}

fn run() -> anyhow::Result<()> {
    let arguments = arguments()?;
    let entries = list::read(&std::fs::read_to_string(&arguments.list)?)?;
    let missing: Vec<Entry> = entries
        .into_iter()
        .filter(|entry| !take_over(entry, &arguments))
        .collect();
    let mut progress = Progress {
        bar: arguments.bar,
        done: 0,
        all: missing.iter().map(|entry| entry.packed).sum(),
    };
    for span in list::spans(missing) {
        let bytes = fetch(&span)?;
        for entry in &span.entries {
            let from = (entry.offset - span.from) as usize;
            let packed = &bytes[from..from + entry.packed as usize];
            write(&arguments.folder, entry, packed).with_context(|| entry.path.clone())?;
        }
        progress.add(&span);
    }
    progress.end();
    Ok(())
}

/// A file that an older version has left, if it is the same.
fn take_over(entry: &Entry, arguments: &Arguments) -> bool {
    let Some(have) = &arguments.have else {
        return false;
    };
    let Ok(bytes) = std::fs::read(have.join(&entry.path)) else {
        return false;
    };
    HEXLOWER.encode(&Sha256::digest(&bytes)) == entry.hash
        && put(&arguments.folder.join(&entry.path), &bytes).is_ok()
}

fn fetch(span: &Span) -> anyhow::Result<Vec<u8>> {
    let mut tries = 0;
    loop {
        tries += 1;
        match part(span) {
            Ok(bytes) => return Ok(bytes),
            Err(error) if tries == TRIES => return Err(error.context(span.url.clone())),
            Err(error) => {
                eprintln!("{error:#}, trying again");
                std::thread::sleep(Duration::from_secs(1 << tries));
            }
        }
    }
}

fn part(span: &Span) -> anyhow::Result<Vec<u8>> {
    let range = format!("{}-{}", span.from, span.to - 1);
    let answer = curl()
        .args(["--fail", "--silent", "--show-error", "--location"])
        .args(["--connect-timeout", "20", "--max-time", "300"])
        .args(["--range", &range, &span.url])
        .stdin(Stdio::null())
        .output()
        .context("there is no curl")?;
    let said = String::from_utf8_lossy(&answer.stderr);
    anyhow::ensure!(answer.status.success(), "{}", said.trim());
    // A server that knows nothing of ranges sends all of it.
    anyhow::ensure!(
        answer.stdout.len() as u64 == span.to - span.from,
        "it sent {} bytes",
        answer.stdout.len()
    );
    Ok(answer.stdout)
}

/// The one of the system, and not one that lies next to us.
#[cfg(windows)]
fn curl() -> Command {
    use std::os::windows::process::CommandExt;
    let system = std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into());
    let mut command = Command::new(Path::new(&system).join(r"System32\curl.exe"));
    command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
    command
}

#[cfg(not(windows))]
fn curl() -> Command {
    Command::new("curl")
}

fn write(folder: &Path, entry: &Entry, packed: &[u8]) -> anyhow::Result<()> {
    let mut bytes = Vec::with_capacity(entry.size as usize);
    // One byte more than there should be, to see whether there is more.
    let unpacked = DeflateDecoder::new(packed);
    unpacked.take(entry.size + 1).read_to_end(&mut bytes)?;
    let hash = HEXLOWER.encode(&Sha256::digest(&bytes));
    anyhow::ensure!(hash == entry.hash, "this is not the file that we know");
    put(&folder.join(&entry.path), &bytes)
}

fn put(path: &Path, bytes: &[u8]) -> anyhow::Result<()> {
    std::fs::create_dir_all(path.parent().context("no folder")?)?;
    Ok(std::fs::write(path, bytes)?)
}

struct Bar {
    window: isize,
    from: isize,
    to: isize,
}

struct Progress {
    bar: Option<Bar>,
    done: u64,
    all: u64,
}

impl Progress {
    fn add(&mut self, span: &Span) {
        self.done += span.entries.iter().map(|entry| entry.packed).sum::<u64>();
        self.show();
    }

    fn end(&mut self) {
        self.done = self.all;
        self.show();
        println!("{} KB", self.all / 1000);
    }

    fn show(&self) {
        let Some(bar) = &self.bar else { return };
        let part = self.done as f64 / self.all.max(1) as f64;
        bar.show(bar.from + ((bar.to - bar.from) as f64 * part) as isize);
    }
}

impl Bar {
    #[cfg(windows)]
    fn show(&self, place: isize) {
        use windows_sys::Win32::UI::WindowsAndMessaging::{PostMessageW, WM_USER};
        const SET_PLACE: u32 = WM_USER + 2;
        // SAFETY: the message carries a number and no address. A window that is gone does
        // not matter.
        unsafe { PostMessageW(self.window as _, SET_PLACE, place as usize, 0) };
    }

    #[cfg(not(windows))]
    fn show(&self, place: isize) {
        println!("bar {} at {place}", self.window);
    }
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use super::*;

    fn packed(bytes: &[u8]) -> Vec<u8> {
        let mut out = flate2::write::DeflateEncoder::new(Vec::new(), Default::default());
        out.write_all(bytes).unwrap();
        out.finish().unwrap()
    }

    #[test]
    fn a_file_is_only_written_when_it_is_the_right_one() {
        let folder = tempfile::tempdir().unwrap();
        let bytes = b"a library ".repeat(100);
        let entry = Entry {
            url: String::new(),
            offset: 0,
            packed: 0,
            size: bytes.len() as u64,
            hash: HEXLOWER.encode(&Sha256::digest(&bytes)),
            path: "lib/some.dll".into(),
        };
        let place = folder.path().join("lib/some.dll");
        assert!(write(folder.path(), &entry, &packed(b"another one")).is_err());
        assert!(!place.exists());
        write(folder.path(), &entry, &packed(&bytes)).unwrap();
        assert_eq!(std::fs::read(&place).unwrap(), bytes);

        // The next version finds it there, and does not when somebody has changed it.
        let next = tempfile::tempdir().unwrap();
        let arguments = Arguments {
            list: PathBuf::new(),
            folder: next.path().into(),
            have: Some(folder.path().into()),
            bar: None,
        };
        assert!(take_over(&entry, &arguments));
        assert_eq!(
            std::fs::read(next.path().join("lib/some.dll")).unwrap(),
            bytes
        );
        std::fs::write(&place, "changed").unwrap();
        assert!(!take_over(&entry, &arguments));
    }
}
