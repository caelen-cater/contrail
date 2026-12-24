//! Keys, touches and clicks. Remotes arrive as keyboards (packaging/cec).

use smithay_client_toolkit::dispatch2::Dispatch2;
use smithay_client_toolkit::reexports::client::protocol::{wl_keyboard::WlKeyboard, wl_pointer::WlPointer, wl_seat::WlSeat, wl_surface::WlSurface, wl_touch::WlTouch};
use smithay_client_toolkit::reexports::client::{Connection, Proxy, QueueHandle};
use smithay_client_toolkit::reexports::protocols::ext::idle_notify::v1::client::ext_idle_notification_v1::{self, ExtIdleNotificationV1};
use smithay_client_toolkit::seat::keyboard::{KeyEvent, KeyboardHandler, Keysym, Modifiers, RawModifiers};
use smithay_client_toolkit::seat::pointer::{PointerEvent, PointerEventKind, PointerHandler};
use smithay_client_toolkit::seat::touch::TouchHandler;
use smithay_client_toolkit::seat::{Capability, SeatHandler, SeatState};

use super::Kiosk;
use super::prompt::Key;
use crate::stage::StageEvent;

/// Keys that go to the page do not come to us. But the compositor tells when
/// someone does something after a pause, and a short pause is enough.
const PAUSE_MS: u32 = 250;

/// The OK button of remotes, in the kernel's numbering. Keymaps have no name for it.
const KEY_OK: u32 = 352;
const KEY_SELECT: u32 = 353;

#[derive(Default)]
pub(super) struct Inputs {
    keyboard: Option<WlKeyboard>,
    pointer: Option<WlPointer>,
    touch: Option<WlTouch>,
    activity: Option<ExtIdleNotificationV1>,
}

fn meaning(event: &KeyEvent) -> Option<Key> {
    match event.keysym {
        Keysym::Right | Keysym::Down | Keysym::Tab => Some(Key::Next),
        Keysym::Left | Keysym::Up | Keysym::ISO_Left_Tab => Some(Key::Back),
        Keysym::Return | Keysym::KP_Enter | Keysym::space | Keysym::Select => Some(Key::Choose),
        Keysym::Escape | Keysym::XF86_Back | Keysym::Cancel => Some(Key::Refuse),
        _ if matches!(event.raw_code, KEY_OK | KEY_SELECT) => Some(Key::Choose),
        _ => None,
    }
}

impl KeyboardHandler for Kiosk {
    // Keys that were down already are not for us.
    fn enter(
        &mut self,
        _: &Connection,
        _: &QueueHandle<Self>,
        _: &WlKeyboard,
        _: &WlSurface,
        _: u32,
        _: &[u32],
        _: &[Keysym],
    ) {
    }
    fn leave(
        &mut self,
        _: &Connection,
        _: &QueueHandle<Self>,
        _: &WlKeyboard,
        _: &WlSurface,
        _: u32,
    ) {
    }

    fn press_key(
        &mut self,
        _: &Connection,
        _: &QueueHandle<Self>,
        _: &WlKeyboard,
        _: u32,
        event: KeyEvent,
    ) {
        self.send(StageEvent::Input);
        if let Some(key) = meaning(&event) {
            self.prompt_key(key);
        }
    }

    fn repeat_key(
        &mut self,
        _: &Connection,
        _: &QueueHandle<Self>,
        _: &WlKeyboard,
        _: u32,
        _: KeyEvent,
    ) {
    }
    fn release_key(
        &mut self,
        _: &Connection,
        _: &QueueHandle<Self>,
        _: &WlKeyboard,
        _: u32,
        _: KeyEvent,
    ) {
    }
    fn update_modifiers(
        &mut self,
        _: &Connection,
        _: &QueueHandle<Self>,
        _: &WlKeyboard,
        _: u32,
        _: Modifiers,
        _: RawModifiers,
        _: u32,
    ) {
    }
}

impl PointerHandler for Kiosk {
    fn pointer_frame(
        &mut self,
        _: &Connection,
        _: &QueueHandle<Self>,
        pointer: &WlPointer,
        events: &[PointerEvent],
    ) {
        for event in events {
            let on_prompt = event.surface == self.approval.surface;
            match event.kind {
                PointerEventKind::Enter { serial } => {
                    pointer.set_cursor(serial, None, 0, 0);
                    if on_prompt {
                        self.prompt_pointed_at(event.position);
                    }
                }
                PointerEventKind::Motion { .. } if on_prompt => {
                    self.prompt_pointed_at(event.position)
                }
                PointerEventKind::Press { .. } => {
                    self.send(StageEvent::Input);
                    if on_prompt {
                        self.prompt_touched(event.position);
                    }
                }
                _ => {}
            }
        }
    }
}

impl TouchHandler for Kiosk {
    fn down(
        &mut self,
        _: &Connection,
        _: &QueueHandle<Self>,
        _: &WlTouch,
        _: u32,
        _: u32,
        surface: WlSurface,
        _: i32,
        position: (f64, f64),
    ) {
        self.send(StageEvent::Input);
        if surface == self.approval.surface {
            self.prompt_touched(position);
        }
    }

    fn up(&mut self, _: &Connection, _: &QueueHandle<Self>, _: &WlTouch, _: u32, _: u32, _: i32) {}
    fn motion(
        &mut self,
        _: &Connection,
        _: &QueueHandle<Self>,
        _: &WlTouch,
        _: u32,
        _: i32,
        _: (f64, f64),
    ) {
    }
    fn shape(
        &mut self,
        _: &Connection,
        _: &QueueHandle<Self>,
        _: &WlTouch,
        _: i32,
        _: f64,
        _: f64,
    ) {
    }
    fn orientation(&mut self, _: &Connection, _: &QueueHandle<Self>, _: &WlTouch, _: i32, _: f64) {}
    fn cancel(&mut self, _: &Connection, _: &QueueHandle<Self>, _: &WlTouch) {}
}

impl SeatHandler for Kiosk {
    fn seat_state(&mut self) -> &mut SeatState {
        &mut self.seats
    }

    fn new_seat(&mut self, _: &Connection, _: &QueueHandle<Self>, _: WlSeat) {}

    fn new_capability(
        &mut self,
        _: &Connection,
        queue: &QueueHandle<Self>,
        seat: WlSeat,
        capability: Capability,
    ) {
        match capability {
            Capability::Keyboard if self.inputs.keyboard.is_none() => {
                self.inputs.keyboard = self.seats.get_keyboard(queue, &seat, None).ok()
            }
            Capability::Pointer if self.inputs.pointer.is_none() => {
                self.inputs.pointer = self.seats.get_pointer(queue, &seat).ok()
            }
            Capability::Touch if self.inputs.touch.is_none() => {
                self.inputs.touch = self.seats.get_touch(queue, &seat).ok()
            }
            _ => {}
        }
        if self.inputs.activity.is_none()
            && let Some(idle) = &self.globals.idle
        {
            self.inputs.activity =
                Some(idle.get_idle_notification(PAUSE_MS, &seat, queue, Activity));
        }
    }

    fn remove_capability(
        &mut self,
        _: &Connection,
        _: &QueueHandle<Self>,
        _: WlSeat,
        capability: Capability,
    ) {
        match capability {
            Capability::Keyboard => {
                if let Some(keyboard) = self.inputs.keyboard.take() {
                    keyboard.release();
                }
            }
            Capability::Pointer => {
                if let Some(pointer) = self.inputs.pointer.take() {
                    pointer.release();
                }
            }
            Capability::Touch => {
                if let Some(touch) = self.inputs.touch.take() {
                    touch.release();
                }
            }
            _ => {}
        }
    }

    fn remove_seat(&mut self, _: &Connection, _: &QueueHandle<Self>, _: WlSeat) {
        self.inputs = Inputs::default();
    }
}

struct Activity;

impl Dispatch2<ExtIdleNotificationV1, Kiosk> for Activity {
    fn event(
        &self,
        kiosk: &mut Kiosk,
        _: &ExtIdleNotificationV1,
        event: <ExtIdleNotificationV1 as Proxy>::Event,
        _: &Connection,
        _: &QueueHandle<Kiosk>,
    ) {
        if matches!(event, ext_idle_notification_v1::Event::Resumed) {
            kiosk.send(StageEvent::Input);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_remote_and_a_keyboard_mean_the_same() {
        let key = |keysym, raw_code| {
            meaning(&KeyEvent {
                time: 0,
                raw_code,
                keysym,
                utf8: None,
            })
        };
        assert_eq!(key(Keysym::Right, 106), Some(Key::Next));
        assert_eq!(key(Keysym::Up, 103), Some(Key::Back));
        assert_eq!(key(Keysym::Return, 28), Some(Key::Choose));
        assert_eq!(key(Keysym::NoSymbol, KEY_OK), Some(Key::Choose));
        assert_eq!(key(Keysym::XF86_Back, 158), Some(Key::Refuse));
        assert_eq!(key(Keysym::a, 30), None);
    }
}
