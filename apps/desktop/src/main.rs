#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

mod app;
mod arguments;
mod autostart;
mod bridge;
mod hotkey;
mod receiving;
mod settings;
#[cfg(windows)]
mod system;
mod tray;
mod window;

use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::{Mutex, PoisonError};

use anyhow::Context;
use contrail_display::folders;
use tauri::Manager;
use tracing_subscriber::EnvFilter;

use crate::app::App;
use crate::arguments::{Arguments, Start};

/// What further starts have asked for while this one was still starting. `None` as soon as
/// there is an app to do it.
static EARLY: Mutex<Option<Vec<Arguments>>> = Mutex::new(Some(Vec::new()));

const NOWHERE: &str = "there is no home folder. Use --settings and --state";

fn main() -> ExitCode {
    #[cfg(windows)]
    system::use_the_terminal();
    let folder = std::env::current_dir().unwrap_or_default();
    let arguments = match arguments::parse(std::env::args_os().skip(1), &folder) {
        Ok(Start::Run(arguments)) => arguments,
        Ok(Start::Say(text)) => {
            print!("{text}");
            return ExitCode::SUCCESS;
        }
        #[cfg(windows)]
        Ok(Start::Register(on)) => {
            let done = if on {
                system::register()
            } else {
                system::unregister()
            };
            if let Err(error) = done {
                eprintln!("contrail: {error:#}");
                return ExitCode::FAILURE;
            }
            return ExitCode::SUCCESS;
        }
        Err(error) => {
            eprintln!("contrail: {error}. Try contrail --help");
            return ExitCode::FAILURE;
        }
    };
    let filter =
        EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info,mdns_sd=warn"));
    tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_writer(std::io::stderr)
        .init();
    match run(arguments) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("contrail: {error:#}");
            ExitCode::FAILURE
        }
    }
}

fn run(arguments: Arguments) -> anyhow::Result<()> {
    let settings = match &arguments.settings {
        Some(folder) => folder.clone(),
        None => folders::settings().context(NOWHERE)?,
    };
    let state = match &arguments.state {
        Some(folder) => folder.clone(),
        None => folders::state().context(NOWHERE)?,
    };
    // What the desktop finds our name and icon by.
    #[cfg(target_os = "linux")]
    glib::set_prgname(Some("sh.contrail.Desktop"));
    let mut builder = tauri::Builder::default();
    // Two that keep their settings apart are two programs, as in tests.
    if arguments.state.is_none() {
        builder = builder.plugin(tauri_plugin_single_instance::init(
            |handle, words, folder| {
                let words = words.into_iter().skip(1).map(Into::into);
                match arguments::parse(words, &PathBuf::from(folder)) {
                    Ok(Start::Run(arguments)) => started_again(handle, arguments),
                    Ok(_) => {}
                    Err(error) => tracing::warn!(%error, "a second start made no sense"),
                }
            },
        ));
    }
    if let Some(keys) = hotkey::plugin() {
        builder = builder.plugin(keys);
    }
    builder
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            bridge::ask,
            bridge::view,
            bridge::picture,
            bridge::receiving,
            bridge::receive,
            bridge::open_display_settings,
            bridge::settings,
            bridge::surroundings,
            bridge::change_settings,
        ])
        .setup(move |tauri| {
            // Another start would have gone to the one that is running, and there is none.
            if arguments.is_only_an_end() {
                tauri.handle().exit(0);
                return Ok(());
            }
            // After the first instance has been found, so that a second start costs nothing.
            contrail_sender::prepare()?;
            let app = tauri::async_runtime::block_on(async { App::new(settings, state) })?;
            tauri.manage(app);
            let handle = tauri.handle();
            window::make_main(handle)?;
            app::follow_changes(handle);
            app::leave_when_idle(handle);
            handle.state::<App>().follow(handle, arguments);
            let early = EARLY.lock().unwrap_or_else(PoisonError::into_inner).take();
            for arguments in early.unwrap_or_default() {
                handle.state::<App>().follow(handle, arguments);
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .context("the window did not start")?
        .run(|_, event| {
            // Closing the last window is not the end: something may still be on a display.
            if let tauri::RunEvent::ExitRequested {
                api, code: None, ..
            } = event
            {
                api.prevent_exit();
            }
        });
    Ok(())
}

/// A second start hands over what it was given, perhaps before the first one is ready.
fn started_again(handle: &tauri::AppHandle, arguments: Arguments) {
    let mut early = EARLY.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(early) = &mut *early {
        return early.push(arguments);
    }
    drop(early);
    handle.state::<App>().follow(handle, arguments);
}
