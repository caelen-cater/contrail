//! What to fetch, as `stage.ts` writes it: a line with `@` and an address, and under it a
//! line for each file in that archive, with its place, its length there, its own length,
//! its hash and where it goes.

use anyhow::Context;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    pub url: String,
    pub offset: u64,
    pub packed: u64,
    pub size: u64,
    pub hash: String,
    pub path: String,
}

/// Files that lie close together, to be had with one question.
#[derive(Debug, PartialEq, Eq)]
pub struct Span {
    pub url: String,
    pub from: u64,
    pub to: u64,
    pub entries: Vec<Entry>,
}

/// It costs less to throw this away than to ask again.
const GAP: u64 = 200_000;
/// So that the bar moves, and little is lost when a connection breaks off.
const LONGEST: u64 = 4_000_000;

pub fn read(text: &str) -> anyhow::Result<Vec<Entry>> {
    let mut url = None;
    let mut entries = Vec::new();
    for line in text.lines().map(str::trim).filter(|line| !line.is_empty()) {
        if let Some(address) = line.strip_prefix('@') {
            url = Some(address.trim().to_owned());
            continue;
        }
        let words: Vec<&str> = line.splitn(5, ' ').collect();
        let &[offset, packed, size, hash, path] = &words[..] else {
            anyhow::bail!("this is no line of a list: {line}");
        };
        let inside = path
            .split('/')
            .all(|part| !part.is_empty() && !part.starts_with('.') && !part.contains(['\\', ':']));
        anyhow::ensure!(inside, "{path} would go somewhere else");
        entries.push(Entry {
            url: url
                .clone()
                .context("no address comes before the first file")?,
            offset: offset.parse()?,
            packed: packed.parse()?,
            size: size.parse()?,
            hash: hash.to_owned(),
            path: path.to_owned(),
        });
    }
    Ok(entries)
}

pub fn spans(mut entries: Vec<Entry>) -> Vec<Span> {
    entries.sort_by(|a, b| (&a.url, a.offset).cmp(&(&b.url, b.offset)));
    let mut spans: Vec<Span> = Vec::new();
    for entry in entries {
        let end = entry.offset + entry.packed;
        match spans.last_mut() {
            Some(span)
                if span.url == entry.url
                    && entry.offset <= span.to + GAP
                    && end - span.from <= LONGEST =>
            {
                span.to = end;
                span.entries.push(entry);
            }
            _ => spans.push(Span {
                url: entry.url.clone(),
                from: entry.offset,
                to: end,
                entries: vec![entry],
            }),
        }
    }
    spans
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn neighbours_come_together() {
        let text = "
            @https://example.org/a.whl
            100 50 70 aa bin/a.dll
            900000 10 10 cc c.dll
            200 1000 70 bb lib/some thing/b.dll
            @https://example.org/b.whl
            1210 10 10 dd d.dll
        ";
        let entries = read(text).unwrap();
        assert_eq!(entries[2].path, "lib/some thing/b.dll");
        let spans = spans(entries);
        let seen: Vec<_> = spans
            .iter()
            .map(|span| (span.from, span.to, span.entries.len()))
            .collect();
        assert_eq!(
            seen,
            [(100, 1200, 2), (900_000, 900_010, 1), (1210, 1220, 1)]
        );
    }

    #[test]
    fn nothing_goes_out_of_its_folder() {
        for path in ["../a.dll", "/a.dll", "lib//a.dll", r"..\a.dll", "C:a.dll"] {
            let text = format!("@https://example.org/\n1 1 1 aa {path}");
            assert!(read(&text).is_err(), "{path}");
        }
        assert!(read("1 1 1 aa a.dll").is_err());
    }
}
