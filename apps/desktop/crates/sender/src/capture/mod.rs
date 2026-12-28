//! Asking what to share, and finding out what there is to share.

#[cfg(target_os = "linux")]
pub mod portal;
#[cfg(windows)]
pub mod windows;
#[cfg(target_os = "linux")]
pub mod x11;

use serde::Serialize;

use crate::failure::{Failure, Reason};
use crate::media::{Shot, Source, Surface};

/// How a person chooses here.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Chooser {
    /// The system asks, in a window of its own.
    System,
    /// We have to ask, with what `choices` gives.
    Ours,
    /// This desktop lets nobody take a picture of the screen.
    None,
}

/// Something to share, for a system that does not ask by itself.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Choice {
    pub id: u32,
    pub name: String,
    pub surface: Surface,
    pub width: u32,
    pub height: u32,
}

/// Whoever runs without a screen, as tests do, can share a drawn picture instead.
pub const PATTERN: &str = "CONTRAIL_SHARE_PATTERN";

fn draws_a_pattern() -> bool {
    std::env::var_os(PATTERN).is_some_and(|value| !value.is_empty())
}

#[cfg(target_os = "linux")]
pub async fn chooser() -> Chooser {
    if draws_a_pattern() {
        return Chooser::System;
    }
    if portal::is_there().await {
        return Chooser::System;
    }
    // Under Wayland there is an X server too, and it shows nothing but black.
    if std::env::var_os("WAYLAND_DISPLAY").is_none() && x11::is_there() {
        return Chooser::Ours;
    }
    Chooser::None
}

#[cfg(windows)]
pub async fn chooser() -> Chooser {
    if draws_a_pattern() {
        Chooser::System
    } else if windows::is_there() {
        Chooser::Ours
    } else {
        Chooser::None
    }
}

/// Lets the system ask. `token` lets it skip the question when it was answered before,
/// and is good once. The next one comes back with the answer.
pub async fn ask_system(
    surface: Surface,
    #[cfg_attr(windows, expect(unused_variables))] token: Option<&str>,
) -> Result<(Shot, Option<String>), Failure> {
    if draws_a_pattern() {
        return Ok((
            Shot {
                surface,
                ..Shot::pattern()
            },
            None,
        ));
    }
    #[cfg(windows)]
    return Err(Reason::NoScreenCapture.into());
    #[cfg(target_os = "linux")]
    {
        let (stream, token) = portal::ask(surface, token).await?;
        let shot = Shot {
            source: Source::Portal(std::sync::Arc::new(stream)),
            surface,
            title: None,
            crop: None,
        };
        Ok((shot, token))
    }
}

/// Screens first, then windows from the top down.
pub fn choices() -> Result<Vec<Choice>, Failure> {
    #[cfg(windows)]
    return Ok(windows::choices());
    #[cfg(target_os = "linux")]
    x11::choices().map_err(screen_failed)
}

pub fn choose(choice: &Choice) -> Result<Shot, Failure> {
    #[cfg(windows)]
    let source = Source::Windows(windows::target(choice).map_err(screen_failed)?);
    #[cfg(target_os = "linux")]
    let source = Source::X11(x11::target(choice).map_err(screen_failed)?);
    Ok(Shot {
        source,
        surface: choice.surface,
        title: (choice.surface == Surface::Window).then(|| choice.name.clone()),
        crop: None,
    })
}

fn screen_failed(error: anyhow::Error) -> Failure {
    Failure::new(Reason::ScreenFailed).because(error)
}
