//! Settings. They live in one TOML file that people edit by hand and that the
//! local API writes to, so changes keep the comments and the order of the file.

use std::path::{Path, PathBuf};

use anyhow::Context;
use contrail_core::text::{MAX_NAME, cut};
use serde::{Deserialize, Serialize};
use toml_edit::{DocumentMut, Item, Table, value};

pub const DEFAULT_PORT: u16 = 27272;
pub const HOME_SCREENS: [&str; 3] = ["sky", "board", "chart"];

/// Where the weather comes from and where towns are looked up, unless the owner runs
/// a copy of their own.
pub const OPEN_METEO: &str = "https://api.open-meteo.com/v1/forecast";
pub const OPEN_METEO_PLACES: &str = "https://geocoding-api.open-meteo.com/v1/search";

/// How much memory this computer has, in kilobytes. Only Linux says.
fn memory() -> Option<u64> {
    let known = std::fs::read_to_string("/proc/meminfo").unwrap_or_default();
    known.lines().find_map(|line| {
        line.strip_prefix("MemTotal:")?
            .trim()
            .strip_suffix(" kB")?
            .parse()
            .ok()
    })
}

/// Whether this is a small computer, such as a Raspberry Pi with 1 GB. What is sold
/// as 1 GB reports a little less, and what is sold as 2 GB a little less than that.
fn little_memory() -> bool {
    memory().is_some_and(|kilobytes| kilobytes < 1_500_000)
}

/// Whether this computer has no graphics card that could draw the living sky: a small
/// one, a Raspberry Pi of any size, or one on which the processor does all the drawing.
/// The page finds that out by itself too, but only after it has tried.
pub fn weak() -> bool {
    let model = std::fs::read_to_string("/proc/device-tree/model").unwrap_or_default();
    little_memory() || model.starts_with("Raspberry Pi") || !can_render()
}

/// Linux has a node for each graphics card that programs may draw with.
#[cfg(target_os = "linux")]
fn can_render() -> bool {
    std::fs::read_dir("/dev/dri").is_ok_and(|nodes| {
        nodes
            .flatten()
            .any(|node| node.file_name().to_string_lossy().starts_with("renderD"))
    })
}
#[cfg(not(target_os = "linux"))]
fn can_render() -> bool {
    true
}

/// The sky's finished pictures take about 20 MB more than the board, and nobody has tried
/// that on a computer as small as a Raspberry Pi Zero 2 W, with its 512 MB.
fn default_screen() -> &'static str {
    let tiny = memory().is_some_and(|kilobytes| kilobytes < 700_000);
    if tiny { "board" } else { "sky" }
}

const TEMPLATE: &str = include_str!("../../../receiver.example.toml");

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Settings {
    pub name: String,
    /// The home relay: a host such as `contrail.sh`, or a full `http://` address. Empty for none.
    pub relay: String,
    /// Another certificate to trust, for a relay with one of its own making.
    pub relay_ca: Option<PathBuf>,
    pub port: u16,
    pub volume: u8,
    pub home: Home,
    pub place: Whereabouts,
    pub weather: Weather,
    pub policy: Policy,
    pub overlay: Overlay,
    pub airplay: AirPlay,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Home {
    /// Someone else's page. Empty for one of ours.
    pub url: String,
    pub refresh_sec: u32,
    pub screen: String,
    pub clock: Clock,
    /// Whether the home screen says what the display is called.
    #[serde(deserialize_with = "switch")]
    pub show_name: bool,
    #[serde(deserialize_with = "switch")]
    pub show_clock: bool,
    #[serde(deserialize_with = "switch")]
    pub show_date: bool,
    pub weather: HomeWeather,
    pub card: Card,
    pub view: Outlook,
}

/// How much of the weather the home screen shows. Whether there is any to show is
/// another matter: that takes a place.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum HomeWeather {
    Off,
    /// A small picture of the sky and the temperature.
    #[default]
    Simple,
    /// Also the sky in words, today's high and low, and the place.
    Detailed,
}

impl<'de> Deserialize<'de> for HomeWeather {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        deserializer.deserialize_any(OneOf(&[
            ("off", Self::Off),
            ("simple", Self::Simple),
            ("detailed", Self::Detailed),
        ]))
    }
}

/// The shape of the card that holds the QR code and the code.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Card {
    /// The code under the QR code.
    #[default]
    Tall,
    /// The code beside it.
    Wide,
}

impl<'de> Deserialize<'de> for Card {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        deserializer.deserialize_any(OneOf(&[("tall", Self::Tall), ("wide", Self::Wide)]))
    }
}

/// Where the sky is seen from.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Outlook {
    /// From a hill over a bay, under the weather there is.
    Ground,
    /// From the height at which aircraft fly, over a sea of cloud.
    Above,
    /// Each for a while: above the clouds it is fine on grey days too.
    #[default]
    Turns,
}

impl<'de> Deserialize<'de> for Outlook {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        deserializer.deserialize_any(OneOf(&[
            ("ground", Self::Ground),
            ("above", Self::Above),
            ("turns", Self::Turns),
        ]))
    }
}

/// One of a few words. Whoever writes anything else, `weather = false` included, is
/// told which words there are.
struct OneOf<T: 'static>(&'static [(&'static str, T)]);

impl<T: Copy> serde::de::Visitor<'_> for OneOf<T> {
    type Value = T;

    fn expecting(&self, formatter: &mut std::fmt::Formatter) -> std::fmt::Result {
        let words: Vec<_> = self.0.iter().map(|(word, _)| format!("{word:?}")).collect();
        let (last, rest) = words.split_last().ok_or(std::fmt::Error)?;
        write!(formatter, "{} or {last}", rest.join(", "))
    }

    fn visit_str<E: serde::de::Error>(self, word: &str) -> Result<T, E> {
        let known = self.0.iter().find(|(known, _)| *known == word);
        known
            .map(|(_, value)| *value)
            .ok_or_else(|| E::invalid_value(serde::de::Unexpected::Str(word), &self))
    }
}

/// Something the home screen shows or does not. Whoever writes `"on"` or 1 is told
/// that it is `true` or `false`.
pub fn switch<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<bool, D::Error> {
    struct Switch;
    impl serde::de::Visitor<'_> for Switch {
        type Value = bool;

        fn expecting(&self, formatter: &mut std::fmt::Formatter) -> std::fmt::Result {
            formatter.write_str("true or false")
        }

        fn visit_bool<E: serde::de::Error>(self, on: bool) -> Result<bool, E> {
            Ok(on)
        }
    }
    deserializer.deserialize_any(Switch)
}

/// How the home screen writes the time.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Clock {
    /// As is usual in the language of the display.
    #[default]
    Auto,
    Twelve,
    TwentyFour,
}

impl Clock {
    fn word(self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::Twelve => "12",
            Self::TwentyFour => "24",
        }
    }
}

impl Serialize for Clock {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.word())
    }
}

/// `clock = 24` is what most people write, and `set home.clock 24` writes it too.
impl<'de> Deserialize<'de> for Clock {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Words;
        impl serde::de::Visitor<'_> for Words {
            type Value = Clock;

            fn expecting(&self, formatter: &mut std::fmt::Formatter) -> std::fmt::Result {
                formatter.write_str("\"auto\", 12 or 24")
            }

            fn visit_str<E: serde::de::Error>(self, word: &str) -> Result<Clock, E> {
                match word {
                    "auto" => Ok(Clock::Auto),
                    "12" => Ok(Clock::Twelve),
                    "24" => Ok(Clock::TwentyFour),
                    _ => Err(E::invalid_value(serde::de::Unexpected::Str(word), &self)),
                }
            }

            fn visit_i64<E: serde::de::Error>(self, hours: i64) -> Result<Clock, E> {
                match hours {
                    12 => Ok(Clock::Twelve),
                    24 => Ok(Clock::TwentyFour),
                    _ => Err(E::invalid_value(
                        serde::de::Unexpected::Signed(hours),
                        &self,
                    )),
                }
            }

            fn visit_u64<E: serde::de::Error>(self, hours: u64) -> Result<Clock, E> {
                self.visit_i64(i64::try_from(hours).unwrap_or_default())
            }
        }
        deserializer.deserialize_any(Words)
    }
}

/// The `[place]` table. Empty until the owner says where the display is.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Whereabouts {
    pub name: String,
    pub latitude: Option<Degrees>,
    pub longitude: Option<Degrees>,
    /// Two letters, such as `US`. Empty when nobody knows.
    pub country: String,
}

/// Where a display is.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Place {
    /// Empty when the owner gave only numbers.
    pub name: String,
    pub lat: Degrees,
    pub lon: Degrees,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub country: Option<String>,
}

impl Place {
    /// Nothing for numbers that are not on the globe. A name that is too long is cut.
    pub fn new(name: &str, lat: f64, lon: f64, country: Option<&str>) -> Option<Self> {
        let lat = Degrees::new(lat).filter(|lat| lat.0.abs() <= 9_000)?;
        let lon = Degrees::new(lon).filter(|lon| lon.0.abs() <= 18_000)?;
        let name: String = name
            .trim()
            .chars()
            .filter(|c| !c.is_control())
            .take(LONGEST_PLACE_NAME)
            .collect();
        let country = country
            .map(str::trim)
            .filter(|country| is_country(country))
            .map(str::to_ascii_uppercase);
        Some(Self {
            name,
            lat,
            lon,
            country,
        })
    }

    /// `41.88, -87.63`
    pub fn coordinates(&self) -> String {
        format!("{}, {}", self.lat, self.lon)
    }
}

const LONGEST_PLACE_NAME: usize = 80;

pub fn is_country(code: &str) -> bool {
    code.len() == 2 && code.bytes().all(|b| b.is_ascii_alphabetic())
}

/// A latitude or a longitude in hundredths of a degree. That is about a kilometre,
/// which is as near as a weather service has to know where a display is, so nothing
/// finer is ever kept or sent.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Degrees(i32);

impl Degrees {
    pub fn new(degrees: f64) -> Option<Self> {
        (degrees.is_finite() && degrees.abs() <= 180.0)
            .then(|| Self((degrees * 100.0).round() as i32))
    }

    pub fn value(self) -> f64 {
        f64::from(self.0) / 100.0
    }
}

impl std::fmt::Display for Degrees {
    fn fmt(&self, formatter: &mut std::fmt::Formatter) -> std::fmt::Result {
        write!(formatter, "{:.2}", self.value())
    }
}

impl Serialize for Degrees {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_f64(self.value())
    }
}

impl<'de> Deserialize<'de> for Degrees {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Numbers;
        impl serde::de::Visitor<'_> for Numbers {
            type Value = Degrees;

            fn expecting(&self, formatter: &mut std::fmt::Formatter) -> std::fmt::Result {
                formatter.write_str("degrees, such as 41.88")
            }

            fn visit_f64<E: serde::de::Error>(self, degrees: f64) -> Result<Degrees, E> {
                Degrees::new(degrees)
                    .ok_or_else(|| E::invalid_value(serde::de::Unexpected::Float(degrees), &self))
            }

            fn visit_i64<E: serde::de::Error>(self, degrees: i64) -> Result<Degrees, E> {
                self.visit_f64(degrees as f64)
            }

            fn visit_u64<E: serde::de::Error>(self, degrees: u64) -> Result<Degrees, E> {
                self.visit_f64(degrees as f64)
            }
        }
        deserializer.deserialize_any(Numbers)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Weather {
    pub unit: UnitChoice,
    /// Where the forecast is asked for.
    pub service: String,
    /// Where towns are looked up.
    pub lookup: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum UnitChoice {
    /// Fahrenheit in the countries that use it, Celsius everywhere else.
    Auto,
    #[serde(alias = "C")]
    C,
    #[serde(alias = "F")]
    F,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct Policy {
    pub approval: Approval,
    pub rotate_code: bool,
    pub remember: bool,
    pub approval_method: ApprovalMethod,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Approval {
    Open,
    Onscreen,
    Allowlist,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ApprovalMethod {
    Auto,
    Screen,
    Number,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct Overlay {
    pub qr: bool,
    pub corner: Corner,
    pub size: Size,
    pub during_cast: bool,
}

/// Casts from Apple's devices, through a program that the owner installs. See `airplay`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct AirPlay {
    #[serde(deserialize_with = "switch")]
    pub enabled: bool,
    /// Four digits that a device has to know the first time, or `""` for none. Absent
    /// until this is switched on, when the display makes one.
    pub code: Option<String>,
    /// UxPlay, by its name or its path.
    pub program: String,
    /// More options for it.
    pub arguments: Vec<String>,
}

impl Default for AirPlay {
    fn default() -> Self {
        Self {
            enabled: false,
            code: None,
            program: "uxplay".into(),
            arguments: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Corner {
    TopLeft,
    TopRight,
    BottomLeft,
    BottomRight,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Size {
    Small,
    Medium,
    Large,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            name: machine_name(),
            relay: "contrail.sh".into(),
            relay_ca: None,
            port: DEFAULT_PORT,
            volume: 80,
            home: Home::default(),
            place: Whereabouts::default(),
            weather: Weather::default(),
            policy: Policy::default(),
            overlay: Overlay::default(),
            airplay: AirPlay::default(),
        }
    }
}

impl Default for Home {
    fn default() -> Self {
        Self {
            url: String::new(),
            refresh_sec: 0,
            screen: default_screen().into(),
            clock: Clock::Auto,
            show_name: true,
            show_clock: true,
            show_date: false,
            weather: HomeWeather::Simple,
            card: Card::Tall,
            view: Outlook::Turns,
        }
    }
}

impl Default for Weather {
    fn default() -> Self {
        Self {
            unit: UnitChoice::Auto,
            service: OPEN_METEO.into(),
            lookup: OPEN_METEO_PLACES.into(),
        }
    }
}

impl Settings {
    /// Where the display is, once its owner has said.
    pub fn place(&self) -> Option<Place> {
        let Whereabouts {
            name,
            latitude,
            longitude,
            country,
        } = &self.place;
        Place::new(
            name,
            latitude.as_ref()?.value(),
            longitude.as_ref()?.value(),
            Some(country),
        )
    }
}

impl Default for Policy {
    fn default() -> Self {
        Self {
            approval: Approval::Onscreen,
            rotate_code: true,
            remember: true,
            approval_method: ApprovalMethod::Auto,
        }
    }
}

impl Default for Overlay {
    fn default() -> Self {
        Self {
            qr: true,
            corner: Corner::BottomRight,
            size: Size::Medium,
            during_cast: false,
        }
    }
}

fn machine_name() -> String {
    #[cfg(windows)]
    let host = std::env::var("COMPUTERNAME").unwrap_or_default();
    #[cfg(not(windows))]
    let host = std::fs::read_to_string("/etc/hostname").unwrap_or_default();
    let host = host.trim();
    if host.is_empty() || host == "localhost" {
        "Contrail".into()
    } else {
        host.into()
    }
}

/// The settings file and what is in it.
#[derive(Debug)]
pub struct Store {
    path: PathBuf,
    document: DocumentMut,
    settings: Settings,
    usual_relay: Option<String>,
}

impl Store {
    /// Reads the file, or starts one with every setting explained.
    pub fn open(path: &Path) -> anyhow::Result<Self> {
        let text = match std::fs::read_to_string(path) {
            Ok(text) => text,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                if let Some(folder) = path.parent() {
                    std::fs::create_dir_all(folder)
                        .with_context(|| format!("could not make {}", folder.display()))?;
                }
                std::fs::write(path, TEMPLATE)
                    .with_context(|| format!("could not write {}", path.display()))?;
                TEMPLATE.to_owned()
            }
            Err(error) => {
                return Err(error).with_context(|| format!("could not read {}", path.display()));
            }
        };
        let document: DocumentMut = text
            .parse()
            .with_context(|| format!("{} is not valid TOML", path.display()))?;
        let settings = parse(&document)
            .with_context(|| format!("{} has a setting that makes no sense", path.display()))?;
        Ok(Self {
            path: path.to_owned(),
            document,
            settings,
            usual_relay: None,
        })
    }

    /// The relay to use as long as the file names none. It is not written there, because
    /// nobody has chosen it for this display.
    pub fn usual_relay(&mut self, relay: String) {
        self.usual_relay = Some(relay);
        self.settings = self.fill_in(&self.document, self.settings.clone());
    }

    fn fill_in(&self, document: &DocumentMut, mut settings: Settings) -> Settings {
        if let Some(relay) = &self.usual_relay
            && !document.contains_key("relay")
        {
            settings.relay.clone_from(relay);
        }
        settings
    }

    pub fn settings(&self) -> &Settings {
        &self.settings
    }

    /// Changes one setting, such as `home.url`, and writes the file.
    pub fn set(&mut self, changes: &[(&str, toml_edit::Value)]) -> anyhow::Result<()> {
        let name = changes.iter().find(|(key, _)| *key == "name");
        anyhow::ensure!(
            name.is_none_or(|(_, name)| name.as_str().is_none_or(|name| name.len() <= MAX_NAME)),
            "name is too long. It has {MAX_NAME} bytes at most: {MAX_NAME} plain letters, or 16 emoji"
        );
        let changes: Vec<_> = changes
            .iter()
            .map(|(key, new)| (*key, Some(new.clone())))
            .collect();
        self.write(&changes)
    }

    /// Says where the display is, or with `None` that nobody knows any more.
    pub fn set_place(&mut self, place: Option<&Place>) -> anyhow::Result<()> {
        let country = place.and_then(|place| place.country.as_deref());
        self.write(&[
            (
                "place.name",
                place
                    .filter(|place| !place.name.is_empty())
                    .map(|place| place.name.as_str().into()),
            ),
            (
                "place.latitude",
                place.map(|place| place.lat.value().into()),
            ),
            (
                "place.longitude",
                place.map(|place| place.lon.value().into()),
            ),
            ("place.country", country.map(Into::into)),
        ])
    }

    /// `None` takes a setting out of the file, which gives it its default again.
    fn write(&mut self, changes: &[(&str, Option<toml_edit::Value>)]) -> anyhow::Result<()> {
        // Someone may have edited it since, and expects to find that after a restart.
        let on_disk = std::fs::read_to_string(&self.path).ok();
        let mut document = on_disk
            .and_then(|text| text.parse::<DocumentMut>().ok())
            .filter(|document| parse(document).is_ok())
            .unwrap_or_else(|| self.document.clone());
        for (key, new) in changes {
            let (table, key) = match key.split_once('.') {
                Some((table, key)) => {
                    let table = document
                        .entry(table)
                        .or_insert_with(|| Item::Table(Table::new()));
                    (table.as_table_mut().context("not a table")?, key)
                }
                None => (document.as_table_mut(), *key),
            };
            let Some(new) = new else {
                table.remove(key);
                continue;
            };
            let decor = table
                .get(key)
                .and_then(Item::as_value)
                .map(|old| old.decor().clone());
            table[key] = value(new.clone());
            if let (Some(decor), Some(item)) =
                (decor, table.get_mut(key).and_then(Item::as_value_mut))
            {
                *item.decor_mut() = decor;
            }
        }
        let settings = self.fill_in(&document, parse(&document)?);
        let temporary = self.path.with_extension("toml.new");
        std::fs::write(&temporary, document.to_string())?;
        std::fs::rename(&temporary, &self.path)
            .with_context(|| format!("could not write {}", self.path.display()))?;
        self.document = document;
        self.settings = settings;
        Ok(())
    }
}

fn parse(document: &DocumentMut) -> anyhow::Result<Settings> {
    let mut settings: Settings = toml_edit::de::from_document(document.clone())?;
    // Everybody else sees no more of a longer one, so the display does not either.
    settings.name = cut(&settings.name, MAX_NAME).to_owned();
    anyhow::ensure!(settings.volume <= 100, "volume goes from 0 to 100");
    anyhow::ensure!(
        HOME_SCREENS.contains(&settings.home.screen.as_str()),
        "home.screen is one of {}",
        HOME_SCREENS.join(", ")
    );
    anyhow::ensure!(
        settings.home.url.is_empty() || is_web_address(&settings.home.url),
        "home.url starts with http:// or https://"
    );
    anyhow::ensure!(!settings.name.trim().is_empty(), "name is empty");
    let Whereabouts {
        name,
        latitude,
        longitude,
        country,
    } = &settings.place;
    anyhow::ensure!(
        latitude.is_some() == longitude.is_some(),
        "place has a latitude and a longitude, or neither"
    );
    anyhow::ensure!(
        latitude.is_none_or(|latitude| latitude.0.abs() <= 9_000),
        "place.latitude goes from -90 to 90"
    );
    anyhow::ensure!(
        name.chars().count() <= LONGEST_PLACE_NAME && !name.contains(char::is_control),
        "place.name is too long"
    );
    anyhow::ensure!(
        country.is_empty() || is_country(country),
        "place.country is two letters, such as US"
    );
    let AirPlay { code, program, .. } = &settings.airplay;
    anyhow::ensure!(
        code.as_deref().is_none_or(|code| {
            code.is_empty() || code.len() == 4 && code.bytes().all(|b| b.is_ascii_digit())
        }),
        "airplay.code is four digits, or empty for none"
    );
    anyhow::ensure!(!program.is_empty(), "airplay.program is empty");
    for (key, address) in [
        ("weather.service", &settings.weather.service),
        ("weather.lookup", &settings.weather.lookup),
    ] {
        anyhow::ensure!(
            is_web_address(address) && !address.contains('#'),
            "{key} starts with http:// or https://"
        );
    }
    Ok(settings)
}

pub fn is_web_address(url: &str) -> bool {
    let lower = url.get(..8).unwrap_or(url).to_ascii_lowercase();
    (lower.starts_with("http://") || lower.starts_with("https://"))
        && !url.contains(char::is_whitespace)
        && url.len() <= 8192
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file() -> (tempfile::TempDir, PathBuf) {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("sub/receiver.toml");
        (folder, path)
    }

    #[test]
    fn the_example_file_holds_the_defaults() {
        let example: DocumentMut = TEMPLATE.parse().unwrap();
        assert_eq!(parse(&example).unwrap(), Settings::default());
    }

    #[test]
    fn changes_keep_the_comments_and_survive_a_restart() {
        let (_folder, path) = file();
        let mut store = Store::open(&path).unwrap();
        let comments = |text: &str| {
            text.lines()
                .filter(|l| l.trim_start().starts_with('#'))
                .count()
        };
        let before = comments(&std::fs::read_to_string(&path).unwrap());
        store
            .set(&[
                ("home.url", "https://example.org/board".into()),
                ("home.refresh_sec", 60.into()),
                ("policy.approval", "open".into()),
            ])
            .unwrap();

        let text = std::fs::read_to_string(&path).unwrap();
        assert_eq!(comments(&text), before);
        let again = Store::open(&path).unwrap();
        assert_eq!(
            again.settings().home,
            Home {
                url: "https://example.org/board".into(),
                refresh_sec: 60,
                screen: "sky".into(),
                ..Home::default()
            }
        );
        assert_eq!(again.settings().policy.approval, Approval::Open);
    }

    #[test]
    fn a_bad_change_leaves_the_file_alone() {
        let (_folder, path) = file();
        let mut store = Store::open(&path).unwrap();
        let before = std::fs::read_to_string(&path).unwrap();
        assert!(
            store
                .set(&[("home.url", "file:///etc/passwd".into())])
                .is_err()
        );
        assert!(store.set(&[("home.screen", "nope".into())]).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), before);
        assert_eq!(store.settings().home.url, "");
    }

    #[test]
    fn airplay_is_off_and_its_code_has_four_digits() {
        let (_folder, path) = file();
        let mut store = Store::open(&path).unwrap();
        assert!(!store.settings().airplay.enabled);
        for good in ["0417", ""] {
            store.set(&[("airplay.code", good.into())]).unwrap();
            assert_eq!(store.settings().airplay.code.as_deref(), Some(good));
        }
        for bad in ["417", "04170", "04-7", "four"] {
            assert!(store.set(&[("airplay.code", bad.into())]).is_err(), "{bad}");
        }
        assert!(store.set(&[("airplay.enabled", "on".into())]).is_err());
    }

    #[test]
    fn a_misspelt_setting_is_an_error_and_not_a_surprise() {
        let (_folder, path) = file();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, "nmae = \"TV\"\n").unwrap();
        assert!(Store::open(&path).is_err());
    }

    #[test]
    fn a_place_is_written_down_and_taken_out_again() {
        let (_folder, path) = file();
        let mut store = Store::open(&path).unwrap();
        assert_eq!(store.settings().place(), None);
        let before = std::fs::read_to_string(&path).unwrap();

        let chicago = Place::new(" Chicago ", 41.85003, -87.65005, Some("us")).unwrap();
        store.set_place(Some(&chicago)).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        // Under its explanation, and no finer than a kilometre.
        assert!(
            text.contains(
                "[place]\nname = \"Chicago\"\nlatitude = 41.85\nlongitude = -87.65\ncountry = \"US\"\n"
            ),
            "{text}"
        );
        assert_eq!(store.settings().place(), Some(chicago.clone()));
        assert_eq!(
            Store::open(&path).unwrap().settings().place(),
            Some(chicago)
        );

        // Numbers alone leave nothing of the town behind.
        let nameless = Place::new("", -33.9, 151.2, None).unwrap();
        store.set_place(Some(&nameless)).unwrap();
        let again = Store::open(&path).unwrap();
        assert_eq!(again.settings().place(), Some(nameless));
        assert_eq!(again.settings().place.country, "");

        store.set_place(None).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), before);
        assert_eq!(store.settings().place(), None);
    }

    #[test]
    fn the_relay_of_whoever_starts_it_gives_way_to_its_own() {
        let (_folder, path) = file();
        let mut store = Store::open(&path).unwrap();
        store.usual_relay("relay.example.org".into());
        assert_eq!(store.settings().relay, "relay.example.org");
        store.set(&[("volume", 30.into())]).unwrap();
        assert_eq!(store.settings().relay, "relay.example.org");
        assert_eq!(Store::open(&path).unwrap().settings().relay, "contrail.sh");
        // "" is a choice too: none at all.
        for own in ["", "box.lan"] {
            store.set(&[("relay", own.into())]).unwrap();
            assert_eq!(store.settings().relay, own);
            let mut store = Store::open(&path).unwrap();
            store.usual_relay("relay.example.org".into());
            assert_eq!(store.settings().relay, own);
        }
    }

    #[test]
    fn a_settings_file_from_before_there_was_a_place_gets_one() {
        let (_folder, path) = file();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, "relay = \"\"\n\n[home]\nscreen = \"board\"\n").unwrap();
        let mut store = Store::open(&path).unwrap();
        assert_eq!(store.settings().weather, Weather::default());
        let oslo = Place::new("Oslo", 59.91, 10.75, Some("NO")).unwrap();
        store.set_place(Some(&oslo)).unwrap();
        let after = Store::open(&path).unwrap();
        assert_eq!(after.settings().place(), Some(oslo));
        assert_eq!(after.settings().home.screen, "board");
    }

    #[test]
    fn a_place_by_hand_is_whole_and_on_the_globe() {
        let read = |text: &str| parse(&text.parse::<DocumentMut>().unwrap());
        let place = |text: &str| read(text).map(|settings| settings.place());
        // Whole numbers are numbers too, and the name can be left out.
        let whole = place("[place]\nlatitude = 41\nlongitude = -87.6349\n")
            .unwrap()
            .unwrap();
        assert_eq!(whole.coordinates(), "41.00, -87.63");
        assert_eq!((whole.name.as_str(), whole.country), ("", None));
        assert_eq!(place("[place]\n").unwrap(), None);
        for wrong in [
            "[place]\nlatitude = 41.88\n",
            "[place]\nlongitude = -87.63\n",
            "[place]\nlatitude = 95.0\nlongitude = 3.0\n",
            "[place]\nlatitude = 41.0\nlongitude = 181.0\n",
            "[place]\nlatitude = \"41\"\nlongitude = 3.0\n",
            "[place]\nlatitude = nan\nlongitude = 3.0\n",
            "[place]\nlatitude = 41.0\nlongitude = 3.0\ncountry = \"United States\"\n",
            "[place]\ntown = \"Chicago\"\n",
        ] {
            assert!(read(wrong).is_err(), "{wrong}");
        }
        assert!(Place::new("x", 90.01, 0.0, None).is_none());
        assert!(Place::new("x", 0.0, f64::INFINITY, None).is_none());
    }

    #[test]
    fn the_clock_the_unit_and_the_weather_service_are_checked() {
        let read = |text: &str| parse(&text.parse::<DocumentMut>().unwrap());
        for (text, clock) in [
            ("[home]\nclock = 24\n", Clock::TwentyFour),
            ("[home]\nclock = \"12\"\n", Clock::Twelve),
            ("[home]\nclock = \"auto\"\n", Clock::Auto),
            ("", Clock::Auto),
        ] {
            assert_eq!(read(text).unwrap().home.clock, clock, "{text}");
        }
        assert_eq!(
            read("[weather]\nunit = \"F\"\n").unwrap().weather.unit,
            UnitChoice::F
        );
        let own = "[weather]\nservice = \"http://192.168.1.5:8080/v1/forecast\"\n";
        assert_eq!(
            read(own).unwrap().weather.service,
            "http://192.168.1.5:8080/v1/forecast"
        );
        for wrong in [
            "[home]\nclock = 13\n",
            "[home]\nclock = \"noon\"\n",
            "[weather]\nunit = \"kelvin\"\n",
            "[weather]\nservice = \"api.open-meteo.com\"\n",
            "[weather]\nlookup = \"\"\n",
        ] {
            assert!(read(wrong).is_err(), "{wrong}");
        }
    }

    #[test]
    fn what_the_home_screen_shows_has_defaults_that_an_old_file_gets() {
        let home = Home::default();
        assert!(home.show_name && home.show_clock && !home.show_date);
        assert_eq!((home.weather, home.card), (HomeWeather::Simple, Card::Tall));
        assert_eq!(home.view, Outlook::Turns);

        // As the receiver wrote it before there was any of this.
        let old = "relay = \"contrail.sh\"\nport = 27272\nvolume = 80\n\n[home]\nurl = \"\"\nrefresh_sec = 0\nclock = 24\n\n[place]\n\n[weather]\nunit = \"auto\"\n";
        let (_folder, path) = file();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, old).unwrap();
        let mut store = Store::open(&path).unwrap();
        let as_before = Home {
            clock: Clock::TwentyFour,
            ..Home::default()
        };
        assert_eq!(store.settings().home, as_before);

        // And it takes one of them without losing what it had.
        store.set(&[("home.card", "wide".into())]).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("clock = 24\ncard = \"wide\"\n"), "{text}");
        assert_eq!(
            Store::open(&path).unwrap().settings().home,
            Home {
                card: Card::Wide,
                ..as_before
            }
        );
    }

    #[test]
    fn each_thing_the_home_screen_shows_is_read_kept_and_read_again() {
        let read = |text: &str| parse(&text.parse::<DocumentMut>().unwrap());
        let home = Home::default;
        let each: [(&str, toml_edit::Value, Home); 11] = [
            (
                "show_name",
                false.into(),
                Home {
                    show_name: false,
                    ..home()
                },
            ),
            (
                "show_clock",
                false.into(),
                Home {
                    show_clock: false,
                    ..home()
                },
            ),
            (
                "show_date",
                true.into(),
                Home {
                    show_date: true,
                    ..home()
                },
            ),
            (
                "weather",
                "off".into(),
                Home {
                    weather: HomeWeather::Off,
                    ..home()
                },
            ),
            ("weather", "simple".into(), home()),
            (
                "weather",
                "detailed".into(),
                Home {
                    weather: HomeWeather::Detailed,
                    ..home()
                },
            ),
            ("card", "tall".into(), home()),
            (
                "card",
                "wide".into(),
                Home {
                    card: Card::Wide,
                    ..home()
                },
            ),
            ("view", "turns".into(), home()),
            (
                "view",
                "above".into(),
                Home {
                    view: Outlook::Above,
                    ..home()
                },
            ),
            (
                "view",
                "ground".into(),
                Home {
                    view: Outlook::Ground,
                    ..home()
                },
            ),
        ];
        for (key, value, expected) in each {
            // By hand.
            let by_hand = format!("[home]\n{key} = {value}\n");
            assert_eq!(read(&by_hand).unwrap().home, expected, "{by_hand}");

            // Through the store: the others stay as they were, and so do the comments.
            let (_folder, path) = file();
            let mut store = Store::open(&path).unwrap();
            let lines = std::fs::read_to_string(&path).unwrap().lines().count();
            store.set(&[(&format!("home.{key}"), value)]).unwrap();
            assert_eq!(store.settings().home, expected, "{key}");
            let text = std::fs::read_to_string(&path).unwrap();
            assert_eq!(text.lines().count(), lines, "{key}");
            let again = Store::open(&path).unwrap();
            assert_eq!(again.settings().home, expected, "{key}");
            assert_eq!(
                Settings {
                    home: home(),
                    ..again.settings().clone()
                },
                Settings::default(),
                "{key}"
            );
        }
    }

    #[test]
    fn a_wrong_word_for_what_the_home_screen_shows_is_refused_with_the_right_ones() {
        let read = |text: &str| parse(&text.parse::<DocumentMut>().unwrap());
        let weathers = "expected \"off\", \"simple\" or \"detailed\"";
        let cards = "expected \"tall\" or \"wide\"";
        let views = "expected \"ground\", \"above\" or \"turns\"";
        let switches = "expected true or false";
        for (wrong, right) in [
            ("weather = \"loud\"", weathers),
            ("weather = \"Simple\"", weathers),
            ("weather = \"on\"", weathers),
            ("weather = false", weathers),
            ("weather = 2", weathers),
            ("card = \"square\"", cards),
            ("card = \"\"", cards),
            ("card = true", cards),
            ("view = \"space\"", views),
            ("view = false", views),
            ("show_name = \"on\"", switches),
            ("show_clock = 1", switches),
            ("show_date = \"false\"", switches),
        ] {
            let refused = read(&format!("[home]\n{wrong}\n")).unwrap_err();
            assert!(refused.to_string().contains(right), "{wrong}: {refused}");
        }

        // A change is refused in the same words, and leaves the file alone.
        let (_folder, path) = file();
        let mut store = Store::open(&path).unwrap();
        let before = std::fs::read_to_string(&path).unwrap();
        let changes: [(&str, toml_edit::Value, &str); 4] = [
            ("home.weather", "loud".into(), weathers),
            ("home.card", "square".into(), cards),
            ("home.view", "space".into(), views),
            ("home.show_name", "on".into(), switches),
        ];
        for (key, value, right) in changes {
            let refused = store.set(&[(key, value)]).unwrap_err();
            assert!(refused.to_string().contains(right), "{key}: {refused}");
        }
        assert_eq!(std::fs::read_to_string(&path).unwrap(), before);
        assert_eq!(store.settings().home, Home::default());
    }

    #[test]
    fn an_edit_by_hand_survives_a_change_from_elsewhere() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("receiver.toml");
        let mut running = Store::open(&path).unwrap();
        Store::open(&path)
            .unwrap()
            .set(&[("name", "Meeting room".into())])
            .unwrap();
        running.set(&[("volume", 30.into())]).unwrap();
        let after = Store::open(&path).unwrap();
        assert_eq!(after.settings().name, "Meeting room");
        assert_eq!(after.settings().volume, 30);

        // A name of which others would only see a part is refused, and cut in a file.
        assert!(running.set(&[("name", "n".repeat(65).into())]).is_err());
        assert_eq!(running.settings().name, "Meeting room");
        std::fs::write(&path, format!("name = \"{}\"\n", "é".repeat(40))).unwrap();
        assert_eq!(Store::open(&path).unwrap().settings().name, "é".repeat(32));
        std::fs::write(&path, "name = \"Meeting room\"\n").unwrap();

        // A file that makes no sense is not taken over.
        std::fs::write(&path, "volume = 900\n").unwrap();
        running.set(&[("volume", 40.into())]).unwrap();
        assert_eq!(Store::open(&path).unwrap().settings().name, "Meeting room");
    }
}
