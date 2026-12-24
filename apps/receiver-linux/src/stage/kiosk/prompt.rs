//! The approval prompt while it is up: how it comes in, which button has the
//! focus, how much time is left, and the answer.

use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use resvg::tiny_skia::Pixmap;

use super::Kiosk;
use super::curtain::ease_out;
use super::draw::Rect;
use super::panels::{ANSWERS, Approval, View};
use crate::stage::{Ask, Prompt, StageEvent};

const RISE: Duration = Duration::from_millis(260);
const FADE: Duration = Duration::from_millis(140);
/// The dot at the head of the time moves by a pixel or two with each of these.
const TICK: Duration = Duration::from_millis(100);
/// A key that was on its way to something else must not let anyone in.
const TOO_SOON: Duration = Duration::from_millis(500);

pub(super) struct OpenPrompt {
    prompt: Prompt,
    input: bool,
    view: View,
    card: Approval,
    picture: Pixmap,
    focus: usize,
    since: Instant,
    /// All the time there was when it came up, in milliseconds.
    total: u64,
    moving: bool,
    /// The latest picture is up and has faded in, so only its place still changes.
    opaque: bool,
    next_tick: Instant,
    answered: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Key {
    Next,
    Back,
    Choose,
    Refuse,
}

impl OpenPrompt {
    pub fn is_moving(&self) -> bool {
        self.moving
    }

    pub fn next_tick(&self) -> Instant {
        self.next_tick
    }

    fn left(&self) -> f32 {
        self.prompt.expires_at.saturating_sub(unix_now()) as f32 / self.total as f32
    }

    fn has_buttons(&self) -> bool {
        self.prompt.ask == Ask::Buttons
    }
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_millis() as u64)
}

impl Kiosk {
    pub(super) fn refresh_prompt(&mut self, theirs: bool, now: Instant) {
        let Some(wanted) = self.overlay.approval.clone().filter(|_| theirs) else {
            self.prompt = None;
            self.approval.hide();
            return;
        };
        let input = self.overlay.input;
        let same = self
            .prompt
            .as_ref()
            .filter(|open| open.prompt.id == wanted.id);
        if same.is_some_and(|open| {
            open.prompt == wanted
                && open.input == input
                && open.view == self.view
                && self.approval.is_mapped()
        }) || !self.approval.can_show()
        {
            return;
        }
        let card = match Approval::new(&mut self.painter, &wanted, input, self.view) {
            Ok(card) => card,
            Err(error) => return tracing::error!(%error, "could not draw the prompt"),
        };
        // The same person again: only the words changed, so it stays where it is.
        let (focus, since, total, moving, answered) =
            match same.filter(|open| open.prompt.ask == wanted.ask) {
                Some(open) => (
                    open.focus,
                    open.since,
                    open.total,
                    open.moving,
                    open.answered,
                ),
                None => (
                    0,
                    now,
                    wanted.expires_at.saturating_sub(unix_now()).max(1),
                    true,
                    false,
                ),
            };
        let left = wanted.expires_at.saturating_sub(unix_now()) as f32 / total as f32;
        let picture = match card.picture(&mut self.painter, focus, left) {
            Ok(picture) => picture,
            Err(error) => return tracing::error!(%error, "could not draw the prompt"),
        };
        let buttons = wanted.ask == Ask::Buttons;
        let area: Option<Rect> = buttons.then(|| card.card());
        self.set_touchable(&self.approval.surface, area);
        self.approval.set_keys(buttons);
        self.approval.set_place(card.place);
        self.prompt = Some(OpenPrompt {
            prompt: wanted,
            input,
            view: self.view,
            card,
            picture,
            focus,
            since,
            total,
            moving,
            opaque: false,
            next_tick: now + TICK,
            answered,
        });
        self.frame = true;
        if moving {
            self.animate_prompt(now);
        } else {
            self.show_prompt(1.0, None);
        }
    }

    fn show_prompt(&mut self, opacity: f32, changed: Option<(i32, i32, i32, i32)>) {
        let Some(open) = &self.prompt else { return };
        if let Err(error) = self.approval.show(
            &self.globals.shm,
            &open.picture,
            open.view.scale,
            opacity,
            changed,
        ) {
            tracing::error!(%error, "could not show the prompt");
        }
    }

    /// Rises from below while it fades in.
    pub(super) fn animate_prompt(&mut self, now: Instant) {
        let Some(open) = self.prompt.as_mut().filter(|open| open.moving) else {
            return;
        };
        let along =
            |length: Duration| ((now - open.since).as_secs_f32() / length.as_secs_f32()).min(1.0);
        let (risen, opacity) = (ease_out(along(RISE)), along(FADE));
        open.moving = along(RISE) < 1.0;
        let mut margin = open.card.place.margin;
        margin[2] -= (open.card.rise() * (1.0 - risen)).round() as i32;
        let draw = !open.opaque;
        open.opaque = opacity >= 1.0;
        self.approval.set_margin(margin);
        self.approval.ask_for_frame();
        if draw {
            self.show_prompt(opacity, None);
        } else {
            self.approval.surface.commit();
        }
    }

    pub(super) fn tick_prompt(&mut self, now: Instant) {
        let Some(open) = self.prompt.as_mut().filter(|open| open.next_tick <= now) else {
            return;
        };
        open.next_tick = now + TICK;
        if open.moving {
            return;
        }
        let left = open.left();
        let changed = open.card.draw_time(&mut open.picture, left);
        self.show_prompt(1.0, Some(changed));
    }

    pub(super) fn prompt_key(&mut self, key: Key) {
        let Some(open) = self.prompt.as_ref().filter(|open| open.has_buttons()) else {
            return;
        };
        let count = ANSWERS.len();
        match key {
            Key::Next => self.focus_on((open.focus + 1) % count),
            Key::Back => self.focus_on((open.focus + count - 1) % count),
            Key::Choose => self.answer(open.focus),
            Key::Refuse => self.answer(count - 1),
        }
    }

    pub(super) fn prompt_touched(&mut self, at: (f64, f64)) {
        if let Some(button) = self
            .prompt
            .as_ref()
            .and_then(|open| open.card.button_at(at))
        {
            self.focus_on(button);
            self.answer(button);
        }
    }

    /// The pointer is hidden, so the button under it shows where it is.
    pub(super) fn prompt_pointed_at(&mut self, at: (f64, f64)) {
        if let Some(button) = self
            .prompt
            .as_ref()
            .and_then(|open| open.card.button_at(at))
        {
            self.focus_on(button);
        }
    }

    fn focus_on(&mut self, button: usize) {
        let Some(open) = self.prompt.as_mut().filter(|open| open.focus != button) else {
            return;
        };
        open.focus = button;
        let left = open.left();
        match open.card.picture(&mut self.painter, button, left) {
            Ok(picture) => open.picture = picture,
            Err(error) => return tracing::error!(%error, "could not draw the prompt"),
        }
        open.opaque = false;
        if !open.moving {
            self.show_prompt(1.0, None);
        }
    }

    fn answer(&mut self, button: usize) {
        let Some(open) = &mut self.prompt else { return };
        if open.answered || open.since.elapsed() < TOO_SOON {
            return;
        }
        open.answered = true;
        let (_, allow, remember) = ANSWERS[button];
        let id = open.prompt.id.clone();
        self.send(StageEvent::Answer {
            id,
            allow,
            remember,
        });
    }
}
