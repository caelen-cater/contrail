//! A pretend Cast device to try a sender with.
//!
//!     cargo run -p contrail-cast-standin -- "Pretend TV" [port]

use std::time::Duration;

use contrail_cast_standin::{Options, StandIn};
use mdns_sd::{ServiceDaemon, ServiceInfo};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut words = std::env::args().skip(1);
    let name = words.next().unwrap_or_else(|| "Pretend TV".to_owned());
    let port = words.next().map_or(Ok(0), |port| port.parse())?;
    let device = StandIn::start(Options {
        port,
        ..Options::default()
    })
    .await?;
    let port = device.address.port();

    let daemon = ServiceDaemon::new()?;
    let id = format!("pretend{port:05}");
    // Video and sound, as `ca` of a Chromecast says it.
    let txt = [
        ("id", id.as_str()),
        ("fn", &name),
        ("md", "Stand-in"),
        ("ca", "5"),
        ("ve", "05"),
    ];
    let host = format!("{id}.local.");
    let service = ServiceInfo::new("_googlecast._tcp.local.", &id, &host, "", port, &txt[..])?;
    let service = service.enable_addr_auto();
    let full_name = service.get_fullname().to_owned();
    daemon.register(service)?;
    println!(
        "{name} is a pretend device on port {port}. It plays nothing and only counts the seconds."
    );

    let mut shown = String::new();
    let mut time = tokio::time::interval(Duration::from_millis(500));
    loop {
        tokio::select! {
            _ = tokio::signal::ctrl_c() => break,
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
    let _ = daemon.unregister(&full_name)?.recv_async().await;
    Ok(())
}
