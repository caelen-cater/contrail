//! Windows. Every program may look at the screen there, and nobody asks the person, so we
//! do. The pictures come from Windows.Graphics.Capture, which also gives a window that
//! others cover.

use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Once};
use std::time::Duration;

use anyhow::Context;
use windows::Graphics::Capture::{GraphicsCaptureAccess, GraphicsCaptureAccessKind};
use windows::Security::Authorization::AppCapabilityAccess::AppCapabilityAccessStatus;
use windows_sys::Win32::Devices::Display::{
    DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME, DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME,
    DISPLAYCONFIG_DEVICE_INFO_HEADER, DISPLAYCONFIG_MODE_INFO, DISPLAYCONFIG_PATH_INFO,
    DISPLAYCONFIG_SOURCE_DEVICE_NAME, DISPLAYCONFIG_TARGET_DEVICE_NAME, DisplayConfigGetDeviceInfo,
    GetDisplayConfigBufferSizes, QDC_ONLY_ACTIVE_PATHS, QueryDisplayConfig,
};
use windows_sys::Win32::Foundation::{HWND, LPARAM, RECT};
use windows_sys::Win32::Graphics::Dwm::{
    DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS, DwmGetWindowAttribute,
};
use windows_sys::Win32::Graphics::Gdi::{
    EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFOEXW,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GW_OWNER, GWL_EXSTYLE, GetWindow, GetWindowLongPtrW, GetWindowTextW,
    GetWindowThreadProcessId, IsIconic, IsWindow, IsWindowVisible, MONITORINFOF_PRIMARY,
    WS_EX_APPWINDOW, WS_EX_TOOLWINDOW,
};
use windows_sys::core::BOOL;

use super::Choice;
use crate::media::Surface;

const LOOK_EVERY: Duration = Duration::from_millis(250);

/// The handles of windows and screens fit into 32 bits, also where a pointer has 64.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Target {
    Window(u32),
    Screen(u32),
}

fn handle(id: u32) -> *mut c_void {
    // Windows extends the sign, and says that this is how it is done.
    id as i32 as isize as *mut c_void
}

impl Target {
    pub(crate) fn element(&self, fps: u32) -> anyhow::Result<gst::Element> {
        ask_for_no_border();
        let source = gst::ElementFactory::make("d3d11screencapturesrc")
            .property_from_str("capture-api", "wgc")
            .property("show-cursor", true)
            .property("show-border", false)
            .property("do-timestamp", true);
        let source = match *self {
            Self::Window(id) => source
                .property("window-handle", handle(id) as u64)
                .property_from_str("window-capture-mode", "default"),
            Self::Screen(id) => source.property("monitor-handle", handle(id) as u64),
        };
        let source = source
            .build()
            .context("GStreamer's plugin for Direct3D 11 is missing")?;
        let pace = crate::media::filter(&format!("video/x-raw,framerate={fps}/1"))?;
        crate::media::chain(gst::Bin::new(), &[source, pace])
    }
}

/// Windows draws a yellow line around what is captured. Windows 11 leaves it out for a
/// program that has asked, and lets every program do that. Our own window and the icon in
/// the taskbar say that something is shared.
fn ask_for_no_border() {
    static ASKED: Once = Once::new();
    ASKED.call_once(|| {
        let answer =
            GraphicsCaptureAccess::RequestAccessAsync(GraphicsCaptureAccessKind::Borderless)
                .and_then(|answer| answer.join());
        if answer.as_ref() != Ok(&AppCapabilityAccessStatus::Allowed) {
            tracing::info!(?answer, "there is a yellow line around what is shared");
        }
    });
}

/// Tells when a window has closed. The source goes on with its last picture for a while.
pub(crate) fn watch(window: u32, stopped: Arc<AtomicBool>, closed: impl Fn() + Send + 'static) {
    let _ = std::thread::Builder::new()
        .name("window-watch".into())
        .spawn(move || {
            // SAFETY: a handle of a window that is gone may be asked about.
            while unsafe { IsWindow(handle(window)) } != 0 {
                if stopped.load(Ordering::Relaxed) {
                    return;
                }
                std::thread::sleep(LOOK_EVERY);
            }
            closed();
        });
}

pub fn is_there() -> bool {
    gst::ElementFactory::find("d3d11screencapturesrc").is_some()
}

pub fn choices() -> Vec<Choice> {
    let mut choices = screens();
    choices.extend(windows());
    choices
}

pub fn target(choice: &Choice) -> anyhow::Result<Target> {
    if choice.surface == Surface::Window {
        return Ok(Target::Window(choice.id));
    }
    let there = screens().iter().any(|screen| screen.id == choice.id);
    anyhow::ensure!(there, "that screen is not connected any more");
    Ok(Target::Screen(choice.id))
}

/// The main screen first.
fn screens() -> Vec<Choice> {
    extern "system" fn found(monitor: HMONITOR, _: HDC, _: *mut RECT, to: LPARAM) -> BOOL {
        // SAFETY: `to` is the list below, which outlives the call that brings us here.
        unsafe { (*(to as *mut Vec<HMONITOR>)).push(monitor) };
        1
    }
    let mut monitors: Vec<HMONITOR> = Vec::new();
    let to = &raw mut monitors as LPARAM;
    // SAFETY: `found` gets the list back while it is still there.
    unsafe { EnumDisplayMonitors(std::ptr::null_mut(), std::ptr::null(), Some(found), to) };

    let names = names();
    let mut screens: Vec<(bool, Choice)> = Vec::new();
    for monitor in monitors {
        let mut about = MONITORINFOEXW::default();
        about.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
        // SAFETY: the structure has the size that it says.
        if unsafe { GetMonitorInfoW(monitor, (&raw mut about).cast()) } == 0 {
            continue;
        }
        let device = text(&about.szDevice);
        let area = about.monitorInfo.rcMonitor;
        let name = names
            .iter()
            .find_map(|(of, name)| (*of == device).then(|| name.clone()))
            .unwrap_or_else(|| match screens.len() {
                0 => "Screen".into(),
                others => format!("Screen {}", others + 1),
            });
        let choice = Choice {
            id: monitor as usize as u32,
            name,
            surface: Surface::Screen,
            width: area.right.abs_diff(area.left),
            height: area.bottom.abs_diff(area.top),
        };
        screens.push((
            about.monitorInfo.dwFlags & MONITORINFOF_PRIMARY != 0,
            choice,
        ));
    }
    screens.sort_by_key(|(main, _)| !main);
    screens.into_iter().map(|(_, screen)| screen).collect()
}

/// What the makers call their screens, with the device that Windows has for each.
fn names() -> Vec<(String, String)> {
    let (mut paths, mut modes) = (0, 0);
    // SAFETY: the lists have the lengths that we say, and the call says how much it filled.
    let paths = unsafe {
        if GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &mut paths, &mut modes) != 0 {
            return Vec::new();
        }
        let mut list = vec![DISPLAYCONFIG_PATH_INFO::default(); paths as usize];
        let mut unused = vec![DISPLAYCONFIG_MODE_INFO::default(); modes as usize];
        let failed = QueryDisplayConfig(
            QDC_ONLY_ACTIVE_PATHS,
            &mut paths,
            list.as_mut_ptr(),
            &mut modes,
            unused.as_mut_ptr(),
            std::ptr::null_mut(),
        );
        if failed != 0 {
            return Vec::new();
        }
        list.truncate(paths as usize);
        list
    };
    paths
        .iter()
        .filter_map(|path| {
            let mut source = DISPLAYCONFIG_SOURCE_DEVICE_NAME {
                header: DISPLAYCONFIG_DEVICE_INFO_HEADER {
                    r#type: DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME,
                    size: size_of::<DISPLAYCONFIG_SOURCE_DEVICE_NAME>() as u32,
                    adapterId: path.sourceInfo.adapterId,
                    id: path.sourceInfo.id,
                },
                ..Default::default()
            };
            let mut target = DISPLAYCONFIG_TARGET_DEVICE_NAME {
                header: DISPLAYCONFIG_DEVICE_INFO_HEADER {
                    r#type: DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME,
                    size: size_of::<DISPLAYCONFIG_TARGET_DEVICE_NAME>() as u32,
                    adapterId: path.targetInfo.adapterId,
                    id: path.targetInfo.id,
                },
                ..Default::default()
            };
            // SAFETY: each structure has the size that its header says.
            let failed = unsafe {
                DisplayConfigGetDeviceInfo(&mut source.header)
                    | DisplayConfigGetDeviceInfo(&mut target.header)
            };
            let name = text(&target.monitorFriendlyDeviceName);
            (failed == 0 && !name.is_empty()).then(|| (text(&source.viewGdiDeviceName), name))
        })
        .collect()
}

/// The windows that a person would call windows, the one in front first.
fn windows() -> Vec<Choice> {
    extern "system" fn found(window: HWND, to: LPARAM) -> BOOL {
        if let Some(choice) = window_choice(window) {
            // SAFETY: `to` is the list below, which outlives the call that brings us here.
            unsafe { (*(to as *mut Vec<Choice>)).push(choice) };
        }
        1
    }
    let mut windows: Vec<Choice> = Vec::new();
    let to = &raw mut windows as LPARAM;
    // SAFETY: `found` gets the list back while it is still there.
    unsafe { EnumWindows(Some(found), to) };
    windows
}

/// Those that have a place in the taskbar and a picture to give.
fn window_choice(window: HWND) -> Option<Choice> {
    // SAFETY: the handle comes from the system. A window that has closed in the meantime
    // makes these fail and nothing else.
    unsafe {
        if IsWindowVisible(window) == 0 || IsIconic(window) != 0 {
            return None;
        }
        let mut owner = 0;
        GetWindowThreadProcessId(window, &mut owner);
        if owner == std::process::id() {
            return None;
        }
        let style = GetWindowLongPtrW(window, GWL_EXSTYLE) as u32;
        let in_taskbar = style & WS_EX_APPWINDOW != 0
            || style & WS_EX_TOOLWINDOW == 0 && GetWindow(window, GW_OWNER).is_null();
        // Windows keeps some that nobody sees, for apps that are asleep and on other desktops.
        let mut cloaked = 0u32;
        attribute(window, DWMWA_CLOAKED, &mut cloaked);
        if !in_taskbar || cloaked != 0 {
            return None;
        }
        let mut name = [0u16; 256];
        GetWindowTextW(window, name.as_mut_ptr(), name.len() as i32);
        let name = text(&name).trim().to_owned();
        let mut area = RECT::default();
        attribute(window, DWMWA_EXTENDED_FRAME_BOUNDS, &mut area);
        let (width, height) = (
            area.right.abs_diff(area.left),
            area.bottom.abs_diff(area.top),
        );
        // The desktop itself is a window too.
        if name.is_empty() || name == "Program Manager" || width == 0 || height == 0 {
            return None;
        }
        Some(Choice {
            id: window as usize as u32,
            name,
            surface: Surface::Window,
            width,
            height,
        })
    }
}

/// # Safety
///
/// `value` has to be of the type that this attribute has.
unsafe fn attribute<T>(window: HWND, attribute: i32, value: &mut T) {
    unsafe {
        DwmGetWindowAttribute(
            window,
            attribute as u32,
            (value as *mut T).cast(),
            size_of::<T>() as u32,
        )
    };
}

/// Up to the first zero.
fn text(wide: &[u16]) -> String {
    let end = wide.iter().position(|c| *c == 0).unwrap_or(wide.len());
    String::from_utf16_lossy(&wide[..end])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_handle_survives_being_made_shorter() {
        for there in [0x1_2345_isize, 0x7fff_ffff, -2] {
            assert_eq!(handle(there as u32) as isize, there);
        }
    }

    #[test]
    fn there_is_a_screen_with_a_name_and_a_size() {
        let screens = screens();
        assert!(!screens.is_empty());
        for screen in screens {
            assert!(!screen.name.is_empty() && screen.width > 0 && screen.height > 0);
            assert_eq!(target(&screen).unwrap(), Target::Screen(screen.id));
        }
    }
}
