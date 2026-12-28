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
    Close,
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
            }
        }
        let deadline = link.deadline();
        let due = async {
            match deadline {
                Some(at) => sleep_until(start + Duration::from_millis(at)).await,
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            order = orders.recv() => match order {
                Some(Order::Command(command)) => link.command(now(), command),
                Some(Order::Close) | None => link.close(),
            },
            Some((number, input)) = queue.recv() => {
                if number == current {
                    match input {
                        Input::Opened(address) => {
                            reached(address);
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
