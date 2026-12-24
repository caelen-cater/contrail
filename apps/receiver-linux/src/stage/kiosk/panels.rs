//! What the overlay shows and how it is laid out. The measures are those of
//! ui/lib/shared.css, and the words those of ui/lib/runtime.js.

use resvg::tiny_skia::Pixmap;

use super::draw::{Font, Painter, Rect, Shadow, Sheet, colour, radius, share};
use super::layer::{Edge, Place};
use crate::config::{Corner, Size};
use crate::stage::{Ask, CornerCode, Notice, Prompt};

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
    fn around(shadow: &Shadow, free: Self) -> Self {
        let Shadow { drop, blur, .. } = *shadow;
        Self {
            top: (blur - drop).clamp(1.0, free.top).floor(),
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

pub(super) fn corner(
    painter: &mut Painter,
    code: &CornerCode,
    view: View,
) -> anyhow::Result<Panel> {
    let em = view.unit()
        * match code.size {
            Size::Small => 1.6,
            Size::Medium => 2.0,
            Size::Large => 2.8,
        };
    let margin = 3.0 * view.unit();
    let (qr_side, qr_gap) = if code.qr.is_some() {
        (7.6 * em, 1.1 * em)
    } else {
        (0.0, 0.3 * em)
    };
    let title = "Share your screen";
    let code_size = 2.0 * em;
    let groups = code.code.as_ref();
    let group_gap = 0.45 * code_size;

    let mut words = painter.measure(title, Font::Medium, em);
    let mut first_group = 0.0;
    if let Some([public, secret]) = groups {
        first_group = painter.measure(public, Font::Code, code_size) + group_gap;
        words = words.max(first_group + painter.measure(secret, Font::Code, code_size));
    }
    if let Some(site) = &code.site {
        words = words.max(painter.measure(site, Font::Regular, em));
    }
    let line = Font::Regular.line() * em;
    let code_height = if groups.is_some() {
        (0.22 + 1.0 + 0.18) * code_size
    } else {
        0.0
    };
    let site_height = if code.site.is_some() { line } else { 0.0 };
    let text_height = line + code_height + site_height;
    let inner = qr_side.max(text_height);

    let shadow = Shadow {
        drop: 0.6 * em,
        blur: 2.0 * em,
        colour: colour("ink"),
        opacity: 0.22,
    };
    let far = f32::MAX;
    let (left_edge, top_edge) = match code.corner {
        Corner::TopLeft => (true, true),
        Corner::TopRight => (false, true),
        Corner::BottomLeft => (true, false),
        Corner::BottomRight => (false, false),
    };
    let free = |near: bool| if near { margin } else { far };
    let frame = Frame::around(
        &shadow,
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
        (0.9 * em + qr_side + qr_gap + words + 1.2 * em).ceil(),
        (inner + 1.8 * em).ceil(),
    );
    let mut sheet = Sheet::default();
    sheet.card(
        card,
        radius("medium"),
        colour("white"),
        (colour("ink"), 0.12),
        Some(&shadow),
    );
    let middle = card.y + card.height / 2.0;
    if let Some(rows) = &code.qr {
        sheet.qr(
            rows,
            2,
            Rect::new(card.x + 0.9 * em, middle - qr_side / 2.0, qr_side, qr_side),
            colour("ink"),
        );
    }
    let x = card.x + 0.9 * em + qr_side + qr_gap;
    let mut y = middle - text_height / 2.0;
    sheet.text(title, Font::Medium, em, (x, y), line, colour("ink"), 0.0);
    y += line;
    if let Some([public, secret]) = groups {
        let top = y + 0.22 * code_size;
        sheet.text(
            public,
            Font::Code,
            code_size,
            (x, top),
            code_size,
            colour("ink"),
            0.0,
        );
        sheet.text(
            secret,
            Font::Code,
            code_size,
            (x + first_group, top),
            code_size,
            colour("ink"),
            0.0,
        );
        y += code_height;
    }
    if let Some(site) = &code.site {
        sheet.text(
            site,
            Font::Regular,
            em,
            (x, y),
            line,
            colour("text-on-haze-soft"),
            0.0,
        );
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

pub(super) fn notice(painter: &mut Painter, notice: &Notice, view: View) -> anyhow::Result<Panel> {
    let unit = view.unit();
    let size = share("type", "tv-body") * unit;
    let line = Font::Medium.line() * size;
    let (side, above) = (3.6 * unit, 1.8 * unit);
    let lines = painter.wrap(
        &notice.text,
        Font::Medium,
        size,
        view.width as f32 * 0.8 - 2.0 * side,
    );
    let widest = lines
        .iter()
        .map(|line| painter.measure(line, Font::Medium, size))
        .fold(0.0, f32::max);
    let card = Rect::new(
        1.0,
        1.0,
        (widest + 2.0 * side).ceil(),
        (lines.len() as f32 * line + 2.0 * above).ceil(),
    );
    let (fill, text) = if notice.problem {
        ("white", "bad")
    } else {
        ("ink", "text-on-ink")
    };
    let mut sheet = Sheet::default();
    sheet.card(
        card,
        radius("round").min(3.0 * line),
        colour(fill),
        (colour("ink-line"), 1.0),
        None,
    );
    for (index, words) in lines.iter().enumerate() {
        sheet.text(
            words,
            Font::Medium,
            size,
            (card.x + side, card.y + above + index as f32 * line),
            line,
            colour(text),
            0.0,
        );
    }
    let (width, height) = (card.width as u32 + 2, card.height as u32 + 2);
    let picture = painter.draw(&sheet, width, height, view.scale)?;
    let margin = (share("space", "tv-edge") * unit - 1.0).round() as i32;
    Ok(Panel {
        picture,
        place: Place {
            edges: [Edge::Top; 2],
            width,
            height,
            margin: [margin, 0, 0, 0],
        },
    })
}

/// Who is casting, in the middle of the black.
pub(super) fn label(painter: &mut Painter, by: &str, view: View) -> anyhow::Result<Panel> {
    let size = share("type", "tv-lead") * view.unit();
    let line = Font::Medium.line() * size;
    let lines = painter.wrap(by, Font::Medium, size, view.width as f32 * 0.8);
    let widths: Vec<_> = lines
        .iter()
        .map(|line| painter.measure(line, Font::Medium, size))
        .collect();
    let widest = widths.iter().copied().fold(1.0, f32::max).ceil();
    let mut sheet = Sheet::default();
    for (index, (words, width)) in lines.iter().zip(&widths).enumerate() {
        sheet.text(
            words,
            Font::Medium,
            size,
            ((widest - width) / 2.0, index as f32 * line),
            line,
            colour("text-on-ink-soft"),
            0.0,
        );
    }
    let (width, height) = (
        widest as u32,
        ((lines.len().max(1) as f32) * line).ceil() as u32,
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
    ("Don't allow", false, false),
];

/// The approval prompt. The part that stays the same is drawn once. The buttons
/// and the bar go on top of a copy, which is cheap enough to do on every key press.
pub(super) struct Approval {
    base: Pixmap,
    /// The bar at the bottom when there is all the time left, cut to the card's corners.
    bar: Pixmap,
    bar_at: (u32, u32),
    buttons: Vec<Rect>,
    text: f32,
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
        let small = share("type", "tv-small") * unit;
        let text = share("type", "tv-body") * unit;
        let heading = 6.0 * unit;
        let edge = share("space", "tv-edge") * unit;
        let width = (118.0 * unit).min(0.92 * view.width as f32).floor();
        let inner = width - 12.0 * unit;

        let kicker = match prompt.waiting {
            0 => "Someone new".to_owned(),
            more => format!("Someone new, and {more} more waiting"),
        };
        let title = painter.balance(
            &format!("{} wants to share here", prompt.name),
            Font::Bold,
            heading,
            inner,
        );
        let help = match &prompt.ask {
            Ask::Number(_) => painter.wrap(
                &format!("Type this number on {} to let it in.", prompt.name),
                Font::Regular,
                text,
                inner,
            ),
            Ask::Buttons if !input => vec!["Use a remote or a keyboard to answer.".to_owned()],
            Ask::Buttons => Vec::new(),
        };

        // Laid out from the top of the card first, because its height sets where it goes.
        let mut y = 5.0 * unit;
        let kicker_at = y;
        y += Font::Regular.line() * small + unit;
        let title_at = y;
        y += title.len() as f32 * 1.12 * heading;
        let mut buttons = Vec::new();
        let mut number_at = y;
        match &prompt.ask {
            Ask::Number(_) => {
                number_at = y + 3.0 * unit;
                y = number_at + 0.9 * 20.0 * unit + 2.0 * unit;
            }
            Ask::Buttons => {
                y += 4.0 * unit;
                let height = Font::Medium.line() * text + 3.4 * unit;
                let mut x = 0.0;
                for (words, ..) in ANSWERS {
                    let width = painter.measure(words, Font::Medium, text) + 7.2 * unit;
                    if x > 0.0 && x + width > inner {
                        x = 0.0;
                        y += height + 2.0 * unit;
                    }
                    buttons.push(Rect::new(6.0 * unit + x, y, width, height));
                    x += width + 2.0 * unit;
                }
                y += height;
            }
        }
        let help_at = y + 2.0 * unit;
        if !help.is_empty() {
            y = help_at + help.len() as f32 * Font::Regular.line() * text;
        }
        let height = (y + 5.6 * unit).ceil();

        let shadow = Shadow {
            drop: 3.0 * unit,
            blur: 9.0 * unit,
            colour: colour("black"),
            opacity: 0.4,
        };
        let side = (view.width as f32 - width) / 2.0;
        let above = (view.height as f32 - edge - height).max(1.0);
        let frame = Frame::around(
            &shadow,
            Frame {
                top: above,
                right: side,
                bottom: edge,
                left: side,
            },
        );
        let card = Rect::new(frame.left, frame.top, width, height);

        let mut sheet = Sheet::default();
        sheet.card(
            card,
            radius("large"),
            colour("haze-raised"),
            (colour("ink"), 0.1),
            Some(&shadow),
        );
        let x = card.x + 6.0 * unit;
        let soft = colour("text-on-haze-soft");
        sheet.text(
            &kicker,
            Font::Regular,
            small,
            (x, card.y + kicker_at),
            Font::Regular.line() * small,
            soft,
            0.0,
        );
        for (index, line) in title.iter().enumerate() {
            let top = card.y + title_at + index as f32 * 1.12 * heading;
            sheet.text(
                line,
                Font::Bold,
                heading,
                (x, top),
                1.12 * heading,
                colour("text-on-haze"),
                0.0,
            );
        }
        if let Ask::Number(number) = &prompt.ask {
            let size = 20.0 * unit;
            sheet.text(
                number,
                Font::Code,
                size,
                (x, card.y + number_at),
                0.9 * size,
                colour("text-on-haze"),
                0.08 * size,
            );
        }
        for (index, line) in help.iter().enumerate() {
            let height = Font::Regular.line() * text;
            sheet.text(
                line,
                Font::Regular,
                text,
                (x, card.y + help_at + index as f32 * height),
                height,
                soft,
                0.0,
            );
        }

        let scale = view.scale;
        let (surface_width, surface_height) = frame.size(card);
        let mut base = painter.draw(&sheet, surface_width, surface_height, scale)?;

        // Two copies of the card's lower end, all bar and no bar.
        let bar_height = (0.9 * unit * scale as f32).round().max(1.0) as u32;
        let bar_at = (
            card.x as u32 * scale,
            (card.y + card.height) as u32 * scale - bar_height,
        );
        let mut bars = [colour("signal"), colour("haze")].into_iter().map(|fill| {
            let mut sheet = Sheet::default();
            sheet.rect(card, radius("large"), fill, 1.0);
            let mut bar = Pixmap::new(card.width as u32 * scale, bar_height)?;
            let from = (card.x, bar_at.1 as f32 / scale as f32);
            painter
                .draw_onto(&sheet, &mut bar.as_mut(), from, scale)
                .ok()?;
            Some(bar)
        });
        let (Some(Some(bar)), Some(Some(track))) = (bars.next(), bars.next()) else {
            anyhow::bail!("the display is too small for the prompt")
        };
        let own = resvg::tiny_skia::PixmapPaint::default();
        base.draw_pixmap(
            bar_at.0 as i32,
            bar_at.1 as i32,
            track.as_ref(),
            &own,
            Default::default(),
            None,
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
            bar,
            bar_at,
            buttons,
            text,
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
            for (index, (area, (words, ..))) in self.buttons.iter().zip(ANSWERS).enumerate() {
                let (fill, ink) = if index == 0 {
                    ("signal", "text-on-signal")
                } else {
                    ("haze", "text-on-haze")
                };
                sheet.rect(*area, radius("round"), colour(fill), 1.0);
                if index == focus {
                    let ring = area.grown(0.8 * unit);
                    sheet.outline(ring, radius("round"), 0.6 * unit, colour("ink"));
                }
                let at = (area.x + 3.6 * unit, area.y + 1.7 * unit);
                sheet.text(
                    words,
                    Font::Medium,
                    self.text,
                    at,
                    Font::Medium.line() * self.text,
                    colour(ink),
                    0.0,
                );
            }
            painter.draw_onto(&sheet, &mut picture.as_mut(), (0.0, 0.0), self.scale)?;
        }
        self.draw_bar(&mut picture, left);
        Ok(picture)
    }

    /// Moves the bar of a picture that is there. Returns what changed: x, y, width, height.
    pub fn draw_bar(&self, picture: &mut Pixmap, left: f32) -> (i32, i32, i32, i32) {
        let (width, height) = (self.bar.width() as usize, self.bar.height() as usize);
        let filled = (width as f32 * left.clamp(0.0, 1.0)) as usize;
        let stride = picture.width() as usize * 4;
        for row in 0..height {
            let at = (self.bar_at.1 as usize + row) * stride + self.bar_at.0 as usize * 4;
            let line = at..at + width * 4;
            let base = self.base.data()[line.clone()].to_vec();
            let target = &mut picture.data_mut()[line];
            target.copy_from_slice(&base);
            let bar = &self.bar.data()[row * width * 4..][..filled * 4];
            for (pixel, bar) in target.chunks_exact_mut(4).zip(bar.chunks_exact(4)) {
                // The corners of the card are not covered by the bar either.
                if bar[3] == 255 {
                    pixel.copy_from_slice(bar);
                }
            }
        }
        (
            self.bar_at.0 as i32,
            self.bar_at.1 as i32,
            width as i32,
            height as i32,
        )
    }
}
