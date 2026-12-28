//! A pretend Cast device to try a sender with.
//!
//!     cargo run -p contrail-cast-standin -- "Pretend TV" [port]

use std::time::Duration;

use contrail_cast_standin::{Options, StandIn};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut words = std::env::args().skip(1);
    let name = words.next().unwrap_or_else(|| "Pretend TV".to_owned());
    let port = words.next().map_or(Ok(0), |port| port.parse())?;
    let mut device = StandIn::start(Options {
        port,
        ..Options::default()
    })
    .await?;
    let port = device.address.port();

    device.announce(&name)?;
    println!(
        "{name} is a pretend device on port {port}. It plays nothing and only counts the seconds."
    );

    let mut shown = String::new();
    let mut time = tokio::time::interval(Duration::from_millis(500));
    loop {
        tokio::select! {
            _ = tokio::signal::ctrl_c() => return Ok(()),
            _ = time.tick() => {
                let showing = device.showing();
                let state = showing.split(" at ").next().unwrap_or_default();
                if state != shown {
                    println!("{showing}");
                    shown = state.to_owned();
                }
            }
        }
    }
}
