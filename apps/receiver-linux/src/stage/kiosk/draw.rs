//! Turns SVG into pixels for the overlay. Colours, type and spacing come from
//! design/tokens.json, so that it looks like the UI page (ui/lib/shared.css).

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

const FONTS: [&[u8]; 4] = [
    include_bytes!("../../../assets/fonts/contrail-regular.ttf"),
    include_bytes!("../../../assets/fonts/contrail-medium.ttf"),
    include_bytes!("../../../assets/fonts/contrail-bold.ttf"),
    include_bytes!("../../../assets/fonts/contrail-code.ttf"),
];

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

pub(super) fn radius(name: &str) -> f32 {
    TOKENS["radius"][name]
        .as_str()
        .and_then(|text| text.strip_suffix("px"))
        .and_then(|text| text.parse().ok())
        .unwrap_or(0.0)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Font {
    Regular,
    Medium,
    Bold,
    Code,
}

impl Font {
    fn family(self) -> &'static str {
        match self {
            Self::Regular => "Contrail Regular",
            Self::Medium => "Contrail Medium",
            Self::Bold => "Contrail Bold",
            Self::Code => "Contrail Code",
        }
    }

    /// Above and below the baseline, as shares of the size.
    fn extent(self) -> (f32, f32) {
        match self {
            Self::Code => (0.965, 0.25),
            _ => (0.878, 0.21),
        }
    }

    /// What CSS calls `line-height: normal`.
    pub(super) fn line(self) -> f32 {
        let (above, below) = self.extent();
        above + below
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
}

/// SVG under construction, in logical pixels.
#[derive(Debug, Default)]
pub(super) struct Sheet(String);

pub(super) struct Shadow {
    pub drop: f32,
    pub blur: f32,
    pub colour: &'static str,
    pub opacity: f32,
}

impl Sheet {
    pub fn rect(&mut self, area: Rect, radius: f32, fill: &str, opacity: f32) {
        let Rect {
            x,
            y,
            width,
            height,
        } = area;
        let radius = radius.min(height / 2.0).min(width / 2.0);
        let _ = write!(
            self.0,
            r#"<rect x="{x}" y="{y}" width="{width}" height="{height}" rx="{radius}" fill="{fill}" fill-opacity="{opacity}"/>"#
        );
    }

    pub fn outline(&mut self, area: Rect, radius: f32, thickness: f32, colour: &str) {
        let Rect {
            x,
            y,
            width,
            height,
        } = area;
        let radius = radius.min(height / 2.0);
        let _ = write!(
            self.0,
            r#"<rect x="{x}" y="{y}" width="{width}" height="{height}" rx="{radius}" fill="none" stroke="{colour}" stroke-width="{thickness}"/>"#
        );
    }

    /// A panel as CSS draws one with `box-shadow: 0 0 0 1px ..., 0 drop blur ...`.
    pub fn card(
        &mut self,
        area: Rect,
        radius: f32,
        fill: &str,
        ring: (&str, f32),
        shadow: Option<&Shadow>,
    ) {
        if let Some(Shadow {
            drop,
            blur,
            colour,
            opacity,
        }) = shadow
        {
            let reach = area.grown(blur * 1.5);
            let _ = write!(
                self.0,
                r#"<filter id="soft" filterUnits="userSpaceOnUse" x="{}" y="{}" width="{}" height="{}"><feGaussianBlur stdDeviation="{}"/></filter><g filter="url(#soft)">"#,
                reach.x,
                reach.y + drop,
                reach.width,
                reach.height,
                blur / 2.0
            );
            self.rect(
                Rect {
                    y: area.y + drop,
                    ..area
                },
                radius,
                colour,
                *opacity,
            );
            self.0.push_str("</g>");
        }
        self.rect(area.grown(1.0), radius + 1.0, ring.0, ring.1);
        self.rect(area, radius, fill, 1.0);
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
        colour: &str,
        spacing: f32,
    ) {
        let (above, _) = font.extent();
        let baseline = top + (line - font.line() * size) / 2.0 + above * size;
        let _ = write!(
            self.0,
            r#"<text xml:space="preserve" x="{x}" y="{baseline}" font-family="{}" font-size="{size}" letter-spacing="{spacing}" fill="{colour}">{}</text>"#,
            font.family(),
            escape(text)
        );
    }

    pub fn path(&mut self, data: &str, fill: &str) {
        let _ = write!(self.0, r#"<path d="{data}" fill="{fill}"/>"#);
    }

    /// The dark modules of a QR code, fitted into `area` with `quiet` modules around them.
    pub fn qr(&mut self, rows: &[String], quiet: usize, area: Rect, colour: &str) {
        let side = rows.len() + 2 * quiet;
        let module = area.width / side as f32;
        let _ = write!(
            self.0,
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
        self.path(&data, colour);
        self.0.push_str("</g>");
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
        let ours = |c: char| matches!(c, '\0'..='\u{24f}' | '\u{1e00}'..='\u{1eff}' | '\u{2010}'..='\u{2026}' | '\u{20ac}');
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
        sheet.text(text, font, 200.0, (0.0, 0.0), 200.0, "#000", 0.0);
        let Ok(tree) = self.parse(&sheet.0, 100.0, 100.0) else {
            return 0.0;
        };
        tree.root()
            .abs_bounding_box()
            .map_or(0.0, |area| area.width() / scale)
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
        let tree = self.parse(&sheet.0, picture.width() as f32, picture.height() as f32)?;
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
            "ink-line",
            "haze",
            "haze-raised",
            "text-on-ink",
            "text-on-ink-soft",
            "text-on-haze",
            "text-on-haze-soft",
            "signal",
            "text-on-signal",
            "bad",
            "black",
            "white",
        ] {
            assert!(TOKENS["colour"][name].is_string(), "{name}");
        }
        for name in ["tv-small", "tv-body", "tv-lead"] {
            assert!(share("type", name) > 1.0, "{name}");
        }
        assert!(share("space", "tv-edge") > 1.0 && radius("medium") > 1.0 && radius("large") > 1.0);
    }

    #[test]
    fn text_is_measured_with_our_own_fonts() {
        let mut painter = Painter::new();
        let code = painter.measure("K7", Font::Code, 20.0);
        assert!(
            (code - painter.measure("4M", Font::Code, 20.0)).abs() < 0.01,
            "a monospaced font"
        );
        assert!(
            painter.measure("Share", Font::Bold, 20.0)
                > painter.measure("Share", Font::Regular, 20.0)
        );
        assert!(
            painter.measure("Ağ Łódź", Font::Medium, 20.0) > 50.0,
            "Latin letters beyond English"
        );
        assert!(!painter.all_fonts);
        painter.measure("客厅", Font::Medium, 20.0);
        assert!(painter.all_fonts);
    }

    #[test]
    fn names_cannot_change_the_drawing() {
        let mut painter = Painter::new();
        let mut sheet = Sheet::default();
        sheet.text(
            "</text><rect width=\"9\"/>&\u{1b}\u{0}",
            Font::Bold,
            20.0,
            (0.0, 0.0),
            24.0,
            "#000",
            0.0,
        );
        assert!(painter.draw(&sheet, 200, 40, 1).is_ok());
        assert_eq!(sheet.0.matches('<').count(), 2);
    }

    #[test]
    fn long_text_is_balanced_over_as_few_lines_as_it_needs() {
        let mut painter = Painter::new();
        let one = painter.balance("Sam wants to share here", Font::Bold, 20.0, 400.0);
        assert_eq!(one, ["Sam wants to share here"]);
        let two = painter.balance(
            "The Rather Long Name Of A Laptop wants to share here",
            Font::Bold,
            20.0,
            400.0,
        );
        assert_eq!(two.len(), 2);
        let lengths: Vec<_> = two
            .iter()
            .map(|line| painter.measure(line, Font::Bold, 20.0))
            .collect();
        assert!(
            lengths[0] <= 400.0 && lengths[0] - lengths[1] < 120.0,
            "{two:?}"
        );
        let cut = painter.wrap(&"m".repeat(80), Font::Bold, 20.0, 400.0);
        assert!(cut.len() > 1 && cut.concat() == "m".repeat(80));
    }
}
