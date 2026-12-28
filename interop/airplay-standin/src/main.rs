//! A pretend AirPlay device to try a sender with.
//!
//!     cargo run -p contrail-airplay-standin -- "Pretend TV" [code]

use std::time::Duration;

use contrail_airplay_standin::{Door, Options, StandIn};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut words = std::env::args().skip(1);
    let name = words.next().unwrap_or_else(|| "Pretend TV".to_owned());
    let mut device = StandIn::start(Options {
        door: words.next().map_or(Door::Everybody, Door::Code),
        ..Options::default()
    })
    .await?;
    let port = device.address.port();
    if let Err(error) = device.announce(&name) {
        eprintln!("It can only be found by its address: {error}");
    }
    println!(
        "{name} is a pretend device on port {port}. It plays nothing and only counts the seconds."
    );

    let mut shown = String::new();
    let mut time = tokio::time::interval(Duration::from_millis(500));
    loop {
        tokio::select! {
            _ = tokio::signal::ctrl_c() => return Ok(()),
            _ = time.tick() => {
                let showing = match (device.code(), device.plays(), device.pictures().is_empty()) {
                    (Some(code), ..) => format!("its code, {code}"),
                    (_, Some(url), _) => url,
                    (_, _, false) => "a live screen".to_owned(),
                    _ => "its home screen".to_owned(),
                };
                if showing != shown {
                    println!("It shows {showing}");
                    shown = showing;
                }
            }
        }
    }
}
