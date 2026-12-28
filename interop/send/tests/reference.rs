//! A live screen on the receiver that Open Screen has for trying senders with.
//!
//!     interop/reference/build.sh ~/cast
//!     CAST_RECEIVER=~/cast/cast_receiver cargo test -p contrail-send --test reference
//!
//! Needs Xvfb and ffmpeg. With `CAST_PICTURES=<folder>` it leaves what the receiver showed.
#![cfg(all(target_os = "linux", feature = "google-cast"))]
#![allow(clippy::unwrap_used)]

use std::{
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

use tokio::{
    process::{Child, Command},
    time::{sleep, timeout},
};

const WIDTH: usize = 1280;
const HEIGHT: usize = 720;

/// Starts a program that ends with the test.
fn start(command: &mut Command) -> Child {
    command
        .stdin(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .unwrap()
}

/// What is on the screen now, three bytes for each point.
async fn look(display: &str, keep: Option<PathBuf>) -> Vec<u8> {
    let mut ffmpeg = Command::new("ffmpeg");
    ffmpeg
        .args(["-v", "error", "-y", "-f", "x11grab", "-draw_mouse", "0"])
        .args(["-video_size", &format!("{WIDTH}x{HEIGHT}"), "-i", display])
        .args(["-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
    if let Some(path) = keep {
        ffmpeg.args(["-frames:v", "1"]).arg(path);
    }
    let picture = ffmpeg.output().await.unwrap().stdout;
    assert_eq!(picture.len(), WIDTH * HEIGHT * 3);
    picture
}

fn point(picture: &[u8], x: usize, y: usize) -> [u8; 3] {
    let at = (y * WIDTH + x) * 3;
    [picture[at], picture[at + 1], picture[at + 2]]
}

fn is_like(point: [u8; 3], other: [u8; 3]) -> bool {
    point.iter().zip(other).all(|(a, b)| a.abs_diff(b) < 40)
}

/// Where the trail of `assets/make.sh` begins, if it is there.
fn trail(picture: &[u8]) -> Option<usize> {
    (0..WIDTH).find(|x| is_like(point(picture, *x, 565), [0x14, 0xb8, 0xa6]))
}

/// Whether there is a white number in the middle.
fn has_number(picture: &[u8]) -> bool {
    let middle = (500..780).flat_map(|x| (160..420).map(move |y| (x, y)));
    let white = middle.filter(|(x, y)| is_like(point(picture, *x, *y), [255, 255, 255]));
    (500..30_000).contains(&white.count())
}

async fn credentials(receiver: &Path, folder: &Path) {
    let mut make = Command::new(receiver);
    let made = make.arg("-g").current_dir(folder).output().await.unwrap();
    assert!(made.status.success());
}

#[tokio::test(flavor = "multi_thread")]
async fn the_reference_receiver_shows_a_live_screen() {
    let Some(receiver) = std::env::var_os("CAST_RECEIVER").map(PathBuf::from) else {
        eprintln!("NOT RUN: CAST_RECEIVER does not name Open Screen's cast_receiver");
        return;
    };
    let receiver = receiver.canonicalize().unwrap();
    let keep = std::env::var_os("CAST_PICTURES").map(PathBuf::from);
    if let Some(folder) = &keep {
        std::fs::create_dir_all(folder).unwrap();
    }
    let folder = tempfile::tempdir().unwrap();
    credentials(&receiver, folder.path()).await;

    let display = format!(":{}", 100 + std::process::id() % 30_000);
    let screen = format!("{WIDTH}x{HEIGHT}x24");
    let mut xvfb = Command::new("Xvfb");
    let _xvfb = start(xvfb.args([&display, "-nolisten", "tcp", "-screen", "0", &screen]));
    sleep(Duration::from_secs(2)).await;

    // Any free one. The listener has to be gone before the device wants the port.
    let port = {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.local_addr().unwrap().port().to_string()
    };
    let mut device = Command::new(&receiver);
    device
        .args(["-d", "generated_root_cast_receiver.crt"])
        .args(["-p", "generated_root_cast_receiver.key"])
        .args(["-x", "-r", &port, "lo"])
        .current_dir(folder.path())
        .env("DISPLAY", &display)
        .env("SDL_AUDIODRIVER", "dummy");
    let _device = start(&mut device);
    sleep(Duration::from_secs(2)).await;

    let check = Command::new(env!("CARGO_BIN_EXE_contrail-send"))
        .arg("--state")
        .arg(folder.path().join("sender"))
        .args(["check", "--on", &format!("127.0.0.1:{port}")])
        .stdin(Stdio::null())
        .output();
    let watch = async {
        // Each codec is on for twelve seconds.
        for (codec, wait) in [("h264", 5), ("vp8", 11)] {
            sleep(Duration::from_secs(wait)).await;
            let mut starts = Vec::new();
            for number in 0..4 {
                let name = format!("{codec}-{number}.png");
                let picture = look(&display, keep.as_ref().map(|folder| folder.join(name))).await;
                assert!(
                    is_like(point(&picture, 5, 5), [0x0c, 0x18, 0x26]),
                    "{codec}"
                );
                assert!(has_number(&picture), "{codec}: there is no number");
                starts.extend(trail(&picture));
                sleep(Duration::from_millis(230)).await;
            }
            starts.dedup();
            assert!(starts.len() > 1, "{codec}: nothing moves, {starts:?}");
        }
    };
    let run = async { tokio::join!(check, watch) };
    let (check, ()) = timeout(Duration::from_secs(90), run).await.unwrap();
    let said = String::from_utf8(check.unwrap().stdout).unwrap();
    println!("{said}");
    let lines = |words: &str| {
        let lines = said.lines().filter(|line| line.starts_with("ok"));
        lines.filter(|line| line.contains(words)).count()
    };
    assert_eq!(lines("a live screen in"), 2, "{said}");
    assert_eq!(lines("it lasts"), 2, "{said}");
    assert_eq!(lines("the home screen comes back"), 2, "{said}");
}
