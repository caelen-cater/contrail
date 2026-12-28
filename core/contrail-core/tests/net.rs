//! The engines over real sockets on this machine, and whom TLS believes.
//!
//! The conformance suite drives the relay side of this through `contrail-testkit`.
#![cfg(feature = "net")]
#![allow(clippy::unwrap_used)]

use std::{
    convert::Infallible,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::{Arc, Mutex},
    time::Duration,
};

use contrail_core::{
    Millis,
    address::RelayAddress,
    api::HttpRequest,
    backend::{
        Backend, BackendError, BackendEvent, Cast, Command, Connection, ConnectionState, Device,
        Hub, Playback, Wake, contrail,
    },
    discovery::Discovered,
    identity::Identity,
    ids::SessionId,
    message::{Body, ByeReason, ErrorCode, Mode, PairState, PlaybackState, SessionOpen},
    net::{
        HubUpdate, Net, ReceiverHandle, SenderHandle, SenderUpdate, TlsOptions, bind, serve_direct,
    },
    pairing::PairingLink,
    receiver::{
        Approval, PlayerOrder, PlayerState, PlayerUpdate, Policy, Receiver, ReceiverEvent, Settings,
    },
    sender::{Failure, Path, Phase, SenderEvent, SenderLink, Target},
};
use contrail_testkit::profile;
use futures_util::{SinkExt, StreamExt};
use http_body_util::Full;
use hyper::{Request, Response, body::Bytes, body::Incoming, service::service_fn};
use hyper_util::rt::TokioIo;
use sha2::{Digest, Sha256};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::mpsc::UnboundedReceiver,
    time::timeout,
};
use tokio_rustls::{TlsAcceptor, rustls};
use tokio_tungstenite::{
    WebSocketStream, client_async,
    tungstenite::{Message, handshake::derive_accept_key, protocol::Role},
};

const PATIENCE: Duration = Duration::from_secs(10);

/// Waits for the update that fits, and gives what it was turned into.
async fn wait<U, T>(updates: &mut UnboundedReceiver<U>, mut fits: impl FnMut(U) -> Option<T>) -> T {
    let wait = async {
        loop {
            if let Some(found) = fits(updates.recv().await.expect("the engine is running")) {
                return found;
            }
        }
    };
    timeout(PATIENCE, wait)
        .await
        .expect("it happens within ten seconds")
}

fn phase(phase: Phase) -> impl FnMut(SenderUpdate) -> Option<()> {
    move |update| (update == SenderUpdate::Event(SenderEvent::Phase(phase))).then_some(())
}

fn receiver(net: &Net, port: u16) -> (ReceiverHandle, UnboundedReceiver<ReceiverEvent>) {
    let settings = Settings {
        addresses: vec![format!("127.0.0.1:{port}")],
        policy: Policy {
            approval: Approval::Open,
            ..Policy::default()
        },
        ..Settings::default()
    };
    let make = move |now| {
        Receiver::new(
            Identity::generate(),
            profile("Kitchen TV"),
            settings,
            None,
            now,
            0,
        )
        .unwrap()
    };
    net.run_receiver(make, |_| {})
}

async fn sender(
    net: &Net,
    receiver: &ReceiverHandle,
) -> (SenderHandle, UnboundedReceiver<SenderUpdate>) {
    let url = receiver
        .with(|receiver, _| receiver.offer().url)
        .await
        .unwrap()
        .unwrap();
    let target = Target::Link(PairingLink::parse(&url).unwrap());
    net.run_sender(move |now| SenderLink::new(Identity::generate(), profile("phone"), target, now))
}

#[tokio::test(flavor = "multi_thread")]
async fn a_cast_over_a_direct_connection() {
    let net = Net::new(&TlsOptions::default()).unwrap();
    let listener = bind(0).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let (receiver, mut events) = receiver(&net, port);
    let server = tokio::spawn(serve_direct(listener, receiver.clone()));
    let (sender, mut updates) = sender(&net, &receiver).await;
    let mut path = None;
    wait(&mut updates, |update| {
        if let SenderUpdate::Event(SenderEvent::Path(found)) = &update {
            path = Some(*found);
        }
        phase(Phase::Ready)(update)
    })
    .await;
    assert_eq!(path, Some(Path::Direct));

    let open = SessionOpen {
        sid: SessionId::parse("session-1").unwrap(),
        mode: Mode::Url,
        takeover: None,
        title: None,
    };
    let id = sender.send(Body::SessionOpen(open)).await.unwrap();
    let answer = wait(&mut updates, |update| match update {
        SenderUpdate::Event(SenderEvent::Answer {
            id: answered,
            result,
        }) if answered == id => Some(result),
        _ => None,
    });
    assert_eq!(answer.await, Ok(Body::Ok));
    wait(&mut events, |event| {
        matches!(event, ReceiverEvent::Player(_)).then_some(())
    })
    .await;

    // The last handle is dropped, the receiver says goodbye, and the guest is told.
    server.abort();
    let _ = server.await;
    drop(receiver);
    wait(&mut updates, phase(Phase::Reconnecting)).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_port_shared_with_an_http_server() {
    let net = Net::new(&TlsOptions::default()).unwrap();
    let listener = bind(0).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let (receiver, _events) = receiver(&net, port);
    let handle = receiver.clone();
    let server = tokio::spawn(async move {
        loop {
            let (stream, _) = listener.accept().await.unwrap();
            let handle = handle.clone();
            let service = service_fn(move |mut request: Request<Incoming>| {
                let handle = handle.clone();
                async move {
                    let mut response = Response::new(Full::new(Bytes::from("local API")));
                    if request.uri().path() == "/v1/ws" {
                        let key = request.headers()["sec-websocket-key"].as_bytes();
                        let accept = derive_accept_key(key).parse().unwrap();
                        *response.status_mut() = hyper::StatusCode::SWITCHING_PROTOCOLS;
                        let headers = response.headers_mut();
                        headers.insert("upgrade", "websocket".parse().unwrap());
                        headers.insert("connection", "Upgrade".parse().unwrap());
                        headers.insert("sec-websocket-accept", accept);
                        tokio::spawn(async move {
                            let upgraded = hyper::upgrade::on(&mut request).await.unwrap();
                            let stream = TokioIo::new(upgraded);
                            handle.accept(
                                WebSocketStream::from_raw_socket(stream, Role::Server, None).await,
                            );
                        });
                    }
                    Ok::<_, Infallible>(response)
                }
            });
            tokio::spawn(
                hyper::server::conn::http1::Builder::new()
                    .serve_connection(TokioIo::new(stream), service)
                    .with_upgrades(),
            );
        }
    });
    let (_sender, mut updates) = sender(&net, &receiver).await;
    wait(&mut updates, phase(Phase::Ready)).await;
    let page = net
        .http(&get(&format!("http://127.0.0.1:{port}/v1/status")))
        .await
        .unwrap();
    assert_eq!(
        (page.status, page.body.as_slice()),
        (200, b"local API".as_slice())
    );
    server.abort();
}

#[tokio::test(flavor = "multi_thread")]
async fn the_direct_port_takes_nothing_but_what_it_is_for() {
    let net = Net::new(&TlsOptions::default()).unwrap();
    let listener = bind(0).await.unwrap();
    let address = SocketAddr::from(([127, 0, 0, 1], listener.local_addr().unwrap().port()));
    let (receiver, _events) = receiver(&net, address.port());
    tokio::spawn(serve_direct(listener, receiver.clone()));

    let mut stream = TcpStream::connect(address).await.unwrap();
    let other = "GET /v1/status HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n";
    stream.write_all(other.as_bytes()).await.unwrap();
    let mut answer = vec![0; 12];
    stream.read_exact(&mut answer).await.unwrap();
    assert_eq!(answer, b"HTTP/1.1 404");

    let connect = || async {
        let stream = TcpStream::connect(address).await.unwrap();
        client_async(format!("ws://{address}/v1/ws"), stream)
            .await
            .unwrap()
            .0
    };
    let mut socket = connect().await;
    socket.send(Message::Text("ping".into())).await.unwrap();
    assert_eq!(
        socket.next().await.unwrap().unwrap(),
        Message::Text("pong".into())
    );
    let sent = [
        (Message::Text("hello".into()), 4000),
        (Message::Binary(vec![1, 2, 3].into()), 4000),
        (Message::Binary(vec![0; 65_537].into()), 4009),
        (Message::Binary(vec![0; 200_000].into()), 4009),
    ];
    for (message, code) in sent {
        let mut socket = connect().await;
        socket.send(message).await.unwrap();
        let closed = timeout(PATIENCE, socket.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let Message::Close(Some(frame)) = closed else {
            panic!("{closed:?}")
        };
        assert_eq!(u16::from(frame.code), code);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn nobody_at_the_address_is_said_in_time() {
    let net = Net::new(&TlsOptions::default()).unwrap();
    // A port that nobody listens on any more.
    let port = bind(0).await.unwrap().local_addr().unwrap().port();
    let (receiver, _events) = receiver(&net, port);
    let (sender, mut updates) = sender(&net, &receiver).await;
    // The clock belongs to the engine, so the test only has to turn it.
    sender
        .with(|link, now| link.tick(now + 60_000))
        .await
        .unwrap();
    let failure = wait(&mut updates, |update| match update {
        SenderUpdate::Event(SenderEvent::Ended(failure)) => Some(failure),
        _ => None,
    });
    assert_eq!(failure.await, Failure::Offline);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_refusal_and_a_goodbye_reach_the_other_side() {
    let net = Net::new(&TlsOptions::default()).unwrap();
    let listener = bind(0).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let (receiver, mut events) = receiver(&net, port);
    tokio::spawn(serve_direct(listener, receiver.clone()));
    receiver
        .with(|receiver, now| receiver.set_policy(now, Policy::default()))
        .await
        .unwrap();
    let (_sender, mut updates) = sender(&net, &receiver).await;
    let prompt = wait(&mut events, |event| match event {
        ReceiverEvent::Prompt(prompt) => Some(prompt.id),
        _ => None,
    });
    let prompt = prompt.await;
    assert!(
        receiver
            .with(move |r, now| r.answer(now, prompt, true, Some(true)))
            .await
            .unwrap()
    );
    wait(&mut updates, phase(Phase::Ready)).await;
    let device = receiver
        .with(|receiver, _| receiver.devices().remove(0).id)
        .await
        .unwrap();
    assert!(
        receiver
            .with(move |r, now| r.forget_device(now, &device))
            .await
            .unwrap()
    );
    let mut forgotten = false;
    let ended = wait(&mut updates, |update| match update {
        SenderUpdate::Forget(_) => {
            forgotten = true;
            None
        }
        SenderUpdate::Event(SenderEvent::Approval(PairState::Denied { .. })) => {
            panic!("it was accepted")
        }
        SenderUpdate::Event(SenderEvent::Ended(failure)) => Some(failure),
        _ => None,
    });
    assert_eq!(ended.await, Failure::Closed(ByeReason::Forgotten));
    assert!(forgotten);
}

// ---------------------------------------------------------------- certificates

fn get(url: &str) -> HttpRequest {
    HttpRequest {
        id: 0,
        method: "GET".to_owned(),
        url: url.to_owned(),
        bearer: None,
        body: None,
    }
}

/// A relay's well-known page over TLS, with a certificate for `relay.test` and
/// `localhost` that nobody else knows. Gives its port, and the certificate.
async fn https_server() -> (u16, rcgen::Certificate) {
    let names = vec!["localhost".to_owned(), "relay.test".to_owned()];
    let made = rcgen::generate_simple_self_signed(names).unwrap();
    let key = rustls::pki_types::PrivateKeyDer::try_from(made.signing_key.serialize_der()).unwrap();
    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let config = rustls::ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(vec![made.cert.der().clone()], key)
        .unwrap();
    let acceptor = TlsAcceptor::from(Arc::new(config));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        loop {
            let (stream, _) = listener.accept().await.unwrap();
            let acceptor = acceptor.clone();
            tokio::spawn(async move {
                let Ok(mut stream) = acceptor.accept(stream).await else {
                    return;
                };
                let mut request = [0; 1024];
                let _ = stream.read(&mut request).await;
                let body = r#"{"software":"x/1","protocol":[1],"host":"localhost","features":["turn"],"maxEnvelope":65536}"#;
                let answer = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(answer.as_bytes()).await;
                let _ = stream.shutdown().await;
            });
        }
    });
    (port, made.cert)
}

#[tokio::test(flavor = "multi_thread")]
async fn a_self_signed_relay_is_believed_only_on_request() {
    let (port, certificate) = https_server().await;
    let relay = RelayAddress::parse(&format!("https://localhost:{port}")).unwrap();
    let ask = async |options: TlsOptions| Net::new(&options).unwrap().relay_info(&relay).await;
    assert!(ask(TlsOptions::default()).await.is_err());

    let file = std::env::temp_dir().join(format!("contrail-net-test-{port}.pem"));
    std::fs::write(&file, certificate.pem()).unwrap();
    let extra_ca = TlsOptions {
        extra_ca: Some(file.clone()),
        ..TlsOptions::default()
    };
    let info = ask(extra_ca).await.unwrap().unwrap();
    assert_eq!(
        (info.software.as_str(), info.features),
        ("x/1", vec!["turn".to_owned()])
    );

    let pinned = |sha256| TlsOptions {
        pinned: Some(sha256),
        ..TlsOptions::default()
    };
    let sha256 = Sha256::digest(certificate.der()).into();
    assert!(ask(pinned(sha256)).await.unwrap().is_some());
    // By any name, because the certificate is the name.
    let by_address = RelayAddress::parse(&format!("https://127.0.0.1:{port}")).unwrap();
    assert!(
        Net::new(&pinned(sha256))
            .unwrap()
            .relay_info(&by_address)
            .await
            .unwrap()
            .is_some()
    );
    assert!(ask(pinned([7; 32])).await.is_err());

    std::fs::write(&file, "not a certificate").unwrap();
    assert!(
        Net::new(&TlsOptions {
            extra_ca: Some(file.clone()),
            ..TlsOptions::default()
        })
        .is_err()
    );
    std::fs::remove_file(file).unwrap();
}

/// A system with a thread of its own, which has news without being asked.
struct Clockwork(Arc<Mutex<Vec<BackendEvent>>>);

impl Backend for Clockwork {
    fn system(&self) -> &str {
        "clockwork"
    }
    fn devices(&self) -> Vec<Device> {
        vec![]
    }
    fn connect(&mut self, _: Millis, _: &str, _: Option<&str>) -> Result<Connection, BackendError> {
        Err(BackendError::NotFound)
    }
    fn command(&mut self, _: Millis, _: &Connection, _: Command) -> Result<(), BackendError> {
        Err(BackendError::NotFound)
    }
    fn disconnect(&mut self, _: Millis, _: &Connection) {}
    fn poll(&mut self) -> Option<BackendEvent> {
        self.0.lock().unwrap().pop()
    }
    fn tick(&mut self, _: Millis) {}
    fn deadline(&self) -> Option<Millis> {
        None
    }
    fn wake_with(&mut self, wake: Wake) {
        let events = self.0.clone();
        std::thread::spawn(move || {
            let itself = Connection {
                system: "clockwork".into(),
                id: 1,
            };
            let gone = ConnectionState::Ended(BackendError::Unreachable);
            events
                .lock()
                .unwrap()
                .push(BackendEvent::Connection(itself, gone));
            wake();
        });
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_hub_with_its_sockets() {
    let net = Net::new(&TlsOptions::default()).unwrap();
    let listener = bind(0).await.unwrap();
    let address = format!("127.0.0.1:{}", listener.local_addr().unwrap().port());
    let (receiver, mut orders) = receiver(&net, listener.local_addr().unwrap().port());
    let server = tokio::spawn(serve_direct(listener, receiver.clone()));
    let (link, advertisement) = receiver
        .with(|receiver, _| (receiver.offer().url.unwrap(), receiver.advertisement()))
        .await
        .unwrap();

    let (backend, io) = contrail(Identity::generate(), profile("phone"), vec![]);
    let mut hub = Hub::new();
    hub.add(backend);
    let (hub, mut updates) = net.run_hub(hub, io.clone());
    let event = |update| match update {
        HubUpdate::Event(event) => Some(event),
        _ => None,
    };

    // News from outside of the loop that has the hub.
    io.found(Discovered::from_txt("", &advertisement.txt(), &[address]).unwrap());
    let news = wait(&mut updates, event).await;
    assert_eq!(news, BackendEvent::Devices);
    let clockwork = Clockwork(Arc::default());
    hub.with(|hub, _| hub.add(Box::new(clockwork))).await;
    let news = wait(&mut updates, event).await;
    assert!(matches!(news, BackendEvent::Connection(connection, _) if connection.id == 1));

    let connection = hub
        .with(move |hub, now| {
            let device = hub.devices()[0].key.clone();
            hub.connect(now, &device, Some(&link))
        })
        .await
        .unwrap()
        .unwrap();
    wait(&mut updates, |update| {
        let ready = BackendEvent::Connection(connection.clone(), ConnectionState::Ready);
        (update == HubUpdate::Event(ready)).then_some(())
    })
    .await;
    let on = connection.clone();
    let direct = hub.with(move |hub, _| hub.direct_address(&on)).await;
    assert_eq!(direct, Some(Some(IpAddr::V4(Ipv4Addr::LOCALHOST))));

    let cast = Command::Cast {
        cast: Cast::Url {
            url: "https://media.example/film.mp4".into(),
            mime: None,
            title: Some("Film".into()),
            poster: None,
            start_at: 0,
        },
        replace: false,
    };
    let on = connection.clone();
    let sent = hub.with(move |hub, now| hub.command(now, &on, cast)).await;
    assert_eq!(sent, Some(Ok(())));
    let load = |event| match event {
        ReceiverEvent::Player(PlayerOrder::Load(_)) => Some(()),
        _ => None,
    };
    wait(&mut orders, load).await;
    let broken = PlayerState::Error {
        code: ErrorCode::Drm,
        message: "protected".into(),
    };
    receiver
        .with(|receiver, now| receiver.player(now, PlayerUpdate::new(broken)))
        .await
        .unwrap();
    let shown = wait(&mut updates, |update| match update {
        HubUpdate::Event(BackendEvent::Playback(_, playback))
            if playback.state == PlaybackState::Error =>
        {
            Some(playback)
        }
        _ => None,
    });
    let Playback { error, own, .. } = shown.await;
    assert_eq!((error, own), (Some(ErrorCode::Drm), true));

    // Without its last handle the hub ends what it has open.
    drop(hub);
    let gone = async { while updates.recv().await.is_some() {} };
    timeout(PATIENCE, gone).await.unwrap();
    server.abort();
}
