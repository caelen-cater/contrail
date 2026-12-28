//! What the overlay shows and how it is laid out. The page draws the same parts
//! for the receivers that have it on top (ui/lib/shared.css), and the two have to
//! look like one: every measure here is one of that stylesheet's, in hundredths of
//! the display's short side, and the words are those of ui/lib/runtime.js.

use resvg::tiny_skia::Pixmap;

use super::draw::{Font, Ink, PLATE, Painter, Rect, Sheet, share};
use super::layer::{Edge, Place};
use crate::config::{Corner, Size};
use crate::stage::{Ask, CornerCode, Notice, Prompt};

/// The room between the letters of a code, as a share of their size.
const CODE_SPACING: f32 = 0.03;
/// The room between the capitals of a label. The page has `.1em` in a cut that is
/// spaced for small type. Ours is spaced for names, and needs a little more.
const LABEL_SPACING: f32 = 0.12;
/// The light modules a QR code has around it, on its plate.
const QUIET: usize = 2;
/// `.code-dash`, in shares of the size of the letters: the room before it, how long
/// the trail is, how thick at its head, how wide the dot, and the room it takes in all.
const DASH: [f32; 5] = [0.1, 0.47, 0.105, 0.235, 0.87];

fn ink() -> Ink {
    Ink::of("text-on-ink")
}

/// `--glass-soft`: words that explain.
fn soft() -> Ink {
    ink().faded(0.72)
}

fn signal() -> Ink {
    Ink::of("signal")
}

/// How high a line of words of `size` is, where CSS says `line-height: times`. The
/// WebKit that draws the page gives a line whole pixels and drops the rest, which
/// adds up to four pixels over the lines of a prompt.
fn line_of(size: f32, times: f32) -> f32 {
    (times * size).floor()
}

/// The display, in logical pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct View {
    pub width: u32,
    pub height: u32,
    /// Real pixels per logical one.
    pub scale: u32,
}

impl View {
    /// What CSS calls `vmin`.
    fn unit(self) -> f32 {
        self.width.min(self.height) as f32 / 100.0
    }

    /// One pixel of the display.
    fn pixel(self) -> f32 {
        1.0 / self.scale as f32
    }

    /// The nearest place that is on a pixel of the display.
    fn on_pixel(self, length: f32) -> f32 {
        (length * self.scale as f32).round() / self.scale as f32
    }
}

pub(super) struct Panel {
    pub picture: Pixmap,
    pub place: Place,
}

/// The size of a surface around a card, with room for its shadow, but not beyond
/// the edge of the display.
#[derive(Clone, Copy)]
struct Frame {
    top: f32,
    right: f32,
    bottom: f32,
    left: f32,
}

impl Frame {
    /// The shadow of glass is `0 1.6vmin 5vmin`.
    fn around(unit: f32, free: Self) -> Self {
        let (drop, blur) = (1.6 * unit, 5.0 * unit);
        Self {
            top: (blur - drop).clamp(1.0, free.top.max(1.0)).floor(),
            right: blur.min(free.right).floor(),
            bottom: (blur + drop).min(free.bottom).floor(),
            left: blur.min(free.left).floor(),
        }
    }

    fn size(self, card: Rect) -> (u32, u32) {
        (
            (self.left + card.width + self.right).ceil() as u32,
            (self.top + card.height + self.bottom).ceil() as u32,
        )
    }
}

/// A code as the whole product sets one: wide capitals, and between its groups a
/// short trail with a dot at its head, where a registration has its dash.
struct Code<'a> {
    groups: &'a [String; 2],
    size: f32,
    /// Where the second group starts.
    second: f32,
    width: f32,
}

impl<'a> Code<'a> {
    /// At `size`, or smaller when it would not fit into `room`.
    fn fitted(painter: &mut Painter, groups: &'a [String; 2], size: f32, room: f32) -> Self {
        let mut measure = |size: f32| {
            let spacing = CODE_SPACING * size;
            let second =
                painter.measure_spaced(&groups[0], Font::Code, size, spacing) + DASH[4] * size;
            let width =
                second + painter.measure_spaced(&groups[1], Font::Code, size, spacing) - spacing;
            (second, width)
        };
        let (_, width) = measure(size);
        let size = size * (room / width).min(1.0);
        let (second, width) = measure(size);
        Self {
            groups,
            size,
            second,
            width,
        }
    }

    /// How high its line is: as high as its letters are large.
    fn line(&self) -> f32 {
        line_of(self.size, 1.0)
    }

    /// `top` is the top of its line.
    fn draw(&self, sheet: &mut Sheet, (x, top): (f32, f32), ink: Ink) {
        let (size, spacing, line) = (self.size, CODE_SPACING * self.size, self.line());
        let [first, second] = self.groups;
        sheet.text(first, Font::Code, size, (x, top), line, ink, spacing);
        // The trail runs through the middle of the capitals.
        let [before, trail, thick, dot, all] = DASH.map(|share| share * size);
        let from = x + self.second - all + before;
        let middle = top + Font::baseline(size, line) - Font::CAPITAL * size / 2.0;
        sheet.trail((from, middle), trail, thick, ink);
        sheet.disc((from + 0.6 * size - dot / 2.0, middle), dot / 2.0, signal());
        let x = x + self.second;
        sheet.text(second, Font::Code, size, (x, top), line, ink, spacing);
    }
}

/// How wide the plate of a QR code of so many modules is: about `9.5em`, with whole
/// pixels for every module, because a code this small has none to lose. That makes
/// five to a module on a display of 1080 lines, and three on one of 720.
fn plate_side(modules: usize, em: f32) -> f32 {
    let modules = (modules + 2 * QUIET) as f32;
    (9.5 * em / modules).round().max(2.0) * modules
}

/// `#corner`: the code in a corner, over someone else's page or a cast.
pub(super) fn corner(
    painter: &mut Painter,
    code: &CornerCode,
    view: View,
) -> anyhow::Result<Panel> {
    let unit = view.unit();
    let em = unit
        * match code.size {
            Size::Small => 1.6,
            Size::Medium => 2.0,
            Size::Large => 2.8,
        };
    let margin = 4.0 * unit;
    let (pad, right) = (0.8 * em, 1.7 * em);
    let plate = code.qr.as_ref().map(|rows| plate_side(rows.len(), em));
    let before_words = pad + plate.map_or(0.85 * em, |side| side + 1.3 * em);
    // `.corner-code` and `.corner-site`: how large, and the room above and below the
    // code, which CSS counts in the size of the code itself.
    let code_size = 2.4 * em;
    let (code_above, code_below) = (0.36 * code_size, 0.28 * code_size);
    let (site_size, site_line) = (1.6 * em, line_of(1.6 * em, 1.15));

    let title = "Share your screen".to_uppercase();
    let (title_size, title_line) = (0.98 * em, line_of(0.98 * em, 1.2));
    let title_spacing = LABEL_SPACING * title_size;
    let mut words =
        painter.measure_spaced(&title, Font::Wide, title_size, title_spacing) - title_spacing;
    // What the display leaves for the words. A code that is longer is set smaller,
    // and an address that is longer takes another line.
    let room = (view.width as f32 - 2.0 * margin - before_words - right).max(words);
    let typed = code
        .code
        .as_ref()
        .map(|groups| Code::fitted(painter, groups, code_size, room));
    let site = code.site.as_ref().map_or_else(Vec::new, |site| {
        painter.wrap(site, Font::Wide, site_size, room)
    });
    let mut height = title_line + site.len() as f32 * site_line;
    if let Some(typed) = &typed {
        words = words.max(typed.width);
        height += code_above + typed.line() + code_below;
    }
    for line in &site {
        words = words.max(painter.measure(line, Font::Wide, site_size));
    }
    let inner = plate.unwrap_or(0.0).max(height);

    let far = f32::MAX;
    let (left_edge, top_edge) = match code.corner {
        Corner::TopLeft => (true, true),
        Corner::TopRight => (false, true),
        Corner::BottomLeft => (true, false),
        Corner::BottomRight => (false, false),
    };
    let free = |near: bool| if near { margin } else { far };
    let frame = Frame::around(
        unit,
        Frame {
            top: free(top_edge),
            right: free(!left_edge),
            bottom: free(!top_edge),
            left: free(left_edge),
        },
    );

    let card = Rect::new(
        frame.left,
        frame.top,
        (before_words + words + right).ceil(),
        (inner + 2.0 * pad).ceil(),
    );
    let mut sheet = Sheet::default();
    sheet.glass(card, 1.9 * em, unit, view.pixel());
    if let (Some(rows), Some(side)) = (&code.qr, plate) {
        let area = Rect::new(
            view.on_pixel(card.x + pad),
            view.on_pixel(card.y + (card.height - side) / 2.0),
            side,
            side,
        );
        sheet.rect(area, 0.7 * em, PLATE);
        sheet.qr(rows, QUIET, area, Ink::of("ink"));
    }
    let x = card.x + before_words;
    let mut y = card.y + (card.height - height) / 2.0;
    sheet.text(
        &title,
        Font::Wide,
        title_size,
        (x, y),
        title_line,
        soft(),
        title_spacing,
    );
    y += title_line;
    if let Some(typed) = &typed {
        typed.draw(&mut sheet, (x, y + code_above), ink());
        y += code_above + typed.line() + code_below;
    }
    for line in &site {
        sheet.text(line, Font::Wide, site_size, (x, y), site_line, ink(), 0.0);
        y += site_line;
    }

    let (width, height) = frame.size(card);
    let picture = painter.draw(&sheet, width, height, view.scale)?;
    let gap = |inside: f32| (margin - inside).round() as i32;
    let place = Place {
        edges: [
            if top_edge { Edge::Top } else { Edge::Bottom },
            if left_edge { Edge::Left } else { Edge::Right },
        ],
        width,
        height,
        margin: [
            gap(frame.top),
            gap(frame.right),
            gap(frame.bottom),
            gap(frame.left),
        ],
    };
    Ok(Panel { picture, place })
}

/// A notice longer than this many characters is set smaller, so that it stays a line or two.
const LONG_NOTICE: usize = 64;
/// The light in front of a problem and the mark on it. Red words would not carry on dark glass.
const ALARM: (Ink, Ink) = (Ink("#ff7a5c", 1.0), Ink("#2b0a04", 1.0));

/// `#notice`: a line at the top of the display, or at its `foot`.
pub(super) fn notice(
    painter: &mut Painter,
    notice: &Notice,
    foot: bool,
    view: View,
) -> anyhow::Result<Panel> {
    let unit = view.unit();
    let long = notice.text.chars().count() > LONG_NOTICE;
    let size = if long { 3.5 } else { 4.2 } * unit;
    let line = line_of(size, 1.22);
    let (above, right, below, left) = (1.9 * unit, 3.8 * unit, 2.0 * unit, 2.4 * unit);
    let gap = 1.8 * unit;
    // A small light says that it is news. A problem has a larger one, with a mark on
    // it: `1.5em` at `.78em`. Either has this much room.
    let light = if notice.problem { 1.17 } else { 0.92 } * size;
    let most = (150.0 * unit).min(0.88 * view.width as f32);
    let lines = painter.pretty(
        &notice.text,
        Font::Medium,
        size,
        most - left - light - gap - right,
    );
    let widest = lines
        .iter()
        .map(|line| painter.measure(line, Font::Medium, size))
        .fold(0.0, f32::max);
    let edge = share("space", "tv-edge") * unit;
    let far = f32::MAX;
    let frame = Frame::around(
        unit,
        Frame {
            top: if foot { far } else { edge },
            right: far,
            bottom: if foot { edge } else { far },
            left: far,
        },
    );
    let card = Rect::new(
        frame.left,
        frame.top,
        (left + light + gap + widest + right).ceil(),
        (above + lines.len() as f32 * line + below).ceil(),
    );
    let mut sheet = Sheet::default();
    sheet.glass(card, 3.6 * unit, unit, view.pixel());
    let middle = card.y + above + lines.len() as f32 * line / 2.0;
    if notice.problem {
        let (glow, sign) = ALARM;
        let (radius, at) = (light / 2.0, card.x + left + light / 2.0);
        sheet.disc((at, middle), radius, glow);
        let stem = 0.26 * radius;
        sheet.rect(
            Rect::new(at - stem / 2.0, middle - 0.56 * radius, stem, 0.7 * radius),
            stem,
            sign,
        );
        sheet.disc((at, middle + 0.44 * radius), 0.15 * radius, sign);
    } else {
        let at = card.x + left + 0.54 * size;
        sheet.disc((at, middle), 0.18 * size, Ink::of("sky"));
    }
    let x = card.x + left + light + gap;
    for (index, words) in lines.iter().enumerate() {
        sheet.text(
            words,
            Font::Medium,
            size,
            (x, card.y + above + index as f32 * line),
            line,
            ink(),
            0.0,
        );
    }
    let (width, height) = frame.size(card);
    let picture = painter.draw(&sheet, width, height, view.scale)?;
    let place = if foot {
        Place {
            edges: [Edge::Bottom; 2],
            width,
            height,
            margin: [0, 0, (edge - frame.bottom).round() as i32, 0],
        }
    } else {
        Place {
            edges: [Edge::Top; 2],
            width,
            height,
            margin: [(edge - frame.top).round() as i32, 0, 0, 0],
        }
    };
    Ok(Panel { picture, place })
}

/// `.curtain-label`: who is about to share, in the middle of the black, under the
/// same trail and dot that a code has between its groups.
pub(super) fn label(painter: &mut Painter, by: &str, view: View) -> anyhow::Result<Panel> {
    let unit = view.unit();
    let size = 6.0 * unit;
    let line = line_of(size, 1.16);
    let above = 5.6 * unit;
    let lines = painter.clamp(by, Font::Wide, size, view.width as f32 * 0.82, 2);
    let widths: Vec<_> = lines
        .iter()
        .map(|line| painter.measure(line, Font::Wide, size))
        .collect();
    // The trail starts 5.2 to the left of the middle and its dot ends 4.5 to the right of it.
    let widest = widths
        .iter()
        .copied()
        .fold(10.4 * unit + 2.0, f32::max)
        .ceil();
    let middle = widest / 2.0;
    let mut sheet = Sheet::default();
    sheet.trail(
        (middle - 5.2 * unit, 1.6 * unit),
        8.6 * unit,
        0.6 * unit,
        soft(),
    );
    sheet.disc((middle + 3.85 * unit, 1.6 * unit), 0.65 * unit, signal());
    for (index, (words, width)) in lines.iter().zip(&widths).enumerate() {
        sheet.text(
            words,
            Font::Wide,
            size,
            (middle - width / 2.0, above + index as f32 * line),
            line,
            ink(),
            0.0,
        );
    }
    let (width, height) = (
        widest as u32,
        (above + lines.len().max(1) as f32 * line).ceil() as u32,
    );
    let picture = painter.draw(&sheet, width, height, view.scale)?;
    Ok(Panel {
        picture,
        place: Place {
            edges: [Edge::None; 2],
            width,
            height,
            margin: [0; 4],
        },
    })
}

/// The answers, in the order of the buttons: text, allow, remember.
pub(super) const ANSWERS: [(&str, bool, bool); 3] = [
    ("Allow", true, true),
    ("Just this once", true, false),
    ("Don’t allow", false, false),
];

/// `.approval-time`: how long there is to answer, as a trail that gets shorter, with
/// the dot at its head. In real pixels, from the top left of the picture.
struct Time {
    x: usize,
    y: usize,
    width: usize,
    /// As high as the dot is wide.
    height: usize,
    /// How thick the trail is.
    trail: f32,
}

/// `.approval-card`: the approval prompt. The part that stays the same is drawn
/// once. The buttons and the time go on top of a copy, which is cheap enough to do
/// on every key press.
pub(super) struct Approval {
    base: Pixmap,
    time: Time,
    buttons: Vec<Rect>,
    unit: f32,
    scale: u32,
    card: Rect,
    pub place: Place,
}

impl Approval {
    pub fn new(
        painter: &mut Painter,
        prompt: &Prompt,
        input: bool,
        view: View,
    ) -> anyhow::Result<Self> {
        let unit = view.unit();
        let edge = share("space", "tv-edge") * unit;
        let (above, pad) = (4.4 * unit, 5.6 * unit);
        let (kicker_size, name_size, wants_size) = (2.3 * unit, 6.8 * unit, 4.6 * unit);
        let (kicker_line, name_line, wants_line) = (
            line_of(kicker_size, 1.2),
            line_of(name_size, 1.1),
            line_of(wants_size, 1.2),
        );
        let kicker_spacing = LABEL_SPACING * kicker_size;
        let number_size = 22.0 * unit;
        let number_spacing = CODE_SPACING * number_size;
        // `line-height: .8` leaves the digits what they need and no more.
        let number_line = line_of(number_size, 0.8);
        let number = match &prompt.ask {
            Ask::Number(number) => Some(number),
            Ask::Buttons => None,
        };
        let (help_size, help_gap) = if number.is_some() {
            (3.8 * unit, 2.2 * unit)
        } else {
            (3.4 * unit, 2.6 * unit)
        };
        let help_line = line_of(help_size, 1.25);

        let kicker = match prompt.waiting {
            0 => "Someone new".to_owned(),
            more => format!("Someone new, and {more} more waiting"),
        }
        .to_uppercase();
        let wants = "wants to share here";
        let help = match number {
            Some(_) => format!("Type this number on {} to let it in.", prompt.name),
            None if !input => "Use a remote or a keyboard to answer.".to_owned(),
            None => String::new(),
        };

        // As wide as what is in it, between a least and a most: `width: fit-content`.
        let room = view.width as f32 - 2.0 * edge;
        let (least, most) = ((104.0 * unit).min(room), (128.0 * unit).min(room));
        let number_width = number.map_or(0.0, |number| {
            painter.measure_spaced(number, Font::Code, number_size, number_spacing) - number_spacing
        });
        // The number stands beside the words, so that the card is no taller than the
        // one with buttons. A display that stands on end has no room for that.
        let beside = number.is_some() && view.width >= view.height;
        let taken = if beside {
            number_width + 6.0 * unit
        } else {
            0.0
        };
        let answers = ANSWERS.map(|(words, ..)| {
            painter.measure(words, Font::Medium, BUTTON.0 * unit) + 2.0 * BUTTON.2 * unit
        });
        let mut natural = [
            painter.measure_spaced(&kicker, Font::Wide, kicker_size, kicker_spacing),
            painter.measure(&prompt.name, Font::Wide, name_size),
            painter.measure(wants, Font::Regular, wants_size),
            painter.measure(&help, Font::Regular, help_size),
        ]
        .into_iter()
        .fold(0.0, f32::max);
        if number.is_none() {
            natural = natural.max(answers.iter().sum::<f32>() + 2.0 * BUTTON.3 * unit);
        } else if !beside {
            natural = natural.max(number_width);
        }
        let width = (natural + taken + 2.0 * pad).ceil().clamp(least, most);
        let inner = width - 2.0 * pad;
        let column = inner - taken;

        let name = painter.clamp(&prompt.name, Font::Wide, name_size, column, 2);
        let help = if number.is_some() {
            painter.balance(&help, Font::Regular, help_size, column)
        } else {
            painter.wrap(&help, Font::Regular, help_size, column)
        };

        // Laid out from the top of the card first, because its height sets where it goes.
        let mut y = above;
        let kicker_at = y;
        y += kicker_line + 1.5 * unit;
        let name_at = y;
        y += name.len() as f32 * name_line + 0.5 * unit;
        let wants_at = y;
        y += wants_line;
        let mut buttons = Vec::new();
        let mut number_at = y + 4.0 * unit;
        match number {
            Some(_) if beside => {}
            Some(_) => y = number_at + number_line + unit,
            None => {
                y += 3.6 * unit;
                let height = line_of(BUTTON.0 * unit, 1.2) + BUTTON.1 * unit;
                let mut x = 0.0;
                for width in answers {
                    if x > 0.0 && x + width > inner {
                        x = 0.0;
                        y += height + BUTTON.3 * unit;
                    }
                    buttons.push(Rect::new(pad + x, y, width, height));
                    x += width + BUTTON.3 * unit;
                }
                y += height;
            }
        }
        let help_at = y + help_gap;
        if !help.is_empty() {
            y = help_at + help.len() as f32 * help_line;
        }
        if beside {
            // In the middle of the words, however many lines they take.
            y = y.max(above + number_line);
            number_at = (above + y - number_line) / 2.0;
        }
        let time_height = view.on_pixel(1.3 * unit).max(view.pixel());
        let time_at = view.on_pixel(y + 3.6 * unit);
        let height = (time_at + time_height + 3.2 * unit).ceil();

        let free = (view.width as f32 - width) / 2.0;
        let frame = Frame::around(
            unit,
            Frame {
                top: view.height as f32 - edge - height,
                right: free,
                bottom: edge,
                left: free,
            },
        );
        let card = Rect::new(frame.left, frame.top, width, height);

        let mut sheet = Sheet::default();
        sheet.glass(card, 4.4 * unit, unit, view.pixel());
        let x = card.x + pad;
        sheet.text(
            &kicker,
            Font::Wide,
            kicker_size,
            (x, card.y + kicker_at),
            kicker_line,
            soft(),
            kicker_spacing,
        );
        for (index, line) in name.iter().enumerate() {
            let top = card.y + name_at + index as f32 * name_line;
            sheet.text(line, Font::Wide, name_size, (x, top), name_line, ink(), 0.0);
        }
        sheet.text(
            wants,
            Font::Regular,
            wants_size,
            (x, card.y + wants_at),
            wants_line,
            ink().faded(0.88),
            0.0,
        );
        if let Some(number) = number {
            let from = if beside {
                card.x + width - pad - number_width
            } else {
                x
            };
            sheet.text(
                number,
                Font::Code,
                number_size,
                (from, card.y + number_at),
                number_line,
                ink(),
                number_spacing,
            );
        }
        for (index, line) in help.iter().enumerate() {
            sheet.text(
                line,
                Font::Regular,
                help_size,
                (x, card.y + help_at + index as f32 * help_line),
                help_line,
                soft(),
                0.0,
            );
        }
        // What the trail runs out along.
        let hair = (0.2 * unit).max(view.pixel());
        let time = Rect::new(
            view.on_pixel(x),
            card.y + time_at,
            inner.floor(),
            time_height,
        );
        sheet.rect(
            Rect::new(
                time.x,
                view.on_pixel(time.y + (time.height - hair) / 2.0),
                time.width,
                hair,
            ),
            hair,
            ink().faded(0.14),
        );

        let scale = view.scale;
        let (surface_width, surface_height) = frame.size(card);
        let base = painter.draw(&sheet, surface_width, surface_height, scale)?;
        let pixels = |length: f32| (length * scale as f32).round() as usize;
        let time = Time {
            x: pixels(time.x),
            y: pixels(time.y),
            width: pixels(time.width),
            height: pixels(time.height),
            trail: 0.36 * unit * scale as f32,
        };
        anyhow::ensure!(
            time.width > 2 * time.height
                && (time.y + time.height) * base.width() as usize * 4 <= base.data().len(),
            "the display is too small for the prompt"
        );

        let place = Place {
            edges: [Edge::Bottom; 2],
            width: surface_width,
            height: surface_height,
            margin: [0, 0, (edge - frame.bottom).round() as i32, 0],
        };
        let buttons = buttons
            .into_iter()
            .map(|button| Rect {
                x: button.x + card.x,
                y: button.y + card.y,
                ..button
            })
            .collect();
        Ok(Self {
            base,
            time,
            buttons,
            unit,
            scale,
            card,
            place,
        })
    }

    /// How far below its place it starts from when it comes in.
    pub fn rise(&self) -> f32 {
        self.card.height * 0.4
    }

    pub fn card(&self) -> Rect {
        self.card
    }

    pub fn button_at(&self, point: (f64, f64)) -> Option<usize> {
        self.buttons
            .iter()
            .position(|button| button.contains(point))
    }

    /// `left` is the share of the time that is left.
    pub fn picture(
        &self,
        painter: &mut Painter,
        focus: usize,
        left: f32,
    ) -> anyhow::Result<Pixmap> {
        let mut picture = self.base.clone();
        if !self.buttons.is_empty() {
            let mut sheet = Sheet::default();
            let unit = self.unit;
            let (size, _, side, _) = BUTTON;
            let round = f32::MAX;
            for (index, (area, (words, ..))) in self.buttons.iter().zip(ANSWERS).enumerate() {
                let (first, chosen) = (index == 0, index == focus);
                if first {
                    sheet.rect(*area, round, signal());
                } else {
                    let lit = if chosen { 0.2 } else { 0.1 };
                    sheet.rect(*area, round, Ink::of("white").faded(lit));
                    let hair = 0.14 * unit;
                    sheet.outline(
                        area.grown(-hair / 2.0),
                        round,
                        hair,
                        Ink::of("white").faded(0.14),
                    );
                }
                if chosen {
                    // `outline: .5vmin solid` with `outline-offset: .55vmin`.
                    sheet.outline(area.grown(0.8 * unit), round, 0.5 * unit, ink());
                }
                sheet.text(
                    words,
                    Font::Medium,
                    size * unit,
                    (area.x + side * unit, area.y + 1.5 * unit),
                    line_of(size * unit, 1.2),
                    if first {
                        Ink::of("text-on-signal")
                    } else {
                        ink()
                    },
                    0.0,
                );
            }
            painter.draw_onto(&sheet, &mut picture.as_mut(), (0.0, 0.0), self.scale)?;
        }
        self.draw_time(&mut picture, left);
        Ok(picture)
    }

    /// Moves the time of a picture that is there. Returns what changed: x, y, width, height.
    pub fn draw_time(&self, picture: &mut Pixmap, left: f32) -> (i32, i32, i32, i32) {
        let Time {
            x,
            y,
            width,
            height,
            trail,
        } = self.time;
        let stride = picture.width() as usize * 4;
        let radius = height as f32 / 2.0;
        // The dot goes from the right end to the left end, and the trail from the
        // left end to the middle of the dot.
        let head = radius + left.clamp(0.0, 1.0) * (width as f32 - height as f32);
        let length = (head - radius).max(1.0);
        let (words, dot) = (ink().parts(), signal().parts());
        for row in 0..height {
            let at = (y + row) * stride + x * 4;
            let line = at..at + width * 4;
            let target = &mut picture.data_mut()[line.clone()];
            target.copy_from_slice(&self.base.data()[line]);
            let down = row as f32 + 0.5 - radius;
            // How much of this row the trail covers, which is thinner than a row at times.
            let band = ((trail / 2.0 - down.abs() + 0.5).clamp(0.0, 1.0)).min(trail);
            for (column, pixel) in target.as_chunks_mut::<4>().0.iter_mut().enumerate() {
                let across = column as f32 + 0.5 - head;
                let on_dot = (radius - across.hypot(down) + 0.5).clamp(0.0, 1.0);
                let along = (column as f32 + 0.5 - radius) / length;
                let on_trail = if (0.0..=1.0).contains(&along) {
                    0.78 * along * band
                } else {
                    0.0
                };
                for (colour, cover) in [(words, on_trail), (dot, on_dot)] {
                    if cover > 0.0 {
                        blend(pixel, colour, cover);
                    }
                }
            }
        }
        (x as i32, y as i32, width as i32, height as i32)
    }
}

/// `.approval-buttons button`: the size of its words, the room above and below them
/// together, the room beside them, and the room between two buttons.
const BUTTON: (f32, f32, f32, f32) = (4.3, 3.1, 3.8, 2.0);

/// Puts `cover` of a colour over a pixel that has its alpha in its colours already.
fn blend(pixel: &mut [u8], colour: [f32; 3], cover: f32) {
    let under = 1.0 - cover;
    for (channel, colour) in pixel.iter_mut().zip(colour) {
        *channel = (colour * cover + f32::from(*channel) * under).round() as u8;
    }
    pixel[3] = (255.0 * cover + f32::from(pixel[3]) * under).round() as u8;
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use resvg::tiny_skia::{Color, PixmapPaint, Transform};

    use super::*;

    const VIEWS: [View; 2] = [
        View {
            width: 1280,
            height: 720,
            scale: 1,
        },
        View {
            width: 1920,
            height: 1080,
            scale: 1,
        },
    ];

    fn sample_qr() -> Vec<String> {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/ui/lib/sample-qr.json");
        let sample: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        serde_json::from_value(sample["rows"].clone()).unwrap()
    }

    fn code(corner: Corner, size: Size, typed: Option<[&str; 2]>, qr: bool) -> CornerCode {
        CornerCode {
            code: typed.map(|groups| groups.map(str::to_owned)),
            site: Some("contrail.sh".into()),
            qr: qr.then(sample_qr),
            corner,
            size,
        }
    }

    fn prompt(name: &str, ask: Ask, waiting: u32) -> Prompt {
        Prompt {
            id: "someone".into(),
            name: name.into(),
            ask,
            expires_at: 0,
            waiting,
        }
    }

    /// `1920x1080`, or `1920x1080@2` with two real pixels to a logical one.
    fn view_from(text: &str) -> View {
        let (size, scale) = text.split_once('@').unwrap_or((text, "1"));
        let (width, height) = size.split_once('x').expect("a size such as 1920x1080");
        let number = |text: &str| text.trim().parse().expect("a whole number");
        View {
            width: number(width),
            height: number(height),
            scale: number(scale),
        }
    }

    /// Where the compositor puts a surface on the display, in logical pixels.
    fn placed(place: Place, view: View) -> (i32, i32) {
        let [top, right, bottom, left] = place.margin;
        let (width, height) = (place.width as i32, place.height as i32);
        let (across, down) = (view.width as i32, view.height as i32);
        let mut at = ((across - width) / 2, (down - height) / 2);
        for edge in place.edges {
            match edge {
                Edge::Top => at.1 = top,
                Edge::Bottom => at.1 = down - height - bottom,
                Edge::Left => at.0 = left,
                Edge::Right => at.0 = across - width - right,
                Edge::None => {}
            }
        }
        at
    }

    /// The display as the compositor shows it, with the panels over `ground`.
    fn shown(view: View, mut ground: Pixmap, panels: &[Panel]) -> Pixmap {
        let scale = view.scale as i32;
        for panel in panels {
            let (x, y) = placed(panel.place, view);
            ground.draw_pixmap(
                x * scale,
                y * scale,
                panel.picture.as_ref(),
                &PixmapPaint::default(),
                Transform::identity(),
                None,
            );
        }
        ground
    }

    fn plain(view: View, [red, green, blue]: [u8; 3]) -> Pixmap {
        let mut ground = Pixmap::new(view.width * view.scale, view.height * view.scale).unwrap();
        ground.fill(Color::from_rgba8(red, green, blue, 255));
        ground
    }

    /// tests/kiosk/main.rs looks at a real display for these things. It needs programs
    /// that are seldom there, so what it looks for is looked for here as well, in the
    /// same places and with the same measure.
    #[test]
    fn the_kiosk_test_finds_what_it_looks_for() {
        const THEIRS: [u8; 3] = [240, 230, 200];
        const GREEN: [u8; 3] = [0, 255, 0];
        const SIGNAL: [u8; 3] = [20, 184, 166];
        const INK: [u8; 3] = [242, 247, 250];
        let view = VIEWS[0];
        let (across, down) = (view.width, view.height);
        let foot = down - 53;
        let parts = |display: &Pixmap, x: u32, y: u32| {
            let pixel = display.pixel(x, y).unwrap();
            [pixel.red(), pixel.green(), pixel.blue()]
        };
        let near = |pixel: [u8; 3], colour: [u8; 3]| {
            pixel.iter().zip(colour).all(|(a, b)| a.abs_diff(b) < 12)
        };
        let glass = |display: &Pixmap, x: u32, y: u32| {
            parts(display, x, y).iter().all(|channel| *channel < 70)
        };
        let has = |display: &Pixmap, colour: [u8; 3]| {
            let pixels = display.pixels().iter();
            let alike =
                pixels.filter(|pixel| near([pixel.red(), pixel.green(), pixel.blue()], colour));
            alike.count() > 1000
        };
        let mut painter = Painter::new();

        let edge = 4 * down / 100;
        for (corner_of, x, y) in [
            (Corner::TopLeft, edge, edge),
            (Corner::TopRight, across - edge, edge),
            (Corner::BottomLeft, edge, down - edge),
            (Corner::BottomRight, across - edge, down - edge),
        ] {
            let inward =
                |at: u32, middle: u32, by: u32| if at < middle { at + by } else { at - by };
            let (x, y) = (inward(x, across / 2, 5), inward(y, down / 2, 44));
            let mut widths = Vec::new();
            for size in [Size::Small, Size::Medium, Size::Large] {
                let mut wanted = code(corner_of, size, Some(["K7", "4M9X"]), false);
                let dark = |x, y| if (x * y) % 3 == 0 { '1' } else { '0' };
                wanted.qr = Some(
                    (0..37)
                        .map(|y| (0..37).map(|x| dark(x, y)).collect())
                        .collect(),
                );
                let panel = corner(&mut painter, &wanted, view).unwrap();
                let display = shown(view, plain(view, THEIRS), &[panel]);
                assert!(glass(&display, x, y), "{corner_of:?} {size:?}");
                assert!(near(parts(&display, 640, 360), THEIRS));
                let found: Vec<_> = (0..across).filter(|x| glass(&display, *x, y)).collect();
                widths.push(found[found.len() - 1] - found[0]);
            }
            assert!(
                widths.is_sorted() && widths[0] < widths[2],
                "{corner_of:?}: {widths:?}"
            );
        }

        let over_video = |panel: Panel| shown(view, plain(view, GREEN), &[panel]);
        let asked = prompt("Kim’s phone", Ask::Buttons, 0);
        let card = Approval::new(&mut painter, &asked, true, view).unwrap();
        let picture = card.picture(&mut painter, 0, 1.0).unwrap();
        let place = card.place;
        let buttons = over_video(Panel { picture, place });
        assert!(has(&buttons, SIGNAL) && glass(&buttons, 640, foot));

        let asked = prompt("Kim’s phone", Ask::Number("47".into()), 0);
        let card = Approval::new(&mut painter, &asked, true, view).unwrap();
        let picture = card.picture(&mut painter, 0, 1.0).unwrap();
        let place = card.place;
        let number = over_video(Panel { picture, place });
        assert!(!has(&number, SIGNAL) && has(&number, INK) && glass(&number, 640, foot));
        assert!(!has(&buttons, INK) || has(&buttons, SIGNAL));

        let problem = Notice {
            problem: true,
            text: "This display can’t play that format.".into(),
        };
        let told = over_video(notice(&mut painter, &problem, false, view).unwrap());
        assert!(near(parts(&told, 640, foot), GREEN) && glass(&told, 640, 47));
        assert!(
            !glass(&buttons, 640, 47),
            "nothing up there without a notice"
        );
    }

    #[test]
    fn a_long_code_stays_on_the_display() {
        let mut painter = Painter::new();
        for view in VIEWS {
            let short = code(Corner::TopLeft, Size::Large, Some(["K7", "4M9X"]), true);
            let long = CornerCode {
                code: Some(["MWNHKMXW".into(), "MWNHKMXW".into()]),
                ..short.clone()
            };
            let far = CornerCode {
                site: Some(format!("https://{}.example.org:8443", "display".repeat(24))),
                ..short.clone()
            };
            let short = corner(&mut painter, &short, view).unwrap().place;
            let long = corner(&mut painter, &long, view).unwrap().place;
            assert!(long.width > short.width && long.height == short.height);
            let far = corner(&mut painter, &far, view).unwrap().place;
            assert!(far.height > short.height, "the address takes another line");
            // Only its shadow, which is 5 wide, may leave the display on the far side.
            let shadow = 5 * view.height / 100;
            for place in [long, far] {
                let (x, _) = placed(place, view);
                assert!(
                    x >= 0 && x as u32 + place.width <= view.width + shadow,
                    "{view:?}"
                );
            }
        }
    }

    #[test]
    fn the_code_is_in_its_corner_on_whole_pixels() {
        let mut painter = Painter::new();
        let view = VIEWS[0];
        let edge = 4 * view.height as i32 / 100;
        for (corner_of, x, y) in [
            (Corner::TopLeft, edge, edge),
            (Corner::BottomRight, 1280 - edge, 720 - edge),
        ] {
            let wanted = code(corner_of, Size::Medium, Some(["K7", "4M9X"]), true);
            let panel = corner(&mut painter, &wanted, view).unwrap();
            let at = placed(panel.place, view);
            // A little way into the card from its outer corner, there is glass.
            let inward = |at: i32, middle: i32| if at < middle { at + 14 } else { at - 14 };
            let (x, y) = (inward(x, 640) - at.0, inward(y, 360) - at.1);
            let pixel = panel.picture.pixel(x as u32, y as u32).unwrap();
            assert!(pixel.alpha() > 240, "{corner_of:?}: {pixel:?}");

            // Along a row of the code, every pixel is the plate or a module, and none is between.
            let row = panel.place.height / 2;
            let red = |x: u32| panel.picture.pixel(x, row).unwrap().red();
            let from = (0..panel.place.width).find(|x| red(*x) > 200).unwrap();
            let side = plate_side(37, 2.0 * 7.2) as u32;
            assert_eq!(side, 123, "three pixels for each of 41 modules");
            let between = (from..from + side).filter(|x| (60..200).contains(&red(*x)));
            assert_eq!(between.count(), 0, "{corner_of:?}");
            assert!(
                red(from + side) < 60,
                "{corner_of:?}: the plate ends where it should"
            );
        }
    }

    #[test]
    fn the_prompt_has_its_buttons_and_its_time() {
        let mut painter = Painter::new();
        let fine = View {
            scale: 2,
            ..VIEWS[1]
        };
        for view in [VIEWS[0], VIEWS[1], fine] {
            let asked = prompt("Kim’s phone", Ask::Buttons, 0);
            let card = Approval::new(&mut painter, &asked, true, view).unwrap();
            assert_eq!(card.buttons.len(), 3);
            for (index, button) in card.buttons.iter().enumerate() {
                let middle = (
                    f64::from(button.x + button.width / 2.0),
                    f64::from(button.y + button.height / 2.0),
                );
                assert_eq!(card.button_at(middle), Some(index));
            }
            // The dot is at the head of the trail, and goes left as the time runs out.
            let dot = |picture: &Pixmap| {
                let Time {
                    x,
                    y,
                    width,
                    height,
                    ..
                } = card.time;
                let found: Vec<_> = (x..x + width)
                    .filter(|x| {
                        let pixel = picture.pixel(*x as u32, (y + height / 2) as u32).unwrap();
                        let seen = [pixel.red(), pixel.green(), pixel.blue()];
                        let alike = |(a, b): (u8, f32)| (f32::from(a) - b).abs() < 12.0;
                        seen.into_iter().zip(signal().parts()).all(alike)
                    })
                    .collect();
                assert!(
                    found.len() >= height - 2 && found.len() <= height,
                    "{found:?}"
                );
                (found[0] - x, x + width - 1 - found[found.len() - 1])
            };
            let full = card.picture(&mut painter, 0, 1.0).unwrap();
            assert!(dot(&full).1 <= 1, "at the right end: {:?}", dot(&full));
            let mut later = full.clone();
            let changed = card.draw_time(&mut later, 0.5);
            let (before, after) = dot(&later);
            assert!(
                before.abs_diff(after) <= 2,
                "in the middle: {before} {after}"
            );
            assert_eq!(
                dot(&{
                    card.draw_time(&mut later, 0.0);
                    later.clone()
                })
                .0,
                0,
                "at the left end"
            );
            let (x, y, width, height) = changed;
            assert!(x > 0 && y > 0 && (x + width) as u32 <= full.width());
            assert!(((y + height) as f32) < (card.card.y + card.card.height) * view.scale as f32);
        }
    }

    #[test]
    fn a_number_stands_beside_the_words_where_there_is_room() {
        let mut painter = Painter::new();
        let asked = prompt("Kim’s phone", Ask::Number("47".into()), 0);
        let wide = Approval::new(&mut painter, &asked, true, VIEWS[1]).unwrap();
        let buttons = prompt("Kim’s phone", Ask::Buttons, 0);
        let buttons = Approval::new(&mut painter, &buttons, true, VIEWS[1]).unwrap();
        assert!(wide.card.height <= buttons.card.height + 1.0);
        let on_end = View {
            width: 1080,
            height: 1920,
            scale: 1,
        };
        let tall = Approval::new(&mut painter, &asked, true, on_end).unwrap();
        assert!(tall.card.height > wide.card.height + 100.0);
        assert!(tall.card.width <= 1080.0 - 2.0 * 64.0);
    }

    #[test]
    fn a_name_takes_two_lines_at_most() {
        let mut painter = Painter::new();
        let name =
            "The Rather Long Name Of A Laptop That Somebody Left In The Meeting Room Upstairs";
        let short = Approval::new(
            &mut painter,
            &prompt("Sam", Ask::Buttons, 0),
            true,
            VIEWS[0],
        );
        let long = Approval::new(&mut painter, &prompt(name, Ask::Buttons, 0), true, VIEWS[0]);
        let (short, long) = (short.unwrap().card, long.unwrap().card);
        let line = (1.1_f32 * 6.8 * 7.2).floor();
        assert!(
            (long.height - short.height - line).abs() < 2.0,
            "{short:?} {long:?}"
        );
        let lines = painter.clamp(name, Font::Wide, 49.0, 800.0, 2);
        assert!(lines.len() == 2 && lines[1].ends_with('…'), "{lines:?}");
    }

    /// Every part of the overlay as a picture of the whole display, for people to look at:
    ///
    ///     CONTRAIL_KIOSK_PICTURES=/tmp/pictures cargo test -p contrail-receiver --lib \
    ///       --all-features -- --ignored pictures
    ///
    /// `CONTRAIL_KIOSK_BACKDROP` may name a PNG to stand in for what is being watched,
    /// and `CONTRAIL_KIOSK_VIEWS` other displays than the two usual ones, such as
    /// `1024x768,1080x1920,1920x1080@2`, where `@2` is two real pixels to a logical one.
    #[test]
    #[ignore = "writes pictures for people to look at"]
    fn pictures() {
        let folder = std::env::var("CONTRAIL_KIOSK_PICTURES").expect("where the pictures go");
        let backdrop = std::env::var("CONTRAIL_KIOSK_BACKDROP")
            .ok()
            .map(|path| Pixmap::load_png(path).unwrap());
        let views = match std::env::var("CONTRAIL_KIOSK_VIEWS") {
            Ok(list) => list.split(',').map(view_from).collect(),
            Err(_) => VIEWS.to_vec(),
        };
        let mut painter = Painter::new();
        for view in views {
            let (across, down) = (view.width * view.scale, view.height * view.scale);
            let watched = || {
                let mut ground = plain(view, [0, 0, 0]);
                if let Some(backdrop) = &backdrop {
                    let fit = (across as f32 / backdrop.width() as f32)
                        .max(down as f32 / backdrop.height() as f32);
                    ground.draw_pixmap(
                        0,
                        0,
                        backdrop.as_ref(),
                        &PixmapPaint::default(),
                        Transform::from_scale(fit, fit),
                        None,
                    );
                }
                ground
            };
            let save = |name: &str, display: Pixmap| {
                let size = match (view.width * 9 == view.height * 16, view.scale) {
                    (true, 1) => view.height.to_string(),
                    (_, 1) => format!("{}x{}", view.width, view.height),
                    (_, scale) => format!("{}x{}@{scale}", view.width, view.height),
                };
                let file = format!("kiosk-{name}-{size}.png");
                display.save_png(Path::new(&folder).join(file)).unwrap();
            };

            let corners = [
                code(
                    Corner::BottomRight,
                    Size::Medium,
                    Some(["K7", "4M9X"]),
                    true,
                ),
                code(Corner::TopLeft, Size::Small, Some(["G6C", "Q9D8"]), true),
                code(Corner::TopRight, Size::Large, Some(["K7", "4M9X"]), true),
                code(
                    Corner::BottomLeft,
                    Size::Medium,
                    Some(["K7", "4M9X"]),
                    false,
                ),
            ];
            let corners = corners.map(|code| corner(&mut painter, &code, view).unwrap());
            save("corner", shown(view, watched(), &corners));
            let others = [
                code(Corner::BottomRight, Size::Medium, None, true),
                code(Corner::TopRight, Size::Medium, Some(["MWNH", "KMXW"]), true),
                code(
                    Corner::BottomLeft,
                    Size::Large,
                    Some(["MWNHKMXW", "MWNHKMXW"]),
                    true,
                ),
            ];
            let others = others.map(|code| corner(&mut painter, &code, view).unwrap());
            save("corner-others", shown(view, watched(), &others));

            for (name, problem, text) in [
                ("notice", false, "Waiting for dashboard.example.org"),
                (
                    "notice-problem",
                    true,
                    "This display can’t play that format.",
                ),
                (
                    "notice-long",
                    true,
                    "This display is a copy of another one, and only one of them can work. The installation guide says how to make it a display of its own.",
                ),
            ] {
                let said = Notice {
                    problem,
                    text: text.into(),
                };
                let panel = notice(&mut painter, &said, false, view).unwrap();
                save(name, shown(view, watched(), &[panel]));
            }
            // With the code in a top corner, the notice goes to the foot.
            let above = code(Corner::TopRight, Size::Medium, Some(["K7", "4M9X"]), true);
            let said = Notice {
                problem: true,
                text: "The connection to the other device was lost.".into(),
            };
            let both = [
                corner(&mut painter, &above, view).unwrap(),
                notice(&mut painter, &said, true, view).unwrap(),
            ];
            save("notice-foot", shown(view, watched(), &both));

            let black = || plain(view, [0, 0, 0]);
            let who = label(&mut painter, "Sam’s laptop", view).unwrap();
            save("label", shown(view, black(), &[who]));
            let film = "Big Buck Bunny (2008), the whole film, in the cut that the director made for the cinema";
            let what = label(&mut painter, film, view).unwrap();
            save("label-long", shown(view, black(), &[what]));
            save(
                "curtain",
                shown(
                    view,
                    watched(),
                    &super::super::curtain::half_way(&mut painter, view).unwrap(),
                ),
            );

            for (name, asked, input, focus, left) in [
                (
                    "prompt",
                    prompt("Sam’s laptop", Ask::Buttons, 0),
                    true,
                    0,
                    1.0,
                ),
                (
                    "prompt-focus",
                    prompt("Kim’s phone", Ask::Buttons, 2),
                    false,
                    1,
                    0.4,
                ),
                (
                    "prompt-long",
                    prompt(
                        "Alexandria’s MacBook Pro 16 (work), the one with the stickers",
                        Ask::Buttons,
                        0,
                    ),
                    true,
                    2,
                    0.08,
                ),
                (
                    "number",
                    prompt("Kim’s phone", Ask::Number("47".into()), 0),
                    true,
                    0,
                    0.7,
                ),
                (
                    "number-long",
                    prompt(
                        "Alexandria’s MacBook Pro 16 (work)",
                        Ask::Number("11".into()),
                        1,
                    ),
                    true,
                    0,
                    0.25,
                ),
            ] {
                let card = Approval::new(&mut painter, &asked, input, view).unwrap();
                let picture = card.picture(&mut painter, focus, left).unwrap();
                let place = card.place;
                save(name, shown(view, watched(), &[Panel { picture, place }]));
            }
        }
    }
}
