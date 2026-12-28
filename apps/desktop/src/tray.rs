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
            match item.assume_sni_available(true).spawn().await {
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
            let mut items = Vec::new();
            if let Some(display) = &self.menu.sharing_to {
                items.push(item(format!("Stop sharing to {display}"), Act::Stop));
                items.push(MenuItem::Separator);
            } else if !self.menu.displays.is_empty() {
                let displays = self.menu.displays.iter();
                items.push(
                    Submenu {
                        label: "Share this screen to".into(),
                        submenu: displays
                            .map(|(id, name)| item(name.clone(), Act::Share(id.clone())))
                            .collect(),
                        ..Default::default()
                    }
                    .into(),
                );
                items.push(MenuItem::Separator);
            }
            if self.menu.can_receive {
                items.push(if self.menu.receiving {
                    item("Stop being a display".into(), Act::Receive(false))
                } else {
                    item("Use this computer as a display".into(), Act::Receive(true))
                });
            }
            items.push(item("Open Contrail".into(), Act::Open));
            items.push(item("Quit".into(), Act::Quit));
            items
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

/// Windows comes next. Until then the window is all there is.
#[cfg(not(target_os = "linux"))]
pub struct Tray;

#[cfg(not(target_os = "linux"))]
impl Tray {
    pub async fn start(_handle: &AppHandle) -> Self {
        Self
    }

    pub async fn update(&mut self, _view: &View, _receiving: &Receiving) {}
}
