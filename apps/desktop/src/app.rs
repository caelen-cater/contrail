//! Everything that the window, the tray icon, the keys and a second start act on.

use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use contrail_core::message::DeviceKind;
use contrail_sender::view::{Scene, View};
use contrail_sender::{Ask, Options, Sender};
use data_encoding::BASE64;
use tauri::{AppHandle, Emitter, Manager};

use crate::arguments::Arguments;
use crate::hotkey::Hotkey;
use crate::receiving::Receiver;
use crate::settings::{Change, Settings, Store, Wrong};
use crate::{autostart, tray, window};

pub struct App {
    pub sender: Sender,
    pub receiver: Receiver,
    store: Mutex<Store>,
    hotkey: Hotkey,
}

impl App {
    /// Has to be called inside a runtime.
    pub fn new(settings: PathBuf, state: PathBuf) -> anyhow::Result<Self> {
        let store = Store::open(&settings);
        let sender = Sender::start(Options {
            folder: state,
            settings: for_sender(&store.settings),
            kind: kind(),
            app: concat!("contrail-desktop/", env!("CARGO_PKG_VERSION")).to_owned(),
        })?;
        Ok(Self {
            sender,
            receiver: Receiver::new(),
            store: Mutex::new(store),
            hotkey: Hotkey::default(),
        })
    }

    fn store(&self) -> MutexGuard<'_, Store> {
        self.store.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn settings(&self) -> Settings {
        self.store().settings.clone()
    }

    pub fn change(&self, handle: &AppHandle, change: Change) -> (Settings, Wrong) {
        let old = self.settings();
        let mut new = old.clone();
        let mut wrong = new.change(change);
        if new.hotkey != old.hotkey
            && let Err(why) = self.hotkey.check(handle, &new.hotkey)
        {
            wrong.hotkey = Some(why.into());
            new.hotkey = old.hotkey.clone();
        }
        if new.autostart != old.autostart
            && let Err(error) = autostart::set(new.autostart, tray::is_there())
        {
            tracing::warn!(%error, "the start at sign-in could not be changed");
            let elsewhere = if cfg!(windows) {
                "Windows did not take that. Look under Settings, Apps, Startup."
            } else {
                "This desktop did not take that. Look for its own list of programs to start."
            };
            wrong.autostart = Some(elsewhere.into());
            new.autostart = old.autostart;
        }
        {
            let mut store = self.store();
            store.settings = new.clone();
            if let Err(error) = store.save() {
                tracing::error!(%error, "the settings could not be saved");
            }
        }
        self.hotkey.follow(
            handle,
            is_showing(&self.sender.view().borrow()),
            &new.hotkey,
        );
        self.sender.ask(Ask::Settings(for_sender(&new)));
        (new, wrong)
    }

    /// What a start, the first or a later one, asks for.
    pub fn follow(&self, handle: &AppHandle, arguments: Arguments) {
        if arguments.quit {
            return quit(handle);
        }
        if arguments.display {
            self.receiver.start(&self.settings().relay);
        }
        // Stopping is no reason to come up in front of everything.
        let quiet = arguments.hidden
            || arguments.display
            || (!arguments.asks.is_empty() && arguments.only_stops());
        if !quiet {
            window::show(handle);
        }
        for ask in arguments.asks {
            // A second start with a file keeps the display that is there.
            self.sender.ask(ask);
        }
    }
}

fn for_sender(settings: &Settings) -> contrail_sender::Settings {
    contrail_sender::Settings {
        relay: settings.address(),
        name: settings.name.clone(),
        sound: settings.sound,
    }
}

/// Only picks an icon on the display. A computer with a battery is a laptop.
fn kind() -> DeviceKind {
    #[cfg(target_os = "linux")]
    let battery = std::fs::read_dir("/sys/class/power_supply").is_ok_and(|entries| {
        entries
            .flatten()
            .any(|entry| entry.file_name().to_string_lossy().starts_with("BAT"))
    });
    #[cfg(windows)]
    let battery = crate::system::has_battery();
    if battery {
        DeviceKind::Laptop
    } else {
        DeviceKind::Desktop
    }
}

/// Whether something of ours is on a display.
pub fn is_showing(view: &View) -> bool {
    view.showing.is_some()
}

/// Whether something of ours is on its way to a display, or there.
fn is_at_work(view: &View) -> bool {
    let resting = matches!(
        view.scene,
        Scene::Home | Scene::Ready | Scene::Remote | Scene::Trouble
    );
    is_showing(view) || view.checking_code || !resting
}

const LOOK_EVERY: Duration = Duration::from_secs(1);
/// A panel that crashes is back sooner than this.
const LINGER: Duration = Duration::from_secs(10);
/// It starts with the desktop, like us, and may be the later one.
const LINGER_AT_THE_START: Duration = Duration::from_secs(40);

/// Ends the program when it has nothing to do and nobody could find it: no window, and no
/// icon in a tray.
pub fn leave_when_idle(handle: &AppHandle) {
    let handle = handle.clone();
    tauri::async_runtime::spawn(async move {
        let mut patience = LINGER_AT_THE_START;
        let mut idle_since = Instant::now();
        loop {
            tokio::time::sleep(LOOK_EVERY).await;
            let app = handle.state::<App>();
            let wanted = window::is_visible(&handle)
                || app.receiver.is_on()
                || is_at_work(&app.sender.view().borrow());
            if wanted {
                patience = LINGER;
            }
            if wanted || tray::is_there() {
                idle_since = Instant::now();
            } else if idle_since.elapsed() > patience {
                tracing::info!("nothing to do, and no icon to be found by");
                return quit(&handle);
            }
        }
    });
}

/// Passes on what changes, for as long as the program runs.
pub fn follow_changes(handle: &AppHandle) {
    let app = handle.state::<App>();
    let (mut view, mut pictures) = (app.sender.view(), app.sender.pictures());
    let mut receiving = app.receiver.view.clone();
    let handle = handle.clone();
    tauri::async_runtime::spawn(async move {
        let mut tray = tray::Tray::start(&handle).await;
        let mut last = None;
        let mut had_failed = false;
        loop {
            let app = handle.state::<App>();
            let now = view.borrow_and_update().clone();
            if last.as_ref() != Some(&now) {
                let _ = handle.emit_to(window::MAIN, "view", &*now);
                window::follow(&handle, &now, last.as_deref());
                app.hotkey
                    .follow(&handle, is_showing(&now), &app.settings().hotkey);
                last = Some(now.clone());
            }
            let display = receiving.borrow_and_update().clone();
            let _ = handle.emit_to(window::MAIN, "receiving", &*display);
            // Whoever asked for it in the tray would otherwise wait for ever.
            if display.failed && !had_failed {
                window::show(&handle);
            }
            had_failed = display.failed;
            tray.update(&now, &display).await;
            {
                let picture = pictures.borrow_and_update();
                // The still of a whole screen goes to the page that needs it, when it asks.
                let coded = (!picture.is_empty() && now.scene != Scene::Region)
                    .then(|| BASE64.encode(&picture));
                let _ = handle.emit_to(window::MAIN, "picture", coded);
                if now.scene == Scene::Region && !picture.is_empty() {
                    window::open_region(&handle);
                }
            }
            tokio::select! {
                changed = view.changed() => if changed.is_err() { return },
                changed = pictures.changed() => if changed.is_err() { return },
                changed = receiving.changed() => if changed.is_err() { return },
            }
        }
    });
}

/// Takes everything off the displays before the program goes.
pub fn quit(handle: &AppHandle) {
    let handle = handle.clone();
    tauri::async_runtime::spawn(async move {
        let app = handle.state::<App>();
        app.receiver.finish().await;
        let (done, gone) = tokio::sync::oneshot::channel();
        app.sender.ask(Ask::Quit(done));
        let _ = tokio::time::timeout(Duration::from_secs(3), gone).await;
        handle.exit(0);
    });
}
