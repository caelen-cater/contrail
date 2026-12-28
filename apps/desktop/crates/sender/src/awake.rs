//! Keeps the computer awake while a display needs it. A screen that turns itself off or
//! locks would be black on the display too, and a film out of a file would stop.

/// What a cast needs of this computer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Need {
    /// A display reads something from it.
    Computer,
    /// Its screen is on the display.
    Screen,
}

#[derive(Default)]
pub struct Awake {
    held: Option<(Need, system::Held)>,
}

impl Awake {
    /// Has to be called inside a runtime.
    pub fn follow(&mut self, need: Option<Need>) {
        if self.held.as_ref().map(|(need, _)| *need) == need {
            return;
        }
        self.held = None;
        self.held = need.map(|need| (need, system::hold(need)));
    }
}

const REASON: &str = "Something from this computer is on a display";

/// The portal, which every Wayland desktop has, and most others.
#[cfg(target_os = "linux")]
mod system {
    use ashpd::desktop::inhibit::{InhibitFlags, InhibitOptions, InhibitProxy};
    use tokio::sync::oneshot;

    use super::{Need, REASON};

    /// Lets go when it is dropped.
    pub struct Held(#[expect(dead_code)] oneshot::Sender<()>);

    pub fn hold(need: Need) -> Held {
        let (hold, let_go) = oneshot::channel::<()>();
        tokio::spawn(async move {
            if let Err(error) = until(need, let_go).await {
                tracing::info!(%error, "this desktop may go to sleep while something is shared");
            }
        });
        Held(hold)
    }

    async fn until(need: Need, let_go: oneshot::Receiver<()>) -> ashpd::Result<()> {
        let flags = match need {
            Need::Computer => InhibitFlags::SUSPEND,
            Need::Screen => InhibitFlags::SUSPEND | InhibitFlags::IDLE,
        };
        let options = InhibitOptions::default().set_reason(REASON);
        let proxy = InhibitProxy::new().await?;
        let request = proxy.inhibit(None, flags, options).await?;
        let _ = let_go.await;
        request.close().await
    }
}

#[cfg(windows)]
mod system {
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Power::{
        PowerCreateRequest, PowerRequestDisplayRequired, PowerRequestSystemRequired,
        PowerSetRequest,
    };
    use windows_sys::Win32::System::Threading::{
        POWER_REQUEST_CONTEXT_SIMPLE_STRING, REASON_CONTEXT, REASON_CONTEXT_0,
    };

    use super::{Need, REASON};

    /// `powercfg /requests` lists it, with the reason. Lets go when it is dropped.
    pub struct Held(Option<HANDLE>);

    // SAFETY: the handle belongs to the process, and any thread may close it.
    unsafe impl Send for Held {}

    pub fn hold(need: Need) -> Held {
        let mut reason: Vec<u16> = REASON.encode_utf16().chain([0]).collect();
        let context = REASON_CONTEXT {
            Version: 0,
            Flags: POWER_REQUEST_CONTEXT_SIMPLE_STRING,
            Reason: REASON_CONTEXT_0 {
                SimpleReasonString: reason.as_mut_ptr(),
            },
        };
        // SAFETY: the reason is copied, and the handle is only used if there is one.
        let request = unsafe {
            let request = PowerCreateRequest(&context);
            if request.is_null() || request == INVALID_HANDLE_VALUE {
                tracing::info!("this computer may go to sleep while something is shared");
                return Held(None);
            }
            PowerSetRequest(request, PowerRequestSystemRequired);
            if need == Need::Screen {
                PowerSetRequest(request, PowerRequestDisplayRequired);
            }
            request
        };
        Held(Some(request))
    }

    impl Drop for Held {
        fn drop(&mut self) {
            if let Some(request) = self.0.take() {
                // SAFETY: it is ours, and what it asked for ends with it.
                unsafe { CloseHandle(request) };
            }
        }
    }
}
