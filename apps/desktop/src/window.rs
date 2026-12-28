//! The windows: the small one, the one to draw a rectangle on, and a display's own
//! settings page.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use contrail_sender::Ask;
use contrail_sender::view::{Scene, View};
use tauri::webview::{PageLoadEvent, WebviewWindowBuilder};
use tauri::{AppHandle, Manager, WebviewUrl, WindowEvent};
use tauri_plugin_dialog::DialogExt;

use crate::app::{self, App};
use crate::receiving::Page;
use crate::tray;

pub const MAIN: &str = "main";
const REGION: &str = "region";
const DISPLAY: &str = "display";

type Builder<'a> = WebviewWindowBuilder<'a, tauri::Wry, AppHandle>;

/// On Windows a test can look into the pages of a debug build. WebKitGTK has a driver for
/// that, and needs nothing from us.
fn builder<'a>(handle: &'a AppHandle, name: &str, page: WebviewUrl) -> Builder<'a> {
    let builder = WebviewWindowBuilder::new(handle, name, page);
    #[cfg(all(windows, debug_assertions))]
    if let Ok(port) = std::env::var("CONTRAIL_INSPECT") {
        // The first part is what it would have without us.
        return builder.additional_browser_args(&format!(
            "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --remote-debugging-port={port}"
        ));
    }
    builder
}

/// Whether there is something to see in the window, and whether somebody wants to see it.
/// It would come up white otherwise, also on a dark desktop.
static LOADED: AtomicBool = AtomicBool::new(false);
static WANTED: AtomicBool = AtomicBool::new(false);
const LOADS_WITHIN: Duration = Duration::from_secs(3);

fn loaded(handle: &AppHandle) {
    if !LOADED.swap(true, Ordering::Relaxed) && WANTED.load(Ordering::Relaxed) {
        show(handle);
    }
}

pub fn make_main(handle: &AppHandle) -> tauri::Result<()> {
    let window = builder(handle, MAIN, WebviewUrl::App("index.html".into()))
        .title("Contrail")
        .inner_size(420.0, height(handle))
        .min_inner_size(340.0, 480.0)
        .visible(false)
        .on_page_load(|window, page| {
            if page.event() == PageLoadEvent::Finished {
                loaded(window.app_handle());
            }
        })
        .build()?;
    #[cfg(windows)]
    into_the_middle(&window)?;
    let late = handle.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(LOADS_WITHIN).await;
        loaded(&late);
    });
    let handle = handle.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            close(&handle);
        }
        WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) => {
            if let Some(path) = paths.first() {
                handle.state::<App>().sender.ask(Ask::File(path.clone()));
            }
        }
        _ => {}
    });
    Ok(())
}

/// As high as the pages like it, or as the screen has room for: a small laptop has less.
fn height(handle: &AppHandle) -> f64 {
    const LIKED: f64 = 720.0;
    /// The title, and some of what is behind.
    const AROUND: f64 = 56.0;
    let screen = handle.primary_monitor().ok().flatten();
    screen.map_or(LIKED, |screen| {
        let room = f64::from(screen.work_area().size.height) / screen.scale_factor();
        LIKED.min(room - AROUND).max(480.0)
    })
}

/// Windows would put it anywhere, also with its lower end behind the taskbar.
#[cfg(windows)]
fn into_the_middle(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    let Some(screen) = window.primary_monitor()? else {
        return Ok(());
    };
    let (room, size) = (screen.work_area(), window.outer_size()?);
    let middle = |from: i32, room: u32, size: u32| from + (room.saturating_sub(size) / 2) as i32;
    window.set_position(tauri::PhysicalPosition::new(
        middle(room.position.x, room.size.width, size.width),
        middle(room.position.y, room.size.height, size.height),
    ))
}

pub fn is_visible(handle: &AppHandle) -> bool {
    handle
        .get_webview_window(MAIN)
        .is_some_and(|window| window.is_visible().unwrap_or_default())
}

pub fn show(handle: &AppHandle) {
    WANTED.store(true, Ordering::Relaxed);
    if !LOADED.load(Ordering::Relaxed) {
        return;
    }
    if let Some(window) = handle.get_webview_window(MAIN) {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// With an icon in the tray the program stays there. Without one, people would not find it
/// again, so it only stays while something needs it.
fn close(handle: &AppHandle) {
    let app = handle.state::<App>();
    let busy = app::is_showing(&app.sender.view().borrow()) || app.receiver.is_on();
    if tray::is_there() || busy {
        if let Some(window) = handle.get_webview_window(MAIN) {
            let _ = window.hide();
        }
    } else {
        app::quit(handle);
    }
}

/// Brings the window up when a person is needed, and takes the rectangle away when it has
/// done its work.
pub fn follow(handle: &AppHandle, now: &View, before: Option<&View>) {
    let was_region = before.is_some_and(|before| before.scene == Scene::Region);
    if now.scene == Scene::Region && !was_region {
        // It would lie over what the person wants to show.
        if let Some(window) = handle.get_webview_window(MAIN) {
            let _ = window.hide();
        }
    } else if now.scene != Scene::Region && was_region {
        if let Some(window) = handle.get_webview_window(REGION) {
            let _ = window.destroy();
        }
        show(handle);
    }
    let needs_someone = |scene| {
        matches!(
            scene,
            Scene::Trouble | Scene::Number | Scene::Replace | Scene::Several | Scene::Picking
        )
    };
    if needs_someone(now.scene) && before.is_none_or(|before| before.scene != now.scene) {
        show(handle);
    }
}

/// The screen as it was a moment ago, to draw on. That way it does not matter where the
/// desktop puts our window, or that it may not know where it is.
pub fn open_region(handle: &AppHandle) {
    if handle.get_webview_window(REGION).is_some() {
        return;
    }
    let made = builder(handle, REGION, WebviewUrl::App("region.html".into()))
        .title("Draw a rectangle")
        .decorations(false)
        .fullscreen(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .build();
    if let Err(error) = made {
        tracing::error!(%error, "no window to draw a rectangle on");
        handle.state::<App>().sender.ask(Ask::Region(None));
    }
}

pub fn choose_file(handle: &AppHandle) {
    let endings: Vec<&str> = contrail_sender::kinds::endings().collect();
    let app = handle.clone();
    let mut dialog = handle
        .dialog()
        .file()
        .set_title("Show a file")
        .add_filter("Videos, pictures and music", &endings);
    if let Some(window) = handle.get_webview_window(MAIN) {
        dialog = dialog.set_parent(&window);
    }
    dialog.pick_file(move |chosen| {
        if let Some(path) = chosen.and_then(|chosen| chosen.into_path().ok()) {
            app.state::<App>().sender.ask(Ask::File(path));
        }
    });
}

pub fn open_display_settings(handle: &AppHandle, page: &Page) -> anyhow::Result<()> {
    if let Some(window) = handle.get_webview_window(DISPLAY) {
        window.set_focus()?;
        return Ok(());
    }
    let address = format!("http://localhost:{}/", page.port).parse()?;
    // The page keeps the key under this name once somebody has typed it.
    let key = serde_json::to_string(&page.key)?;
    let script = format!(
        "if (location.origin === 'http://localhost:{}') localStorage.setItem('contrail-display-key', {key})",
        page.port
    );
    builder(handle, DISPLAY, WebviewUrl::External(address))
        .title("Settings of this display")
        .inner_size(720.0, 760.0)
        .initialization_script(script)
        .build()?;
    Ok(())
}
