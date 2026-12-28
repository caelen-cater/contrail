//! The icon in the tray, with what people want without opening the window.

use std::sync::atomic::{AtomicBool, Ordering};

use contrail_core::ids::DeviceId;
use contrail_sender::Ask;
use contrail_sender::media::Surface;
use contrail_sender::view::View;
use tauri::{AppHandle, Manager};

use crate::app::{self, App};
use crate::receiving::{Receiving, State};
use crate::window;

/// How many displays the menu names. The window has all of them.
const MOST: usize = 5;

static THERE: AtomicBool = AtomicBool::new(false);

/// Whether this desktop has a place for our icon. GNOME has none without an extension.
pub fn is_there() -> bool {
    THERE.load(Ordering::Relaxed)
}

/// What the menu says, whichever system draws it.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct Menu {
    /// The display that shows something of ours.
    sharing_to: Option<String>,
    /// Those that know us.
    displays: Vec<(String, String)>,
    receiving: bool,
    can_receive: bool,
}

impl Menu {
    fn of(view: &View, receiving: &Receiving) -> Self {
        let name = |name: &Option<String>| name.clone().unwrap_or_else(|| "A display".into());
        Self {
            sharing_to: view
                .display
                .as_ref()
                .filter(|_| app::is_showing(view))
                .map(|display| name(&display.name)),
            displays: view
                .displays
                .iter()
                .filter(|display| display.known)
                .take(MOST)
                .map(|display| (display.id.clone(), name(&display.name)))
                .collect(),
            receiving: receiving.state != State::Off,
            can_receive: !receiving.missing,
        }
    }

    fn title(&self) -> String {
        match &self.sharing_to {
            Some(display) => format!("Contrail: sharing to {display}"),
            None => "Contrail".into(),
        }
    }

    fn lines(&self) -> Vec<Line> {
        let mut lines = Vec::new();
        if let Some(display) = &self.sharing_to {
            lines.push(Line::Act(format!("Stop sharing to {display}"), Act::Stop));
            lines.push(Line::Between);
        } else if !self.displays.is_empty() {
            let displays = self.displays.iter();
            let displays = displays.map(|(id, name)| (name.clone(), Act::Share(id.clone())));
            lines.push(Line::More(
                "Share this screen to".into(),
                displays.collect(),
            ));
            lines.push(Line::Between);
        }
        if self.can_receive {
            lines.push(if self.receiving {
                Line::Act("Stop being a display".into(), Act::Receive(false))
            } else {
                Line::Act("Use this computer as a display".into(), Act::Receive(true))
            });
        }
        lines.push(Line::Act("Open Contrail".into(), Act::Open));
        lines.push(Line::Act("Quit".into(), Act::Quit));
        lines
    }
}

enum Line {
    Act(String, Act),
    /// A menu of its own.
    More(String, Vec<(String, Act)>),
    Between,
}

#[derive(Debug, Clone)]
enum Act {
    Open,
    Stop,
    Share(String),
    Receive(bool),
    Quit,
}

fn act(handle: &AppHandle, act: Act) {
    let app = handle.state::<App>();
    match act {
        Act::Open => window::show(handle),
        Act::Stop => app.sender.ask(Ask::Stop),
        Act::Share(id) => {
            if let Ok(id) = DeviceId::parse(&id) {
                app.sender.ask(Ask::Display(id));
                app.sender.ask(Ask::Share(Surface::Screen));
            }
        }
        Act::Receive(true) => app.receiver.start(&app.settings().relay),
        Act::Receive(false) => app.receiver.stop(),
        Act::Quit => app::quit(handle),
    }
}

#[cfg(target_os = "linux")]
pub use linux::Tray;
#[cfg(windows)]
pub use windows::Tray;

#[cfg(target_os = "linux")]
mod linux {
    use ksni::menu::{MenuItem, StandardItem, Submenu};
    use ksni::{Icon, TrayMethods};

    use super::*;

    /// Drawn by whoever draws the panel, in its own colours: the name of a symbolic icon.
    /// The picture is for those that do not find it.
    const ICON: &str = "sh.contrail.Desktop-symbolic";

    struct Item {
        handle: AppHandle,
        menu: Menu,
        picture: Vec<Icon>,
    }

    pub struct Tray(Option<ksni::Handle<Item>>);

    impl Tray {
        pub async fn start(handle: &AppHandle) -> Self {
            let item = Item {
                handle: handle.clone(),
                menu: Menu::default(),
                picture: picture(),
            };
            // A panel may start after us, so its absence now is not for good.
            let item = item
                .assume_sni_available(true)
                .disable_dbus_name(contrail_display::folders::in_flatpak());
            match item.spawn().await {
                Ok(tray) => Self(Some(tray)),
                Err(error) => {
                    tracing::info!(%error, "this desktop has no place for a tray icon");
                    Self(None)
                }
            }
        }

        pub async fn update(&mut self, view: &View, receiving: &Receiving) {
            let menu = Menu::of(view, receiving);
            if let Some(tray) = &self.0 {
                tray.update(|item| item.menu = menu).await;
            }
        }
    }

    impl ksni::Tray for Item {
        fn id(&self) -> String {
            "sh.contrail.Desktop".into()
        }

        fn title(&self) -> String {
            self.menu.title()
        }

        fn category(&self) -> ksni::Category {
            ksni::Category::ApplicationStatus
        }

        fn icon_name(&self) -> String {
            ICON.into()
        }

        fn icon_pixmap(&self) -> Vec<Icon> {
            self.picture.clone()
        }

        fn tool_tip(&self) -> ksni::ToolTip {
            ksni::ToolTip {
                title: self.menu.title(),
                ..Default::default()
            }
        }

        fn activate(&mut self, _x: i32, _y: i32, _token: Option<String>) {
            act(&self.handle, Act::Open);
        }

        fn tray_available(&self) {
            THERE.store(true, Ordering::Relaxed);
        }

        fn tray_unavailable(&self, _reason: ksni::Error) -> bool {
            THERE.store(false, Ordering::Relaxed);
            true
        }

        fn menu(&self) -> Vec<MenuItem<Self>> {
            let item = |label: String, what: Act| -> MenuItem<Self> {
                StandardItem {
                    label: escaped(&label),
                    activate: Box::new(move |this: &mut Self, _| act(&this.handle, what.clone())),
                    ..Default::default()
                }
                .into()
            };
            let lines = self.menu.lines().into_iter().map(|line| match line {
                Line::Act(label, what) => item(label, what),
                Line::Between => MenuItem::Separator,
                Line::More(label, lines) => Submenu {
                    label: escaped(&label),
                    submenu: lines
                        .into_iter()
                        .map(|(label, what)| item(label, what))
                        .collect(),
                    ..Default::default()
                }
                .into(),
            });
            lines.collect()
        }
    }

    /// An underscore marks the key for the next letter there.
    fn escaped(label: &str) -> String {
        label.replace('_', "__")
    }

    /// ARGB, as the panels want it.
    fn picture() -> Vec<Icon> {
        let icon = tauri::include_image!("icons/tray.png");
        let data = icon
            .rgba()
            .as_chunks::<4>()
            .0
            .iter()
            .flat_map(|&[red, green, blue, alpha]| [alpha, red, green, blue])
            .collect();
        vec![Icon {
            width: icon.width() as i32,
            height: icon.height() as i32,
            data,
        }]
    }
}

#[cfg(windows)]
mod windows {
    use std::sync::{Arc, Mutex, PoisonError};

    use tauri::image::Image;
    use tauri::menu::{MenuBuilder, SubmenuBuilder};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};

    use super::*;
    use crate::system;

    pub struct Tray {
        handle: AppHandle,
        icon: Option<TrayIcon>,
        shown: Option<(Menu, bool)>,
        /// What each line does. Its name is its place in here.
        acts: Arc<Mutex<Vec<Act>>>,
    }

    impl Tray {
        pub async fn start(handle: &AppHandle) -> Self {
            let acts: Arc<Mutex<Vec<Act>>> = Arc::default();
            let chosen = acts.clone();
            let made = TrayIconBuilder::with_id("contrail")
                .icon(picture(system::taskbar_is_light()))
                .tooltip("Contrail")
                // As everywhere on Windows: the left button opens, the right one has the menu.
                .show_menu_on_left_click(false)
                .on_tray_icon_event(|icon, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        act(icon.app_handle(), Act::Open);
                    }
                })
                .on_menu_event(move |handle, event| {
                    let place = event.id().as_ref().parse::<usize>();
                    let acts = chosen.lock().unwrap_or_else(PoisonError::into_inner);
                    let what = place.ok().and_then(|place| acts.get(place).cloned());
                    drop(acts);
                    if let Some(what) = what {
                        act(handle, what);
                    }
                })
                .build(handle);
            let icon = made
                .inspect_err(|error| tracing::warn!(%error, "there is no icon in the tray"))
                .ok();
            THERE.store(icon.is_some(), Ordering::Relaxed);
            Self {
                handle: handle.clone(),
                icon,
                shown: None,
                acts,
            }
        }

        pub async fn update(&mut self, view: &View, receiving: &Receiving) {
            let now = (Menu::of(view, receiving), system::taskbar_is_light());
            let Some(icon) = &self.icon else { return };
            if self.shown.as_ref() == Some(&now) {
                return;
            }
            // A new menu closes the old one, also when somebody is reading it.
            let changed = self.menu(&now.0).and_then(|menu| {
                icon.set_menu(Some(menu))?;
                icon.set_tooltip(Some(now.0.title()))?;
                icon.set_icon(Some(picture(now.1)))
            });
            if let Err(error) = changed {
                tracing::warn!(%error, "the icon in the tray did not change");
            }
            self.shown = Some(now);
        }

        fn menu(&self, menu: &Menu) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
            let mut acts = Vec::new();
            let mut name = |what: Act| {
                acts.push(what);
                (acts.len() - 1).to_string()
            };
            let mut items = MenuBuilder::new(&self.handle);
            for line in menu.lines() {
                items = match line {
                    Line::Act(label, what) => items.text(name(what), escaped(&label)),
                    Line::Between => items.separator(),
                    Line::More(label, lines) => {
                        let mut more = SubmenuBuilder::new(&self.handle, escaped(&label));
                        for (label, what) in lines {
                            more = more.text(name(what), escaped(&label));
                        }
                        items.item(&more.build()?)
                    }
                };
            }
            *self.acts.lock().unwrap_or_else(PoisonError::into_inner) = acts;
            items.build()
        }
    }

    /// An ampersand marks the key for the next letter here.
    fn escaped(label: &str) -> String {
        label.replace('&', "&&")
    }

    /// White, or nearly black on a light taskbar. Without the margin of the mark, which
    /// would leave little of it at 16 pixels.
    fn picture(light: bool) -> Image<'static> {
        let icon = tauri::include_image!("icons/tray.png");
        let (width, height) = (icon.width() as usize, icon.height() as usize);
        let margin = width / 6;
        let side = width - 2 * margin;
        let ink = if light { 0x1c } else { 0xff };
        let rgba = (0..side * side)
            .flat_map(|at| {
                let (x, y) = (margin + at % side, (height - side) / 2 + at / side);
                let alpha = icon.rgba()[(y * width + x) * 4 + 3];
                [ink, ink, ink, alpha]
            })
            .collect();
        Image::new_owned(rgba, side as u32, side as u32)
    }
}
