//! Settings. They live in one TOML file that people edit by hand and that the
//! local API writes to, so changes keep the comments and the order of the file.

use std::path::{Path, PathBuf};

use anyhow::Context;
use serde::{Deserialize, Serialize};
use toml_edit::{DocumentMut, Item, Table, value};

pub const DEFAULT_PORT: u16 = 27272;
pub const HOME_SCREENS: [&str; 3] = ["sky", "board", "chart"];

/// Where the weather comes from and where towns are looked up, unless the owner runs
/// a copy of their own.
pub const OPEN_METEO: &str = "https://api.open-meteo.com/v1/forecast";
pub const OPEN_METEO_PLACES: &str = "https://geocoding-api.open-meteo.com/v1/search";

/// Whether this is a small computer, such as a Raspberry Pi with 1 GB. What is sold
/// as 1 GB reports a little less, and what is sold as 2 GB a little less than that.
pub fn little_memory() -> bool {
    const LITTLE: u64 = 1_500_000;
    let memory = std::fs::read_to_string("/proc/meminfo").unwrap_or_default();
    let total = memory.lines().find_map(|line| {
        line.strip_prefix("MemTotal:")?
            .trim()
            .strip_suffix(" kB")?
            .parse::<u64>()
            .ok()
    });
    total.is_some_and(|kilobytes| kilobytes < LITTLE)
}

/// Sky takes about 200 MB more than the others, which a small Raspberry Pi does not have.
fn default_screen() -> &'static str {
    if little_memory() { "board" } else { "sky" }
}

const TEMPLATE: &str = include_str!("../receiver.example.toml");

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
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Home {
    /// Someone else's page. Empty for one of ours.
    pub url: String,
    pub refresh_sec: u32,
    pub screen: String,
    pub clock: Clock,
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
        })
    }

    pub fn settings(&self) -> &Settings {
        &self.settings
    }

    /// Changes one setting, such as `home.url`, and writes the file.
    pub fn set(&mut self, changes: &[(&str, toml_edit::Value)]) -> anyhow::Result<()> {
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
        let settings = parse(&document)?;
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
    let settings: Settings = toml_edit::de::from_document(document.clone())?;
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
                clock: Clock::Auto,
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

        // A file that makes no sense is not taken over.
        std::fs::write(&path, "volume = 900\n").unwrap();
        running.set(&[("volume", 40.into())]).unwrap();
        assert_eq!(Store::open(&path).unwrap().settings().name, "Meeting room");
    }
}
