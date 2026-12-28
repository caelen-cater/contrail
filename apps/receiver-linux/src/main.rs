use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr};
use std::process::ExitCode;
use std::sync::Arc;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use anyhow::Context;
use contrail_core::identity::Identity;
use contrail_core::receiver::Receiver;
use contrail_core::rng::Rng;
use contrail_receiver::airplay::AirPlay;
use contrail_receiver::app::{App, Inbox, Parts};
use contrail_receiver::cli::{self, Command, Display, Options, Paths};
use contrail_receiver::config::Store;
use contrail_receiver::engine;
use contrail_receiver::media::{self, Player, Volume};
use contrail_receiver::nearby::Nearby;
use contrail_receiver::serve;
use contrail_receiver::stage::{self, Kind, Order, StageEvent, StageOptions, Started};
use contrail_receiver::state::StateFolder;
use contrail_receiver::view::View;
use contrail_receiver::weather;
use contrail_receiver::web::{self, Web};
use contrail_receiver::wire::Wire;
use socket2::{Domain, Socket, Type};
use tokio::net::TcpListener;
use tokio::sync::{mpsc, oneshot, watch};
use tracing_subscriber::EnvFilter;

fn main() -> ExitCode {
    let result =
        cli::parse(std::env::args_os().skip(1)).and_then(|(command, paths)| match command {
            Command::Run(options) => run(options, &paths),
            other => cli::carry_out(&other, &paths),
        });
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("contrail-receiver: {error:#}");
            ExitCode::FAILURE
        }
    }
}

fn run(options: Options, paths: &Paths) -> anyhow::Result<()> {
    let filter =
        EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info,mdns_sd=warn"));
    tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_target(false)
        .with_writer(std::io::stderr)
        .init();
    let kind = choose(options.display)?;
    stage::prepare(kind)?;
    media::init().context("GStreamer did not start")?;
    gstrsrtp::plugin_register_static().context("GStreamer did not take the RTP plugin")?;

    let mut settings = Store::open(&paths.config)?;
    let given = [("relay", options.relay), ("name", options.name)];
    let given: Vec<(&str, toml_edit::Value)> = given
        .into_iter()
        .filter_map(|(key, value)| Some((key, value?.into())))
        .collect();
    if !given.is_empty() {
        settings.set(&given)?;
    }
    if let Some(relay) = options.usual_relay {
        settings.usual_relay(relay);
    }
    let state = StateFolder::open(&paths.state)?;
    let api_token: Arc<str> = state.api_key()?.into();
    let ui_key: Arc<str> = Rng::system()
        .bytes::<16>()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>()
        .into();

    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()?;
    let (listener, address) = runtime.block_on(listen(settings.settings().port))?;
    tracing::info!(
        "settings: http://localhost:{} (key: contrail-receiver key)",
        address.port()
    );
    state.save_port(address.port())?;
    let folder = state.clone();

    // The UI page loads before the engine is up, so there is something to show from the start.
    let (asks, asks_inbox) = mpsc::unbounded_channel();
    let first = serde_json::to_string(&View::new(settings.settings()))?;
    let (ui, ui_state) = watch::channel(Arc::from(first));
    let router = web::router(Web {
        asks,
        ui: ui_state,
        api_token,
        ui_key: ui_key.clone(),
    });
    runtime.spawn(serve::serve(listener, router));

    let (events, stage_events) = mpsc::unbounded_channel();
    let (ready, started) = oneshot::channel::<Started>();
    let until_input_ends = options.until_input_ends;
    let app = runtime.spawn(async move {
        let Ok(started) = started.await else {
            return Ok(());
        };
        let control = started.control.clone();
        let result = drive(
            started,
            settings,
            state,
            ui,
            address,
            Told {
                asks: asks_inbox,
                stage: stage_events,
                until_input_ends,
            },
        )
        .await;
        control(Order::Quit);
        result
    });

    let shown = stage::run(
        kind,
        StageOptions {
            ui_url: format!("http://127.0.0.1:{}/ui/?k={ui_key}", address.port()),
            fullscreen: !options.windowed,
            events,
            ready: Box::new(move |started| {
                let _ = ready.send(started);
            }),
        },
    );
    let driven = runtime.block_on(app)?;
    folder.forget_port(address.port());
    shown.and(driven)
}

/// What tells the receiver to do something, and to stop.
struct Told {
    asks: mpsc::UnboundedReceiver<web::Ask>,
    stage: mpsc::UnboundedReceiver<StageEvent>,
    until_input_ends: bool,
}

/// Builds the engine and the player, and runs them until someone says stop.
async fn drive(
    started: Started,
    settings: Store,
    state: StateFolder,
    ui: watch::Sender<Arc<str>>,
    address: SocketAddr,
    told: Told,
) -> anyhow::Result<()> {
    let chosen = settings.settings().clone();
    let decoders = media::probe();
    tracing::info!(video = %decoders.0.iter().map(|d| format!("{} ({})", d.codec.name(), d.element)).collect::<Vec<_>>().join(", "), "can decode");

    let identity = match state.identity()? {
        Some(bytes) => Identity::from_bytes(&bytes).context("the identity file is damaged. Without it this display is a new one: delete the state folder to start over")?,
        None => {
            let identity = Identity::generate();
            state.save_identity(&identity.to_bytes())?;
            identity
        }
    };
    let relay = (!chosen.relay.is_empty())
        .then(|| contrail_core::address::RelayAddress::parse(&chosen.relay))
        .transpose()
        .context("the relay setting is not an address")?;
    let host = relay
        .as_ref()
        .map(contrail_core::address::RelayAddress::host_value);

    let (wire_events, wire_inbox) = mpsc::unbounded_channel();
    let wire = Wire::new(wire_events, host.as_deref(), chosen.relay_ca.as_deref())?;
    let (weather_answers, weather_inbox) = mpsc::unbounded_channel();
    let forecasts = weather::Service::new(weather_answers, chosen.relay_ca.as_deref());
    let (media_events, media_inbox) = mpsc::unbounded_channel();
    let profile = engine::profile(&chosen.name, &decoders, started.size);
    let player = Player::new(
        started.output.clone(),
        decoders,
        Volume {
            level: chosen.volume,
            muted: false,
        },
        media_events,
    );

    let (airplay_events, airplay_inbox) = mpsc::unbounded_channel();
    // In a Flatpak it could neither find nor start a program of the owner's.
    let airplay = (cfg!(all(feature = "airplay", target_os = "linux"))
        && !std::path::Path::new("/.flatpak-info").exists())
    .then(|| AirPlay::new(state.folder("airplay"), started.size, airplay_events));

    let clock = Instant::now();
    let unix = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    let engine_settings = engine::settings(&chosen, engine::addresses(address.port()))?;
    let build = |stored: Option<&[u8]>| {
        Receiver::new(
            identity.clone(),
            profile.clone(),
            engine_settings.clone(),
            stored,
            0,
            unix,
        )
    };
    let engine = match build(state.engine()?.as_deref()) {
        Ok(engine) => engine,
        Err(error) => {
            tracing::error!(%error, "remembered devices are lost and have to use the code again");
            build(None).context("the engine did not start")?
        }
    };

    let parts = Parts {
        engine,
        settings,
        state,
        player: Arc::new(player),
        control: started.control,
        layering: started.layering,
        other_pages: started.other_pages,
        ui,
        wire,
        forecasts,
        nearby: Nearby::start(address.port()),
        airplay,
        address,
        started: clock,
    };
    let inbox = Inbox {
        asks: told.asks,
        media: media_inbox,
        stage: told.stage,
        wire: wire_inbox,
        weather: weather_inbox,
        airplay: airplay_inbox,
    };
    let stop = async move {
        tokio::select! {
            () = signals::stop() => {}
            () = end_of_input(), if told.until_input_ends => {}
        }
    };
    App::new(parts).run(inbox, stop).await;
    Ok(())
}

/// Whoever started us has closed it, or is gone. The runtime would wait for a read of its
/// own when the window is closed first, so a plain thread does it.
async fn end_of_input() {
    let (ended, end) = oneshot::channel();
    let read = move || {
        let _ = std::io::copy(&mut std::io::stdin().lock(), &mut std::io::sink());
        let _ = ended.send(());
    };
    if std::thread::Builder::new().spawn(read).is_err() || end.await.is_err() {
        std::future::pending().await
    }
}

#[cfg(unix)]
mod signals {
    use tokio::signal::unix::{SignalKind, signal};

    pub async fn stop() {
        let wait = |kind| async move {
            match signal(kind) {
                Ok(mut signal) => signal.recv().await,
                Err(_) => std::future::pending().await,
            }
        };
        tokio::select! {
            _ = wait(SignalKind::terminate()) => {}
            _ = wait(SignalKind::interrupt()) => {}
            _ = wait(SignalKind::hangup()) => {}
        }
    }
}

#[cfg(windows)]
mod signals {
    use tokio::signal::windows;

    pub async fn stop() {
        let (Ok(mut interrupt), Ok(mut close), Ok(mut shutdown)) = (
            windows::ctrl_c(),
            windows::ctrl_close(),
            windows::ctrl_shutdown(),
        ) else {
            return std::future::pending().await;
        };
        tokio::select! {
            _ = interrupt.recv() => {}
            _ = close.recv() => {}
            _ = shutdown.recv() => {}
        }
    }
}

fn choose(display: Display) -> anyhow::Result<Kind> {
    let has_desktop = cfg!(windows)
        || std::env::var_os("WAYLAND_DISPLAY").is_some()
        || std::env::var_os("DISPLAY").is_some();
    match display {
        Display::Window => Ok(Kind::Desktop),
        Display::Kiosk => Ok(Kind::Kiosk),
        Display::Headless => Ok(Kind::Headless),
        Display::Auto if !has_desktop => anyhow::bail!(
            "there is no display here. On a small computer without a desktop, see packaging/README.md"
        ),
        Display::Auto if cfg!(any(windows, feature = "desktop")) => Ok(Kind::Desktop),
        Display::Auto => Ok(Kind::Kiosk),
    }
}

/// The port from the settings, or any other when something else has it.
async fn listen(port: u16) -> anyhow::Result<(TcpListener, SocketAddr)> {
    for port in [port, 0] {
        for ip in [Ipv6Addr::UNSPECIFIED.into(), Ipv4Addr::UNSPECIFIED.into()] {
            match bind(SocketAddr::new(ip, port)) {
                Ok(listener) => {
                    let address = listener.local_addr()?;
                    return Ok((listener, address));
                }
                Err(error) if error.kind() == std::io::ErrorKind::AddrInUse => {
                    tracing::warn!(
                        "another program uses port {port}, so this display takes another one"
                    );
                    break;
                }
                // A machine without IPv6.
                Err(_) => {}
            }
        }
    }
    anyhow::bail!("could not listen on port {port}")
}

/// Takes IPv4 on an IPv6 socket as well. Linux does that by itself, and Windows only when
/// it is asked.
fn bind(address: SocketAddr) -> std::io::Result<TcpListener> {
    let socket = Socket::new(Domain::for_address(address), Type::STREAM, None)?;
    if address.is_ipv6() {
        socket.set_only_v6(false)?;
    }
    // On Windows this would let two programs have the same port.
    #[cfg(unix)]
    socket.set_reuse_address(true)?;
    socket.bind(&address.into())?;
    socket.listen(1024)?;
    socket.set_nonblocking(true)?;
    TcpListener::from_std(socket.into())
}
