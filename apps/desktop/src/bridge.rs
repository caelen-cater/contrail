//! What the pages of our window may ask, and what they are told. `ui/src/bridge.ts` has
//! the other half.

use std::path::PathBuf;

use contrail_core::ids::DeviceId;
use contrail_sender::Ask;
use contrail_sender::media::{Area, Surface};
use contrail_sender::view::View;
use data_encoding::BASE64;
use serde::Deserialize;
use tauri::{AppHandle, Manager, State, WebviewWindow};

use crate::app::App;
use crate::receiving::Receiving;
use crate::settings::{Change, Settings, Wrong};

#[derive(Debug, Deserialize)]
#[serde(tag = "do", rename_all = "lowercase")]
pub enum PageAsk {
    Open {
        link: String,
    },
    Code {
        code: String,
        only: Option<String>,
    },
    Display {
        id: String,
    },
    Home,
    Share {
        surface: Surface,
    },
    File,
    Drop {
        path: PathBuf,
    },
    Play {
        address: String,
    },
    Pick {
        id: u32,
    },
    Region {
        area: Option<Area>,
    },
    Cancel,
    Replace,
    Number {
        number: String,
    },
    Paused {
        paused: bool,
    },
    Seek {
        position: u64,
    },
    Volume {
        level: Option<u8>,
        muted: Option<bool>,
    },
    Stop,
    Retry,
    Again,
    Else,
    Forget {
        id: String,
    },
}

#[tauri::command]
pub fn ask(app: State<'_, App>, handle: AppHandle, ask: PageAsk) {
    let id = |id: String| DeviceId::parse(&id).ok();
    let ask = match ask {
        PageAsk::Open { link } => Ask::Open(link),
        PageAsk::Code { code, only } => Ask::Code(code, only.and_then(id)),
        PageAsk::Display { id: display } => match id(display) {
            Some(display) => Ask::Display(display),
            None => return,
        },
        PageAsk::Home => Ask::Home,
        PageAsk::Share { surface } => Ask::Share(surface),
        PageAsk::File => return crate::window::choose_file(&handle),
        PageAsk::Drop { path } => Ask::File(path),
        PageAsk::Play { address } => Ask::Play(address),
        PageAsk::Pick { id } => Ask::Pick(id),
        PageAsk::Region { area } => Ask::Region(area),
        PageAsk::Cancel => Ask::Cancel,
        PageAsk::Replace => Ask::Replace,
        PageAsk::Number { number } => Ask::Number(number),
        PageAsk::Paused { paused } => Ask::Paused(paused),
        PageAsk::Seek { position } => Ask::Seek(position),
        PageAsk::Volume { level, muted } => Ask::Volume { level, muted },
        PageAsk::Stop => Ask::Stop,
        PageAsk::Retry => Ask::Retry,
        PageAsk::Again => Ask::Again,
        PageAsk::Else => Ask::Else,
        PageAsk::Forget { id: display } => match id(display) {
            Some(display) => Ask::Forget(display),
            None => return,
        },
    };
    app.sender.ask(ask);
}

#[tauri::command]
pub fn view(app: State<'_, App>) -> View {
    (**app.sender.view().borrow()).clone()
}

#[tauri::command]
pub fn picture(app: State<'_, App>) -> Option<String> {
    let pictures = app.sender.pictures();
    let picture = pictures.borrow();
    (!picture.is_empty()).then(|| BASE64.encode(&picture))
}

#[tauri::command]
pub fn receiving(app: State<'_, App>) -> Receiving {
    (**app.receiver.view.borrow()).clone()
}

#[tauri::command]
pub fn receive(app: State<'_, App>, on: bool) {
    if on {
        app.receiver.start(&app.settings().relay);
    } else {
        app.receiver.stop();
    }
}

/// The settings page is the display's own, and so is the key to it.
#[tauri::command]
pub async fn open_display_settings(app: State<'_, App>, handle: AppHandle) -> Result<(), String> {
    let page = app.receiver.page.borrow().clone();
    let Some(page) = page else { return Ok(()) };
    crate::window::open_display_settings(&handle, &page).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn settings(app: State<'_, App>) -> Settings {
    app.settings()
}

/// What the page of the settings has to say differently from one desktop to the next.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Surroundings {
    /// There is a place for our icon.
    tray: bool,
    /// The desktop hands out the keys.
    keys_from_desktop: bool,
}

#[tauri::command]
pub fn surroundings() -> Surroundings {
    Surroundings {
        tray: crate::tray::is_there(),
        keys_from_desktop: crate::hotkey::is_from_the_desktop(),
    }
}

#[derive(serde::Serialize)]
pub struct Answer {
    settings: Settings,
    wrong: Wrong,
}

#[tauri::command]
pub async fn change_settings(
    app: State<'_, App>,
    window: WebviewWindow,
    change: Change,
) -> Result<Answer, String> {
    // The page in which a display's settings are shown is not ours.
    if window.label() != crate::window::MAIN {
        return Err("not from here".into());
    }
    let (settings, wrong) = app.change(window.app_handle(), change);
    Ok(Answer { settings, wrong })
}
