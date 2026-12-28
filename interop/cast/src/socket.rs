//! The TLS connection to a device, and the task that runs a [`Link`] over it.

use std::{io, net::SocketAddr, sync::Arc, time::Duration};

use contrail_core::{
    Millis,
    backend::{BackendEvent, Command},
};
use tokio::{
    io::{AsyncWriteExt, split},
    net::TcpStream,
    sync::mpsc,
    time::{Instant, sleep_until, timeout},
};
use tokio_rustls::{
    TlsConnector,
    client::TlsStream,
    rustls::{
        self, ClientConfig, DigitallySignedStruct, SignatureScheme,
        client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier},
        crypto::CryptoProvider,
        pki_types::{CertificateDer, ServerName, UnixTime},
    },
};

use crate::{
    link::{Link, Output},
    wire::{self, Message},
};

const CONNECT: Duration = Duration::from_secs(5);
const WRITE: Duration = Duration::from_secs(10);

/// Takes any certificate. A device makes its own and signs it with a key from its
/// factory, in a message of its own that this sender does not ask for. So the connection
/// is private, and nothing proves who is at the other end: see interop/README.md.
#[derive(Debug)]
struct AnyDevice(Arc<CryptoProvider>);

impl ServerCertVerifier for AnyDevice {
    fn verify_server_cert(
        &self,
        _: &CertificateDer<'_>,
        _: &[CertificateDer<'_>],
        _: &ServerName<'_>,
        _: &[u8],
        _: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        _: &[u8],
        _: &CertificateDer<'_>,
        _: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        Ok(HandshakeSignatureValid::assertion())
    }

    fn verify_tls13_signature(
        &self,
        _: &[u8],
        _: &CertificateDer<'_>,
        _: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        Ok(HandshakeSignatureValid::assertion())
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}

/// What every connection uses.
// For the reason in `net/tls.rs` of the core.
#[allow(deprecated)]
pub fn tls() -> Arc<ClientConfig> {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let config = ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()
        .expect("ring has what TLS 1.2 and 1.3 need")
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(AnyDevice(provider)))
        .with_no_client_auth();
    Arc::new(config)
}

async fn dial(
    tls: &Arc<ClientConfig>,
    addresses: &[SocketAddr],
) -> io::Result<(TlsStream<TcpStream>, SocketAddr)> {
    let mut last = io::Error::from(io::ErrorKind::NotFound);
    for address in addresses {
        let open = async {
            let tcp = TcpStream::connect(address).await?;
            tcp.set_nodelay(true)?;
            let name = ServerName::IpAddress(address.ip().into());
            TlsConnector::from(tls.clone()).connect(name, tcp).await
        };
        match timeout(CONNECT, open).await {
            Ok(Ok(stream)) => return Ok((stream, *address)),
            Ok(Err(error)) => last = error,
            Err(_) => last = io::ErrorKind::TimedOut.into(),
        }
    }
    Err(last)
}

enum Input {
    Opened(SocketAddr),
    Message(Message),
    Lost,
}

/// Opens a connection, and moves messages until one end has had enough. When `writes`
/// is dropped, everything in it is still written. Everything in `inputs` has the number
/// of this connection, because an older one may still have something to say.
async fn converse(
    number: u32,
    tls: Arc<ClientConfig>,
    addresses: Vec<SocketAddr>,
    inputs: mpsc::Sender<(u32, Input)>,
    mut writes: mpsc::UnboundedReceiver<Message>,
) {
    if let Ok((stream, address)) = dial(&tls, &addresses).await {
        let _ = inputs.send((number, Input::Opened(address))).await;
        let (mut from, mut to) = split(stream);
        let reading = async {
            while let Ok(message) = wire::read(&mut from).await {
                if inputs
                    .send((number, Input::Message(message)))
                    .await
                    .is_err()
                {
                    break;
                }
            }
        };
        let writing = async {
            while let Some(message) = writes.recv().await {
                if !matches!(
                    timeout(WRITE, wire::write(&mut to, &message)).await,
                    Ok(Ok(()))
                ) {
                    return;
                }
            }
            let _ = timeout(WRITE, to.shutdown()).await;
        };
        tokio::select! {
            () = reading => {}
            () = writing => {}
        }
    }
    let _ = inputs.send((number, Input::Lost)).await;
}

/// What the app asks of a running link.
pub enum Order {
    Command(Command),
    #[cfg(feature = "mirror")]
    Mirror(crate::MirrorOffer, crate::stream::Feed),
    Close,
}

/// A live screen that is on, or that the device has been asked to take.
#[cfg(feature = "mirror")]
#[derive(Default)]
struct Screen {
    offered: Option<(crate::stream::offer::Offer, crate::stream::Feed, Duration)>,
    device: Option<std::net::IpAddr>,
    task: Option<tokio::task::JoinHandle<bool>>,
}

#[cfg(feature = "mirror")]
impl Screen {
    fn start(&mut self, answer: Option<&serde_json::Value>) -> bool {
        let Some((offer, feed, delay)) = self.offered.take() else {
            return false;
        };
        let mut rng = contrail_core::rng::Rng::system();
        let agreed = answer.and_then(|answer| offer.read(answer, &mut rng));
        let (Some(agreed), Some(device)) = (agreed, self.device) else {
            return false;
        };
        let task = tokio::spawn(crate::stream::run(device, agreed, delay, feed));
        self.task = Some(task);
        true
    }

    fn stop(&mut self) {
        if let Some(task) = self.task.take() {
            task.abort();
        }
    }

    /// Whether the app has ended it, once it is over.
    async fn ended(&mut self) -> bool {
        match &mut self.task {
            Some(task) => {
                let by_app = task.await.unwrap_or(false);
                self.task = None;
                by_app
            }
            None => std::future::pending().await,
        }
    }
}

#[cfg(feature = "mirror")]
impl Drop for Screen {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Runs a link until it is over or its last `Order` sender is gone. `reached` hears the
/// address whenever there is a new connection.
pub async fn run(
    tls: Arc<ClientConfig>,
    addresses: Vec<SocketAddr>,
    make: impl FnOnce(Millis) -> Link,
    mut orders: mpsc::UnboundedReceiver<Order>,
    reached: impl Fn(SocketAddr),
    tell: impl Fn(BackendEvent),
) {
    let start = Instant::now();
    let now = || start.elapsed().as_millis() as Millis;
    let mut link = make(now());
    let (inputs, mut queue) = mpsc::channel(64);
    let mut current = 0;
    let mut writes = None;
    #[cfg(feature = "mirror")]
    let mut screen = Screen::default();
    loop {
        while let Some(output) = link.poll() {
            match output {
                Output::Dial => {
                    current += 1;
                    let (sender, receiver) = mpsc::unbounded_channel();
                    writes = Some(sender);
                    let (tls, addresses) = (tls.clone(), addresses.clone());
                    tokio::spawn(converse(current, tls, addresses, inputs.clone(), receiver));
                }
                Output::Send(message) => {
                    if let Some(writes) = &writes {
                        let _ = writes.send(message);
                    }
                }
                // Dropping `writes` closes the connection behind the last message.
                Output::Finish => return,
                Output::Event(event) => tell(event),
                #[cfg(feature = "mirror")]
                Output::Answer(answer) => {
                    if !screen.start(answer.as_ref()) && answer.is_some() {
                        link.mirror_ended(now(), false);
                    }
                }
                #[cfg(feature = "mirror")]
                Output::MirrorOver => screen.stop(),
                #[cfg(not(feature = "mirror"))]
                Output::Answer(_) | Output::MirrorOver => {}
            }
        }
        let deadline = link.deadline();
        let due = async {
            match deadline {
                Some(at) => sleep_until(start + Duration::from_millis(at)).await,
                None => std::future::pending().await,
            }
        };
        #[cfg(feature = "mirror")]
        let ended = screen.ended();
        #[cfg(not(feature = "mirror"))]
        let ended = std::future::pending::<bool>();
        tokio::select! {
            by_app = ended => link.mirror_ended(now(), by_app),
            order = orders.recv() => match order {
                Some(Order::Command(command)) => link.command(now(), command),
                #[cfg(feature = "mirror")]
                Some(Order::Mirror(what, feed)) => {
                    let delay = what.delay;
                    let mut rng = contrail_core::rng::Rng::system();
                    let offer = crate::stream::offer::Offer::new(what, &mut rng);
                    let written = offer.write();
                    screen.offered = Some((offer, feed, delay));
                    link.offer(written);
                }
                Some(Order::Close) | None => link.close(),
            },
            Some((number, input)) = queue.recv() => {
                if number == current {
                    match input {
                        Input::Opened(address) => {
                            reached(address);
                            #[cfg(feature = "mirror")]
                            {
                                screen.device = Some(address.ip());
                            }
                            link.opened(now());
                        }
                        Input::Message(message) => link.message(now(), &message),
                        Input::Lost => {
                            writes = None;
                            link.lost(now());
                        }
                    }
                }
            },
            () = due => link.tick(now()),
        }
    }
}
