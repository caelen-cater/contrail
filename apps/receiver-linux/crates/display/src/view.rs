//! What the UI page is told (ui/README.md).

use qrcode::{Color, EcLevel, QrCode};
use serde::Serialize;

use crate::config::{self, Corner, Degrees, Settings, Size};
use crate::weather::Report;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub name: String,
    pub layer: Layer,
    pub screen: String,
    pub phase: &'static str,
    pub video: &'static str,
    pub pairing: Pairing,
    pub cast: Option<Cast>,
    pub approval: Option<Approval>,
    pub overlay: Corners,
    pub notice: Option<Notice>,
    pub input: bool,
    pub clock: Clock,
    pub place: Option<Place>,
    pub weather: Option<Report>,
    pub show: Show,
    /// A computer that cannot draw the living sky: the page shows finished pictures.
    pub lite: bool,
}

/// What the owner wants on the home screen. Whether there is any weather to show is
/// not said here: `weather` is empty until there is a place.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Show {
    pub name: bool,
    pub clock: bool,
    pub date: bool,
    pub weather: config::HomeWeather,
    pub card: config::Card,
    pub view: config::Outlook,
}

impl From<&config::Home> for Show {
    fn from(home: &config::Home) -> Self {
        Self {
            name: home.show_name,
            clock: home.show_clock,
            date: home.show_date,
            weather: home.weather,
            card: home.card,
            view: home.view,
        }
    }
}

/// How the display writes the time. Empty when the page is to go by its language.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Clock {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hour12: Option<bool>,
}

impl From<config::Clock> for Clock {
    fn from(clock: config::Clock) -> Self {
        Self {
            hour12: match clock {
                config::Clock::Auto => None,
                config::Clock::Twelve => Some(true),
                config::Clock::TwentyFour => Some(false),
            },
        }
    }
}

/// Where the display is: for the sun and the moon, and to say whose weather it is.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Place {
    /// Empty when the owner gave only numbers.
    pub name: String,
    pub lat: Degrees,
    pub lon: Degrees,
}

impl Place {
    pub fn of(settings: &Settings) -> Option<Self> {
        settings.place().map(|place| Self {
            name: place.name,
            lat: place.lat,
            lon: place.lon,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Layer {
    Full,
    Overlay,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Pairing {
    /// The public and the secret half.
    pub code: Option<[String; 2]>,
    pub site: Option<String>,
    pub url: Option<String>,
    pub qr: Option<Qr>,
    pub problem: Option<Problem>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Problem {
    /// The relay cannot be reached.
    Offline,
    /// Too many wrong codes.
    Locked,
    /// Just started.
    Connecting,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Cast {
    pub mode: String,
    pub title: Option<String>,
    pub by: String,
    pub state: String,
    /// There is no picture, so the page says what is playing.
    pub sound: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Approval {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub method: &'static str,
    pub number: Option<String>,
    /// Unix milliseconds.
    pub expires_at: u64,
    pub waiting: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Corners {
    /// Whether the small code is there now.
    pub show: bool,
    pub corner: Corner,
    pub size: Size,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Notice {
    pub tone: &'static str,
    pub text: String,
}

/// A QR code as rows of `0` and `1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Qr {
    pub size: usize,
    pub rows: Vec<String>,
}

impl Qr {
    /// Level M survives glare and a bad angle, and still has large modules at this length.
    pub fn new(text: &str) -> Option<Self> {
        let code = QrCode::with_error_correction_level(text, EcLevel::M).ok()?;
        let size = code.width();
        let colours = code.to_colors();
        let rows = colours.chunks(size).map(|row| {
            row.iter()
                .map(|c| if *c == Color::Dark { '1' } else { '0' })
                .collect()
        });
        Some(Self {
            size,
            rows: rows.collect(),
        })
    }
}

impl View {
    pub fn new(settings: &Settings) -> Self {
        Self {
            name: settings.name.clone(),
            layer: Layer::Full,
            screen: settings.home.screen.clone(),
            phase: "home",
            video: "below",
            pairing: Pairing {
                problem: Some(Problem::Connecting),
                ..Pairing::default()
            },
            cast: None,
            approval: None,
            overlay: Corners {
                show: false,
                corner: settings.overlay.corner,
                size: settings.overlay.size,
            },
            notice: None,
            input: false,
            clock: settings.home.clock.into(),
            place: Place::of(settings),
            weather: None,
            show: (&settings.home).into(),
            lite: config::weak(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pairing_link_makes_a_code_of_readable_size() {
        let qr = Qr::new(
            "https://contrail.sh/c/mfrggzdfmztwq2lknnwg?r=contrail.sh#k=3q2-7wAAAAAAAAAAAAAAAA",
        )
        .unwrap();
        assert_eq!((qr.size, qr.rows.len()), (37, 37));
        assert!(
            qr.rows
                .iter()
                .all(|row| row.len() == 37 && row.bytes().all(|b| b == b'0' || b == b'1'))
        );
        assert!(qr.rows[0].starts_with("1111111"), "no finder pattern");
    }

    #[test]
    fn the_page_gets_the_names_it_knows() {
        let json = serde_json::to_value(View::new(&Settings {
            name: "TV".into(),
            ..Settings::default()
        }))
        .unwrap();
        assert_eq!(json["layer"], "full");
        assert_eq!(json["pairing"]["problem"], "connecting");
        assert_eq!(json["overlay"]["corner"], "bottom-right");
        assert!(json["pairing"]["code"].is_null());
    }

    #[test]
    fn a_display_that_was_told_nothing_knows_no_place_and_no_weather() {
        let json = serde_json::to_value(View::new(&Settings::default())).unwrap();
        assert!(json["place"].is_null() && json["weather"].is_null());
        assert_eq!(json["clock"], serde_json::json!({}));
        assert!(json["lite"].is_boolean());
    }

    #[test]
    fn the_page_is_told_what_its_owner_wants_to_see() {
        let mut settings = Settings::default();
        let json = serde_json::to_value(View::new(&settings)).unwrap();
        assert_eq!(
            json["show"],
            serde_json::json!({
                "name": true, "clock": true, "date": false, "weather": "simple", "card": "tall", "view": "ground",
            })
        );
        // What is wanted is one thing and what there is another: no place, so no weather.
        assert!(json["weather"].is_null());

        settings.home = config::Home {
            show_name: false,
            show_clock: false,
            show_date: true,
            weather: config::HomeWeather::Detailed,
            card: config::Card::Wide,
            view: config::Outlook::Turns,
            ..config::Home::default()
        };
        let json = serde_json::to_value(View::new(&settings)).unwrap();
        assert_eq!(
            json["show"],
            serde_json::json!({
                "name": false, "clock": false, "date": true, "weather": "detailed", "card": "wide", "view": "turns",
            })
        );
        // Hidden is not gone: the chart draws its map from the name.
        assert_eq!(json["name"], settings.name);

        settings.home.weather = config::HomeWeather::Off;
        let json = serde_json::to_value(View::new(&settings)).unwrap();
        assert_eq!(json["show"]["weather"], "off");
    }

    #[test]
    fn the_page_is_told_the_place_and_how_to_write_the_time() {
        let mut settings = Settings::default();
        settings.home.clock = config::Clock::TwentyFour;
        settings.place = config::Whereabouts {
            name: "Chicago".into(),
            latitude: Degrees::new(41.8781),
            longitude: Degrees::new(-87.6298),
            country: "US".into(),
        };
        let json = serde_json::to_value(View::new(&settings)).unwrap();
        assert_eq!(json["clock"], serde_json::json!({ "hour12": false }));
        assert_eq!(
            json["place"],
            serde_json::json!({ "name": "Chicago", "lat": 41.88, "lon": -87.63 })
        );
    }
}
