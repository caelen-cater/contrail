//! The keys that stop sharing, in whichever program somebody is. They are only taken while
//! something is shared, so that other programs have them the rest of the time.

use std::str::FromStr;
use std::sync::{Mutex, PoisonError};

use contrail_sender::Ask;
use tauri::plugin::TauriPlugin;
use tauri::{AppHandle, Manager, Wry};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

use crate::app::App;

/// Under Wayland no program sees the keys of another. There the desktop hands them out.
pub fn is_from_the_desktop() -> bool {
    cfg!(target_os = "linux") && std::env::var_os("WAYLAND_DISPLAY").is_some()
}

#[derive(Default)]
pub struct Hotkey {
    taken: Mutex<Option<String>>,
    #[cfg(target_os = "linux")]
    desktop: Mutex<Option<tokio::sync::watch::Sender<String>>>,
}

/// `None` where the desktop does it.
pub fn plugin() -> Option<TauriPlugin<Wry>> {
    if is_from_the_desktop() {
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
    /// Says why these keys cannot be had, in words for the person.
    pub fn check(&self, handle: &AppHandle, keys: &str) -> Result<(), &'static str> {
        const NOT_HERE: &str = "These keys do not work here. Another program may have them.";
        if keys.is_empty() {
            return Ok(());
        }
        let shortcut = Shortcut::from_str(keys).map_err(|_| NOT_HERE)?;
        #[cfg(windows)]
        if layouts::write_with(keys) {
            return Err("Your keyboard writes a letter with these keys. Choose others.");
        }
        let taken = self.taken.lock().unwrap_or_else(PoisonError::into_inner);
        if is_from_the_desktop() || taken.is_some() {
            return Ok(());
        }
        let keys = handle.global_shortcut();
        let had = keys
            .register(shortcut)
            .and_then(|()| keys.unregister(shortcut));
        had.map_err(|error| {
            tracing::info!(%error, "these keys cannot be used");
            NOT_HERE
        })
    }

    pub fn follow(&self, handle: &AppHandle, sharing: bool, keys: &str) {
        #[cfg(target_os = "linux")]
        if is_from_the_desktop() {
            return self.tell_the_desktop(handle, sharing, keys);
        }
        let wanted = (sharing && !keys.is_empty()).then(|| keys.to_owned());
        let mut taken = self.taken.lock().unwrap_or_else(PoisonError::into_inner);
        if *taken == wanted {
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

    /// It may ask the person, so it is asked when there is first something to stop, and
    /// after that only about other keys.
    #[cfg(target_os = "linux")]
    fn tell_the_desktop(&self, handle: &AppHandle, sharing: bool, keys: &str) {
        let mut desktop = self.desktop.lock().unwrap_or_else(PoisonError::into_inner);
        match &*desktop {
            Some(desktop) => {
                desktop.send_if_modified(|old| {
                    let changed = old != keys;
                    keys.clone_into(old);
                    changed
                });
            }
            None if sharing && !keys.is_empty() => {
                let (tell, told) = tokio::sync::watch::channel(keys.to_owned());
                tauri::async_runtime::spawn(portal::listen(handle.clone(), told));
                *desktop = Some(tell);
            }
            None => {}
        }
    }
}

#[cfg(target_os = "linux")]
mod portal {
    use ashpd::desktop::global_shortcuts::{GlobalShortcuts, NewShortcut};
    use futures_util::StreamExt;
    use tokio::sync::watch;

    use super::*;

    /// Has the keys that it was last told, and none for an empty word.
    pub async fn listen(handle: AppHandle, mut told: watch::Receiver<String>) {
        loop {
            let keys = told.borrow_and_update().clone();
            if !keys.is_empty()
                && let Err(error) = take(&handle, &trigger(&keys), &mut told).await
            {
                tracing::info!(%error, "this desktop hands out no keys");
            }
            if told.changed().await.is_err() {
                return;
            }
        }
    }

    /// Until there is something else to do.
    async fn take(
        handle: &AppHandle,
        trigger: &str,
        told: &mut watch::Receiver<String>,
    ) -> ashpd::Result<()> {
        let shortcuts = GlobalShortcuts::new().await?;
        let session = shortcuts.create_session(Default::default()).await?;
        // The desktop remembers the keys by this name, so other keys take another one.
        let name = format!("stop-{}", trigger.to_lowercase().replace('+', "-"));
        let listen = async {
            let mut pressed = Box::pin(shortcuts.receive_activated().await?);
            let stop = NewShortcut::new(&name, "Stop sharing").preferred_trigger(trigger);
            let bound = shortcuts
                .bind_shortcuts(&session, &[stop], None, Default::default())
                .await?
                .response()?;
            tracing::info!(shortcuts = ?bound.shortcuts(), "the desktop gave us keys");
            while let Some(pressed) = pressed.next().await {
                if pressed.shortcut_id() == name
                    && crate::app::is_showing(&handle.state::<App>().sender.view().borrow())
                {
                    handle.state::<App>().sender.ask(Ask::Stop);
                }
            }
            Ok(())
        };
        let done = tokio::select! {
            done = listen => done,
            changed = told.changed() => {
                // Whoever called this waits for it too.
                if changed.is_ok() {
                    told.mark_changed();
                }
                Ok(())
            }
        };
        let _ = session.close().await;
        done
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

/// Windows takes AltGr for Ctrl and Alt together, and many keyboards write letters with it:
/// AltGr and S is an ś in Poland. Whoever types one would stop sharing, and get no letter.
#[cfg(windows)]
mod layouts {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        GetKeyboardLayoutList, HKL, MAPVK_VK_TO_VSC, MapVirtualKeyExW, ToUnicodeEx, VK_CONTROL,
        VK_MENU, VK_SHIFT,
    };

    /// On any of the keyboards that this person switches between.
    pub fn write_with(keys: &str) -> bool {
        let mut all: [HKL; 16] = [std::ptr::null_mut(); 16];
        // SAFETY: the call writes at most as many as it is told that there is room for.
        let count = unsafe { GetKeyboardLayoutList(all.len() as i32, all.as_mut_ptr()) };
        all.iter()
            .take(count.max(0) as usize)
            .any(|layout| writes(*layout, keys))
    }

    pub fn writes(layout: HKL, keys: &str) -> bool {
        let parts: Vec<&str> = keys.split('+').collect();
        let has = |name| parts.contains(&name);
        // The numbers of the letters and digits are those that ASCII has for them.
        let Some(&[key]) = parts.last().map(|key| key.as_bytes()) else {
            return false;
        };
        if !has("Ctrl") || !has("Alt") || has("Super") {
            return false;
        }
        let mut held = [0u8; 256];
        for (key, down) in [
            (VK_CONTROL, true),
            (VK_MENU, true),
            (VK_SHIFT, has("Shift")),
        ] {
            held[usize::from(key)] = if down { 0x80 } else { 0 };
        }
        /// Leaves an accent that somebody has just pressed where it is.
        const ONLY_ASK: u32 = 1 << 2;
        let mut written = [0u16; 8];
        // SAFETY: the calls read and write no more than these arrays.
        let count = unsafe {
            let place = MapVirtualKeyExW(key.into(), MAPVK_VK_TO_VSC, layout);
            ToUnicodeEx(
                key.into(),
                place,
                held.as_ptr(),
                written.as_mut_ptr(),
                written.len() as i32,
                ONLY_ASK,
                layout,
            )
        };
        // Less than nothing is an accent that waits for its letter.
        count < 0 || count > 0 && written[0] >= 0x20
    }

    #[cfg(test)]
    mod tests {
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
            KLF_NOTELLSHELL, LoadKeyboardLayoutW, UnloadKeyboardLayout,
        };

        use super::*;

        #[test]
        fn letters_of_a_polish_keyboard_are_left_alone() {
            let on = |name: &str, keys: &str| {
                let name: Vec<u16> = name.encode_utf16().chain([0]).collect();
                // SAFETY: the name ends with a zero, and the layout is not used afterwards.
                unsafe {
                    let layout = LoadKeyboardLayoutW(name.as_ptr(), KLF_NOTELLSHELL);
                    assert!(!layout.is_null(), "no such keyboard");
                    let writes = writes(layout, keys);
                    UnloadKeyboardLayout(layout);
                    writes
                }
            };
            const POLISH: &str = "00000415";
            assert!(on(POLISH, "Ctrl+Alt+S"));
            assert!(!on(POLISH, "Ctrl+Alt+P"));
            assert!(!on(POLISH, "Ctrl+Shift+F9"));
            assert!(!on(POLISH, "Ctrl+S"));
            assert!(!on("00000409", "Ctrl+Alt+S"));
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
            "Ctrl+Shift+F9",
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
