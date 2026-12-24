//! Text that people see.

/// The longest display name, in bytes.
pub const MAX_NAME: usize = 64;
/// The longest title, in bytes.
pub const MAX_TITLE: usize = 256;

/// Cuts a text at a character boundary so that it fits in `max` bytes.
pub fn cut(text: &str, max: usize) -> &str {
    let mut end = max.min(text.len());
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

/// A peer's text, fit to be shown: no control characters, nothing that turns the
/// writing direction around, no spaces at the ends, and at most `max` bytes.
pub fn clean(text: &str, max: usize) -> String {
    let shown: String = text
        .chars()
        .map(|c| {
            if matches!(c, '\t' | '\n' | '\r') {
                ' '
            } else {
                c
            }
        })
        .filter(|c| !c.is_control() && !changes_layout(*c))
        .collect();
    cut(shown.trim(), max).trim_end().to_owned()
}

fn changes_layout(c: char) -> bool {
    matches!(
        c,
        '\u{200e}' | '\u{200f}' | '\u{061c}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}'
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cuts_between_characters() {
        assert_eq!(cut("caf\u{e9}s", 4), "caf");
        assert_eq!(cut("caf\u{e9}s", 5), "caf\u{e9}");
        assert_eq!(cut("abc", 64), "abc");
    }

    #[test]
    fn cleans_what_could_mislead() {
        assert_eq!(
            clean(" Sam\u{7}'s\nphone\u{202e} \u{0} ", 64),
            "Sam's phone"
        );
        assert_eq!(
            clean("\u{1f468}\u{200d}\u{1f373}", 64),
            "\u{1f468}\u{200d}\u{1f373}"
        );
        assert_eq!(clean(&"\u{e9}".repeat(40), 64).len(), 64);
    }
}
