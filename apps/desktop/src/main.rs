#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

mod app;
mod arguments;
mod autostart;
mod bridge;
mod hotkey;
mod receiving;
mod settings;
mod tray;
mod window;

use std::path::PathBuf;
use std::process::ExitCode;

use anyhow::Context;
use tauri::Manager;
use tracing_subscriber::EnvFilter;

use crate::app::App;
use crate::arguments::{Arguments, Start};

fn main() -> ExitCode {
    let folder = std::env::current_dir().unwrap_or_default();
    let arguments = match arguments::parse(std::env::args_os().skip(1), &folder) {
        Ok(Start::Run(arguments)) => arguments,
        Ok(Start::Say(text)) => {
            print!("{text}");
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
        None => home("XDG_CONFIG_HOME", ".config")?,
    };
    let state = match &arguments.state {
        Some(folder) => folder.clone(),
        None => home("XDG_STATE_HOME", ".local/state")?,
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
                    Ok(Start::Run(arguments)) => handle.state::<App>().follow(handle, arguments),
                    Ok(Start::Say(_)) => {}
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
            bridge::change_settings,
        ])
        .setup(move |tauri| {
            // After the first instance has been found, so that a second start costs nothing.
            contrail_sender::prepare()?;
            let app = tauri::async_runtime::block_on(async { App::new(settings, state) })?;
            tauri.manage(app);
            let handle = tauri.handle();
            window::make_main(handle, false)?;
            app::follow_changes(handle);
            handle.state::<App>().follow(handle, arguments);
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

fn home(variable: &str, fallback: &str) -> anyhow::Result<PathBuf> {
    let set = std::env::var_os(variable)
        .map(PathBuf::from)
        .filter(|path| path.is_absolute());
    #[cfg(windows)]
    let home = std::env::var_os("LOCALAPPDATA");
    #[cfg(not(windows))]
    let home = std::env::var_os("HOME");
    let folder = set
        .or_else(|| Some(PathBuf::from(home?).join(fallback)))
        .context("there is no home folder. Use --settings and --state")?;
    Ok(folder.join("contrail"))
}
