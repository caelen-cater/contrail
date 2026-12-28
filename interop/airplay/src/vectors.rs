//! Reads `vectors.txt`.

pub struct Vectors(&'static str);

/// The part with this name. It goes by what a line starts with, because Git gives the file
/// other line endings on Windows.
pub fn named(name: &str) -> Vectors {
    let all = include_str!("vectors.txt");
    let (_, from) = all
        .split_once(&format!("[{name}]"))
        .expect("there is such a part");
    Vectors(from.split("\n[").next().unwrap_or(from))
}

impl Vectors {
    pub fn get(&self, name: &str) -> Vec<u8> {
        let mut lines = self.0.lines();
        let start = format!("{name} =");
        let first = lines.find_map(|line| line.strip_prefix(&start));
        let first = first.expect("there is such a value").to_owned();
        let rest = lines.take_while(|line| line.starts_with("  "));
        let digits: Vec<char> = rest
            .fold(first, |all, line| all + line)
            .chars()
            .filter(char::is_ascii_hexdigit)
            .collect();
        let bytes = digits.chunks(2).map(|pair| {
            let pair: String = pair.iter().collect();
            u8::from_str_radix(&pair, 16).expect("they are hexadecimal")
        });
        bytes.collect()
    }

    pub fn fixed<const N: usize>(&self, name: &str) -> [u8; N] {
        self.get(name).try_into().expect("it has that length")
    }
}
