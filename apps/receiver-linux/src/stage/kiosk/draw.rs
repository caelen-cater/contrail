//! Turns SVG into pixels for the overlay. Colours and spacing come from
//! design/tokens.json and the type from design/fonts, so that it looks like the UI
//! page (ui/lib/shared.css).

use std::fmt::Write;
use std::sync::LazyLock;

use anyhow::Context;
use resvg::tiny_skia::{Pixmap, PixmapMut, Transform};
use resvg::usvg::{self, fontdb};
use serde_json::Value;

static TOKENS: LazyLock<Value> = LazyLock::new(|| {
    serde_json::from_str(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/ui/design/tokens.json"
    )))
    .unwrap_or_default()
});

/// Cuts of the product's typeface under a name of their own, made by assets/fonts/build.py.
const FONTS: [&[u8]; 4] = [
    include_bytes!("../../../assets/fonts/contrail-regular.ttf"),
    include_bytes!("../../../assets/fonts/contrail-medium.ttf"),
    include_bytes!("../../../assets/fonts/contrail-wide.ttf"),
    include_bytes!("../../../assets/fonts/contrail-code.ttf"),
];

/// The letters those cuts have, as ranges of code points.
static LETTERS: LazyLock<Vec<(u32, u32)>> = LazyLock::new(|| {
    include_str!("../../../assets/fonts/letters.txt")
        .split_whitespace()
        .filter_map(|range| {
            let (from, to) = range.split_once('-').unwrap_or((range, range));
            let number = |text| u32::from_str_radix(text, 16).ok();
            Some((number(from)?, number(to)?))
        })
        .collect()
});

/// A colour of the design, such as `signal`.
pub(super) fn colour(name: &str) -> &'static str {
    TOKENS["colour"][name].as_str().unwrap_or("#000000")
}

/// A length of the design that depends on the display, in hundredths of its short side.
pub(super) fn share(group: &str, name: &str) -> f32 {
    TOKENS[group][name]
        .as_str()
        .and_then(|text| text.strip_suffix("vmin"))
        .and_then(|text| text.parse().ok())
        .unwrap_or(0.0)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Font {
    /// Sentences.
    Regular,
    /// What can be chosen, and what must not be missed.
    Medium,
    /// The wide cut, for the name of a device and for labels.
    Wide,
    /// The wide cut again, capitals and digits only, for codes and numbers.
    Code,
}

impl Font {
    /// Above and below the baseline, as shares of the size. Every cut has the measures of its source.
    const EXTENT: (f32, f32) = (1.09, 0.32);
    /// How tall a capital is, as a share of the size.
    pub const CAPITAL: f32 = 0.729;

    fn family(self) -> &'static str {
        match self {
            Self::Regular => "Contrail Regular",
            Self::Medium => "Contrail Medium",
            Self::Wide => "Contrail Wide",
            Self::Code => "Contrail Code",
        }
    }

    /// How far below the top of a line box the letters stand, as CSS sets a line.
    pub fn baseline(size: f32, line: f32) -> f32 {
        let (above, below) = Self::EXTENT;
        (line - (above + below) * size) / 2.0 + above * size
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub(super) struct Rect {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

impl Rect {
    pub fn new(x: f32, y: f32, width: f32, height: f32) -> Self {
        Self {
            x,
            y,
            width,
            height,
        }
    }

    pub fn grown(self, by: f32) -> Self {
        Self::new(
            self.x - by,
            self.y - by,
            self.width + 2.0 * by,
            self.height + 2.0 * by,
        )
    }

    pub fn contains(self, (x, y): (f64, f64)) -> bool {
        let (x, y) = (x as f32, y as f32);
        x >= self.x && x < self.x + self.width && y >= self.y && y < self.y + self.height
    }

    /// Its outline with round corners, for a path.
    fn rounded(self, radius: f32) -> String {
        let Self {
            x,
            y,
            width,
            height,
        } = self;
        let r = radius.min(width / 2.0).min(height / 2.0).max(0.0);
        let (across, down) = (width - 2.0 * r, height - 2.0 * r);
        format!(
            "M{} {y}h{across}a{r} {r} 0 0 1 {r} {r}v{down}a{r} {r} 0 0 1 -{r} {r}h-{across}a{r} {r} 0 0 1 -{r} -{r}v-{down}a{r} {r} 0 0 1 {r} -{r}z",
            x + r
        )
    }
}

/// A colour of the design, and how much of it.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct Ink(pub &'static str, pub f32);

impl Ink {
    pub fn of(name: &str) -> Self {
        Self(colour(name), 1.0)
    }

    pub fn faded(self, to: f32) -> Self {
        Self(self.0, self.1 * to)
    }

    /// Red, green and blue, each from 0 to 255.
    pub fn parts(self) -> [f32; 3] {
        let digits = self.0.trim_start_matches('#');
        [0, 2, 4].map(|at| {
            digits
                .get(at..at + 2)
                .and_then(|pair| u8::from_str_radix(pair, 16).ok())
                .map_or(0.0, f32::from)
        })
    }
}

/// `--glass` and `--glass-plate` of the page: the dark that every panel is made of,
/// and the light that a QR code stands on. The design has no names for these two.
const GLASS: Ink = Ink("#0e1622", 1.0);
pub(super) const PLATE: Ink = Ink("#e2eaf1", 1.0);

/// SVG under construction, in logical pixels.
#[derive(Debug, Default)]
pub(super) struct Sheet {
    body: String,
    /// Gradients, filters and clips are found by a name, and each needs its own.
    names: u32,
}

impl Sheet {
    pub fn rect(&mut self, area: Rect, radius: f32, fill: Ink) {
        self.shape(area, radius, fill.0, fill.1);
    }

    fn shape(&mut self, area: Rect, radius: f32, fill: &str, opacity: f32) {
        let Rect {
            x,
            y,
            width,
            height,
        } = area;
        let radius = radius.min(height / 2.0).min(width / 2.0);
        let _ = write!(
            self.body,
            r#"<rect x="{x}" y="{y}" width="{width}" height="{height}" rx="{radius}" fill="{fill}" fill-opacity="{opacity}"/>"#
        );
    }

    /// A line of `thickness` around `area`, half of it inside.
    pub fn outline(&mut self, area: Rect, radius: f32, thickness: f32, ink: Ink) {
        let Rect {
            x,
            y,
            width,
            height,
        } = area;
        let radius = radius.min(height / 2.0).min(width / 2.0);
        let _ = write!(
            self.body,
            r#"<rect x="{x}" y="{y}" width="{width}" height="{height}" rx="{radius}" fill="none" stroke="{}" stroke-opacity="{}" stroke-width="{thickness}"/>"#,
            ink.0, ink.1
        );
    }

    pub fn disc(&mut self, (x, y): (f32, f32), radius: f32, fill: Ink) {
        let _ = write!(
            self.body,
            r#"<circle cx="{x}" cy="{y}" r="{radius}" fill="{}" fill-opacity="{}"/>"#,
            fill.0, fill.1
        );
    }

    /// A trail: nothing at `from`, and `thick` where it ends, `length` to the right.
    pub fn trail(&mut self, (x, y): (f32, f32), length: f32, thick: f32, ink: Ink) {
        let (head, half) = (x + length, thick / 2.0);
        self.path(
            &format!("M{x} {y}L{head} {}L{head} {}z", y - half, y + half),
            ink,
        );
    }

    fn name(&mut self) -> String {
        self.names += 1;
        format!("n{}", self.names)
    }

    /// A panel of smoked glass, as the page has it (`--glass` in ui/lib/shared.css):
    /// a dark tint, light on it from the upper left, and an edge that catches that
    /// light. It stands over video, which it cannot blur, so nothing shows through.
    /// `unit` is a hundredth of the short side of the display, and `pixel` one
    /// pixel of it.
    pub fn glass(&mut self, area: Rect, radius: f32, unit: f32, pixel: f32) {
        let radius = radius.min(area.height / 2.0).min(area.width / 2.0);
        // `0 1.6vmin 5vmin` carries the panel and `0 .2vmin .8vmin` sets its edge off.
        let (drop, blur) = (1.6 * unit, 5.0 * unit);
        let mut reach = area.grown(blur * 1.5);
        reach.height += drop;
        for (drop, blur, opacity) in [(drop, blur, 0.42), (0.2 * unit, 0.8 * unit, 0.4)] {
            let name = self.name();
            let _ = write!(
                self.body,
                r#"<filter id="{name}" filterUnits="userSpaceOnUse" x="{}" y="{}" width="{}" height="{}"><feGaussianBlur stdDeviation="{}"/></filter><g filter="url(#{name})">"#,
                reach.x,
                reach.y,
                reach.width,
                reach.height,
                blur / 2.0
            );
            let fallen = Rect {
                y: area.y + drop,
                ..area
            };
            self.rect(fallen, radius, Ink::of("black").faded(opacity));
            self.body.push_str("</g>");
        }

        self.rect(area, radius, GLASS);

        // `linear-gradient(152deg, ...)`: the line through the middle that light runs along.
        let (sine, cosine) = 152_f32.to_radians().sin_cos();
        let along = (area.width * sine.abs() + area.height * cosine.abs()) / 2.0;
        let middle = (area.x + area.width / 2.0, area.y + area.height / 2.0);
        let (sheen, inside, white) = (self.name(), self.name(), colour("white"));
        let _ = write!(
            self.body,
            r#"<linearGradient id="{sheen}" gradientUnits="userSpaceOnUse" x1="{}" y1="{}" x2="{}" y2="{}"><stop offset="0" stop-color="{white}" stop-opacity="0.1"/><stop offset="0.26" stop-color="{white}" stop-opacity="0.025"/><stop offset="0.52" stop-color="{white}" stop-opacity="0"/></linearGradient>"#,
            middle.0 - sine * along,
            middle.1 + cosine * along,
            middle.0 + sine * along,
            middle.1 - cosine * along,
        );
        self.shape(area, radius, &format!("url(#{sheen})"), 1.0);

        // `inset 0 .16vmin 0`: the edge that faces up. `inset 0 0 0 .1vmin`: a hair all around.
        let lit = (0.16 * unit).max(pixel);
        let lower = Rect {
            y: area.y + lit,
            ..area
        };
        let _ = write!(
            self.body,
            r#"<clipPath id="{inside}"><path d="{}"/></clipPath><path clip-path="url(#{inside})" fill-rule="evenodd" d="{}{}" fill="{white}" fill-opacity="0.2"/>"#,
            area.rounded(radius),
            area.rounded(radius),
            lower.rounded(radius),
        );
        let hair = (0.1 * unit).max(pixel);
        self.outline(
            area.grown(-hair / 2.0),
            radius - hair / 2.0,
            hair,
            Ink::of("white").faded(0.09),
        );
    }

    /// One line of text. `top` is the top of its line box, which is `line` high.
    #[allow(clippy::too_many_arguments)]
    pub fn text(
        &mut self,
        text: &str,
        font: Font,
        size: f32,
        (x, top): (f32, f32),
        line: f32,
        ink: Ink,
        spacing: f32,
    ) {
        let baseline = top + Font::baseline(size, line);
        let _ = write!(
            self.body,
            r#"<text xml:space="preserve" x="{x}" y="{baseline}" font-family="{}" font-size="{size}" letter-spacing="{spacing}" fill="{}" fill-opacity="{}">{}</text>"#,
            font.family(),
            ink.0,
            ink.1,
            escape(text)
        );
    }

    pub fn path(&mut self, data: &str, fill: Ink) {
        let _ = write!(
            self.body,
            r#"<path d="{data}" fill="{}" fill-opacity="{}"/>"#,
            fill.0, fill.1
        );
    }

    /// The dark modules of a QR code, fitted into `area` with `quiet` modules around them.
    pub fn qr(&mut self, rows: &[String], quiet: usize, area: Rect, ink: Ink) {
        let side = rows.len() + 2 * quiet;
        let module = area.width / side as f32;
        let _ = write!(
            self.body,
            r#"<g transform="translate({} {}) scale({module})" shape-rendering="crispEdges">"#,
            area.x, area.y
        );
        let mut data = String::new();
        for (y, row) in rows.iter().enumerate() {
            let row = row.as_bytes();
            let mut x = 0;
            while x < row.len() {
                let run = row[x..]
                    .iter()
                    .take_while(|module| **module == b'1')
                    .count();
                if run > 0 {
                    let _ = write!(data, "M{} {}h{run}v1h-{run}z", x + quiet, y + quiet);
                }
                x += run.max(1);
            }
        }
        self.path(&data, ink);
        self.body.push_str("</g>");
    }
}

fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for character in text.chars() {
        match character {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            c if c.is_control() => out.push(' '),
            c => out.push(c),
        }
    }
    out
}

pub(super) struct Painter {
    fonts: usvg::FontdbResolver,
    all_fonts: bool,
}

impl Painter {
    pub fn new() -> Self {
        Self {
            fonts: fonts(false),
            all_fonts: false,
        }
    }

    /// Someone's name may need letters that our own fonts do not have. Looking
    /// through the fonts of the machine takes memory, so it waits for such a name.
    fn prepare(&mut self, text: &str) {
        let ours = |c: char| {
            let point = u32::from(c);
            c.is_control()
                || LETTERS
                    .iter()
                    .any(|(from, to)| (*from..=*to).contains(&point))
        };
        if !self.all_fonts && !text.chars().all(ours) {
            self.fonts = fonts(true);
            self.all_fonts = true;
        }
    }

    fn parse(&self, body: &str, width: f32, height: f32) -> anyhow::Result<usvg::Tree> {
        let svg = format!(
            r#"<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}">{body}</svg>"#
        );
        let resolvers = usvg::Resolvers {
            font: &self.fonts,
            ..Default::default()
        };
        usvg::Tree::from_str(&svg, &usvg::Options::default(), &resolvers)
            .context("the overlay's drawing is not valid")
    }

    /// How wide a line of text is.
    pub fn measure(&mut self, text: &str, font: Font, size: f32) -> f32 {
        self.prepare(text);
        let mut sheet = Sheet::default();
        // Measured large, because positions inside are rounded.
        let scale = 200.0 / size;
        sheet.text(text, font, 200.0, (0.0, 0.0), 200.0, Ink::of("black"), 0.0);
        let Ok(tree) = self.parse(&sheet.body, 100.0, 100.0) else {
            return 0.0;
        };
        tree.root()
            .abs_bounding_box()
            .map_or(0.0, |area| area.width() / scale)
    }

    /// How wide it is with `spacing` after each of its letters, the last one too, as CSS sets it.
    pub fn measure_spaced(&mut self, text: &str, font: Font, size: f32, spacing: f32) -> f32 {
        self.measure(text, font, size) + spacing * text.chars().count() as f32
    }

    /// A new picture of `width` by `height` logical pixels.
    pub fn draw(
        &mut self,
        sheet: &Sheet,
        width: u32,
        height: u32,
        scale: u32,
    ) -> anyhow::Result<Pixmap> {
        let mut picture = Pixmap::new(width * scale, height * scale)
            .context("the overlay is empty or far too large")?;
        self.draw_onto(sheet, &mut picture.as_mut(), (0.0, 0.0), scale)?;
        Ok(picture)
    }

    /// Draws on top of a picture that is there, with `from` at its top left.
    pub fn draw_onto(
        &mut self,
        sheet: &Sheet,
        picture: &mut PixmapMut<'_>,
        from: (f32, f32),
        scale: u32,
    ) -> anyhow::Result<()> {
        let tree = self.parse(&sheet.body, picture.width() as f32, picture.height() as f32)?;
        let scale = scale as f32;
        resvg::render(
            &tree,
            Transform::from_translate(-from.0, -from.1).post_scale(scale, scale),
            picture,
        );
        Ok(())
    }

    /// Breaks text into lines, each as full as it gets.
    pub fn wrap(&mut self, text: &str, font: Font, size: f32, width: f32) -> Vec<String> {
        let words = self.words(text, font, size, width);
        fill(&words, self.space(font, size), width)
    }

    fn space(&mut self, font: Font, size: f32) -> f32 {
        self.measure("a a", font, size) - self.measure("aa", font, size)
    }

    /// Breaks text into lines of about the same length, like `text-wrap: balance`.
    pub fn balance(&mut self, text: &str, font: Font, size: f32, width: f32) -> Vec<String> {
        let words = self.words(text, font, size, width);
        let space = self.space(font, size);
        let lines = fill(&words, space, width);
        let (mut low, mut high) = (0.0, width);
        while lines.len() > 1 && high - low > 2.0 {
            let middle = (low + high) / 2.0;
            let fits = words.iter().all(|word| word.1 <= middle)
                && fill(&words, space, middle).len() <= lines.len();
            if fits { high = middle } else { low = middle }
        }
        fill(&words, space, high)
    }

    /// As full as they get, but without a last line of only a word or two, like
    /// `text-wrap: pretty`.
    pub fn pretty(&mut self, text: &str, font: Font, size: f32, width: f32) -> Vec<String> {
        let lines = self.wrap(text, font, size, width);
        let last = lines
            .last()
            .map_or(0.0, |last| self.measure(last, font, size));
        if lines.len() > 1 && last < width / 4.0 {
            self.balance(text, font, size, width)
        } else {
            lines
        }
    }

    /// Balanced, and no more than `most` lines: what does not fit ends in an ellipsis,
    /// as `-webkit-line-clamp` leaves it.
    pub fn clamp(
        &mut self,
        text: &str,
        font: Font,
        size: f32,
        width: f32,
        most: usize,
    ) -> Vec<String> {
        let balanced = self.balance(text, font, size, width);
        if balanced.len() <= most {
            return balanced;
        }
        let mut lines = self.wrap(text, font, size, width);
        lines.truncate(most);
        if let Some(last) = lines.last_mut() {
            loop {
                let cut = format!("{}…", last.trim_end());
                if last.is_empty() || self.measure(&cut, font, size) <= width {
                    *last = cut;
                    break;
                }
                last.pop();
            }
        }
        lines
    }

    /// The words with their widths. One that is wider than the line is cut up.
    fn words(&mut self, text: &str, font: Font, size: f32, width: f32) -> Vec<(String, f32)> {
        let mut words = Vec::new();
        for word in text.split_whitespace() {
            let whole = self.measure(word, font, size);
            if whole <= width {
                words.push((word.to_owned(), whole));
                continue;
            }
            let mut piece = String::new();
            for character in word.chars() {
                piece.push(character);
                if self.measure(&piece, font, size) > width && piece.chars().count() > 1 {
                    piece.pop();
                    let length = self.measure(&piece, font, size);
                    words.push((std::mem::take(&mut piece), length));
                    piece.push(character);
                }
            }
            let length = self.measure(&piece, font, size);
            words.push((piece, length));
        }
        words
    }
}

fn fill(words: &[(String, f32)], space: f32, width: f32) -> Vec<String> {
    let mut lines: Vec<(String, f32)> = Vec::new();
    for (word, length) in words {
        match lines.last_mut() {
            Some((line, used)) if *used + space + length <= width => {
                line.push(' ');
                line.push_str(word);
                *used += space + length;
            }
            _ => lines.push((word.clone(), *length)),
        }
    }
    lines.into_iter().map(|(line, _)| line).collect()
}

fn fonts(all: bool) -> usvg::FontdbResolver {
    usvg::FontdbResolver::new(move || {
        let mut database = fontdb::Database::new();
        for font in FONTS {
            database.load_font_source(fontdb::Source::Binary(std::sync::Arc::new(font)));
        }
        if all {
            database.load_system_fonts();
        }
        database
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_design_has_what_the_overlay_uses() {
        for name in [
            "ink",
            "text-on-ink",
            "sky",
            "signal",
            "text-on-signal",
            "black",
            "white",
        ] {
            assert!(TOKENS["colour"][name].is_string(), "{name}");
        }
        for name in ["tv-small", "tv-body", "tv-lead"] {
            assert!(share("type", name) > 1.0, "{name}");
        }
        assert!(share("space", "tv-edge") > 1.0);
    }

    #[test]
    fn text_is_measured_with_our_own_fonts() {
        let mut painter = Painter::new();
        let mut wide = |font| painter.measure("MW47", font, 20.0);
        let [regular, medium, name, code] =
            [Font::Regular, Font::Medium, Font::Wide, Font::Code].map(&mut wide);
        assert!(
            regular + 0.5 < medium && medium + 2.0 < name && (name - code).abs() > 0.05,
            "four cuts, and none stands in for another: {regular} {medium} {name} {code}"
        );
        for font in [Font::Regular, Font::Wide, Font::Code] {
            let apart = painter.measure("A", font, 20.0) + painter.measure("V", font, 20.0);
            assert!(
                painter.measure("AV", font, 20.0) < apart - 1.5,
                "{font:?} has its kerning"
            );
        }
        assert!(
            painter.measure("Ağ Łódź", Font::Medium, 20.0) > 50.0,
            "Latin letters beyond English"
        );
        painter.measure("Điện thoại của Hương", Font::Wide, 20.0);
        assert!(!painter.all_fonts);
        painter.measure("客厅", Font::Medium, 20.0);
        assert!(painter.all_fonts);
    }

    #[test]
    fn the_letters_stand_where_the_layout_thinks() {
        let mut painter = Painter::new();
        for font in [Font::Regular, Font::Medium, Font::Wide, Font::Code] {
            let mut sheet = Sheet::default();
            sheet.text("H", font, 200.0, (10.0, 0.0), 300.0, Ink::of("black"), 0.0);
            let picture = painter.draw(&sheet, 300, 300, 1).unwrap();
            let inked: Vec<_> = (0..300)
                .filter(|row| {
                    let row = &picture.data()[row * 300 * 4..][..300 * 4];
                    row.as_chunks::<4>().0.iter().any(|pixel| pixel[3] > 127)
                })
                .collect();
            let (top, foot) = (inked[0] as f32, inked[inked.len() - 1] as f32 + 1.0);
            let capitals = Font::baseline(200.0, 300.0) - Font::CAPITAL * 200.0;
            assert!((top - capitals).abs() < 1.5, "{font:?} starts at {top}");
            assert!(
                (foot - Font::baseline(200.0, 300.0)).abs() < 1.5,
                "{font:?} stands on {foot}"
            );
        }
    }

    #[test]
    fn glass_is_dark_and_lets_nothing_through() {
        let mut painter = Painter::new();
        let mut sheet = Sheet::default();
        sheet.glass(Rect::new(20.0, 20.0, 160.0, 80.0), 30.0, 2.0, 1.0);
        let picture = painter.draw(&sheet, 200, 130, 1).unwrap();
        let at = |x: usize, y: usize| -> [u8; 4] {
            picture.data()[(y * 200 + x) * 4..][..4].try_into().unwrap()
        };
        let [red, green, blue, alpha] = at(150, 80);
        assert_eq!(alpha, 255);
        assert!(
            red < 30 && green < 40 && blue < 55,
            "dark: {red} {green} {blue}"
        );
        assert!(at(34, 30)[0] > red, "lighter where the light falls on it");
        assert!(
            at(100, 20)[0] > at(100, 24)[0],
            "and at the edge that faces up"
        );
        assert_eq!(at(100, 1)[3], 0, "nothing far above it");
        let under = at(100, 103)[3];
        assert!((25..200).contains(&under), "a shadow under it: {under}");
        let colour = Ink::of("signal");
        assert_eq!(colour.parts(), [20.0, 184.0, 166.0]);
    }

    #[test]
    fn names_cannot_change_the_drawing() {
        let mut painter = Painter::new();
        let mut sheet = Sheet::default();
        sheet.text(
            "</text><rect width=\"9\"/>&\u{1b}\u{0}",
            Font::Wide,
            20.0,
            (0.0, 0.0),
            24.0,
            Ink::of("black"),
            0.0,
        );
        assert!(painter.draw(&sheet, 200, 40, 1).is_ok());
        assert_eq!(sheet.body.matches('<').count(), 2);
    }

    #[test]
    fn long_text_is_balanced_over_as_few_lines_as_it_needs() {
        let mut painter = Painter::new();
        let one = painter.balance("Sam wants to share here", Font::Wide, 20.0, 400.0);
        assert_eq!(one, ["Sam wants to share here"]);
        let two = painter.balance(
            "The Rather Long Name Of A Laptop wants to share here",
            Font::Wide,
            20.0,
            400.0,
        );
        assert_eq!(two.len(), 2);
        let lengths: Vec<_> = two
            .iter()
            .map(|line| painter.measure(line, Font::Wide, 20.0))
            .collect();
        assert!(
            lengths[0] <= 400.0 && lengths[0] - lengths[1] < 120.0,
            "{two:?}"
        );
        let cut = painter.wrap(&"m".repeat(80), Font::Wide, 20.0, 400.0);
        assert!(cut.len() > 1 && cut.concat() == "m".repeat(80));
    }
}
