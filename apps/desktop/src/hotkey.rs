//! The keys that stop sharing, in whichever program somebody is. They are only taken while
//! something is shared, so that other programs have them the rest of the time.

use std::str::FromStr;
use std::sync::{Mutex, PoisonError};

use contrail_sender::Ask;
use tauri::plugin::TauriPlugin;
use tauri::{AppHandle, Manager, Wry};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

use crate::app::App;

#[derive(Default)]
pub struct Hotkey {
    taken: Mutex<Option<String>>,
}

/// Under Wayland no program sees the keys of another. There the desktop hands them out.
fn is_wayland() -> bool {
    cfg!(target_os = "linux") && std::env::var_os("WAYLAND_DISPLAY").is_some()
}

/// `None` where the desktop does it.
pub fn plugin() -> Option<TauriPlugin<Wry>> {
    if is_wayland() {
        return None;
    }
    let pressed =
        |handle: &AppHandle, _: &Shortcut, event: tauri_plugin_global_shortcut::ShortcutEvent| {
            if event.state == ShortcutState::Pressed {
                handle.state::<App>().sender.ask(Ask::Stop);
            }
        };
    Some(
        tauri_plugin_global_shortcut::Builder::new()
            .with_handler(pressed)
            .build(),
    )
}

impl Hotkey {
    /// Whether these keys can be had.
    pub fn check(&self, handle: &AppHandle, keys: &str) -> anyhow::Result<()> {
        if keys.is_empty() {
            return Ok(());
        }
        let shortcut = Shortcut::from_str(keys)?;
        let taken = self.taken.lock().unwrap_or_else(PoisonError::into_inner);
        if is_wayland() || taken.is_some() {
            return Ok(());
        }
        handle.global_shortcut().register(shortcut)?;
        handle.global_shortcut().unregister(shortcut)?;
        Ok(())
    }

    pub fn follow(&self, handle: &AppHandle, sharing: bool, keys: &str) {
        let wanted = (sharing && !keys.is_empty()).then(|| keys.to_owned());
        let mut taken = self.taken.lock().unwrap_or_else(PoisonError::into_inner);
        if *taken == wanted {
            return;
        }
        #[cfg(target_os = "linux")]
        if is_wayland() {
            // It may ask the person, so it is done once and kept.
            if taken.is_none()
                && let Some(keys) = wanted
            {
                portal::ask_for(handle.clone(), &keys);
                *taken = Some(keys);
            }
            return;
        }
        let act = |keys: &str, on: bool| -> anyhow::Result<()> {
            let shortcut = Shortcut::from_str(keys)?;
            if on {
                handle.global_shortcut().register(shortcut)?;
            } else {
                handle.global_shortcut().unregister(shortcut)?;
            }
            Ok(())
        };
        if let Some(old) = taken.take()
            && let Err(error) = act(&old, false)
        {
            tracing::warn!(%error, "the keys could not be given back");
        }
        if let Some(keys) = &wanted
            && let Err(error) = act(keys, true)
        {
            tracing::warn!(%error, keys, "another program has these keys");
        }
        *taken = wanted;
    }
}

#[cfg(target_os = "linux")]
mod portal {
    use ashpd::desktop::global_shortcuts::{GlobalShortcuts, NewShortcut};
    use futures_util::StreamExt;

    use super::*;

    const STOP: &str = "stop";

    pub fn ask_for(handle: AppHandle, keys: &str) {
        let trigger = trigger(keys);
        tauri::async_runtime::spawn(async move {
            if let Err(error) = listen(&handle, &trigger).await {
                tracing::info!(%error, "this desktop hands out no keys");
            }
        });
    }

    async fn listen(handle: &AppHandle, trigger: &str) -> ashpd::Result<()> {
        let shortcuts = GlobalShortcuts::new().await?;
        let session = shortcuts.create_session(Default::default()).await?;
        let stop = NewShortcut::new(STOP, "Stop sharing").preferred_trigger(trigger);
        shortcuts
            .bind_shortcuts(&session, &[stop], None, Default::default())
            .await?
            .response()?;
        let mut pressed = Box::pin(shortcuts.receive_activated().await?);
        while let Some(pressed) = pressed.next().await {
            if pressed.shortcut_id() == STOP
                && crate::app::is_showing(&handle.state::<App>().sender.view().borrow())
            {
                handle.state::<App>().sender.ask(Ask::Stop);
            }
        }
        Ok(())
    }

    /// `Ctrl+Alt+S` is `CTRL+ALT+s` in the words of the portal.
    fn trigger(keys: &str) -> String {
        let mut parts: Vec<String> = keys
            .split('+')
            .map(|part| match part {
                "Super" => "LOGO".into(),
                "Ctrl" | "Alt" | "Shift" => part.to_uppercase(),
                key if key.len() == 1 => key.to_lowercase(),
                "Space" => "space".into(),
                key => key.into(),
            })
            .collect();
        parts.retain(|part| !part.is_empty());
        parts.join("+")
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn keys_have_other_names_there() {
            assert_eq!(trigger("Ctrl+Alt+S"), "CTRL+ALT+s");
            assert_eq!(trigger("Super+F9"), "LOGO+F9");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_the_page_writes_is_understood() {
        for keys in [
            "Ctrl+Alt+S",
            "F9",
            "Super+Shift+5",
            "Ctrl+Escape",
            "Alt+Space",
            "Ctrl+PageUp",
        ] {
            assert!(Shortcut::from_str(keys).is_ok(), "{keys}");
        }
    }
}
