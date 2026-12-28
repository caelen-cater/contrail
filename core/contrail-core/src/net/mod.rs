//! Sockets and HTTP for the engines, on tokio. Feature `net`.
//!
//! [`Net`] opens connections. [`Net::run_sender`] and [`Net::run_receiver`] take an
//! engine, give it a clock and the sockets it asks for, and hand back a [`Handle`]
//! and a channel with what it has to say. [`Net::run_hub`] does the same for a whole
//! [`Hub`](crate::backend::Hub).

use std::{
    io,
    net::{Ipv6Addr, SocketAddr},
    path::PathBuf,
    sync::Arc,
    time::Duration,
};

use socket2::{Domain, Type};
use thiserror::Error;
use tokio::{
    io::{AsyncRead, AsyncWrite},
    net::TcpListener,
    time::timeout,
};
use tokio_rustls::{TlsConnector, rustls::ClientConfig, rustls::pki_types::ServerName};
use tokio_tungstenite::{
    WebSocketStream, client_async_with_config, tungstenite::protocol::WebSocketConfig,
};

use crate::{
    address::RelayAddress,
    api::{self, HttpRequest, HttpResponse, RelayInfo, ResolveError},
    envelope::MAX_ENVELOPE,
    ids::DeviceId,
};

mod dial;
mod drive;
mod http;
mod hub;
mod listen;
mod tls;

pub use dial::dial;
pub use drive::{Handle, ReceiverHandle, SenderHandle, SenderUpdate};
pub use hub::{HubHandle, HubUpdate, RunningHub};
pub use listen::{bind, serve_direct};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const HTTP_TIMEOUT: Duration = Duration::from_secs(10);

/// Whom to trust besides the system's certificate authorities.
#[derive(Clone, Debug, Default)]
pub struct TlsOptions {
    /// A PEM file with the authority that signed a self-hosted relay's certificate.
    pub extra_ca: Option<PathBuf>,
    /// The SHA-256 of a relay's certificate in DER. When it is set, that certificate is
    /// accepted for any name and at any date, and no other is.
    pub pinned: Option<[u8; 32]>,
}

/// Why something did not work out.
#[derive(Debug, Error)]
pub enum NetError {
    /// The URL is not one that this module can open.
    #[error("the address is malformed")]
    Url,
    /// The certificates in [`TlsOptions`] cannot be used.
    #[error("the certificate authority cannot be used: {0}")]
    Certificates(String),
    /// The connection failed.
    #[error(transparent)]
    Io(#[from] io::Error),
    /// The other side does not speak HTTP or WebSocket as it should.
    #[error("the server answered with something unexpected: {0}")]
    Protocol(String),
    /// It took too long.
    #[error("the server did not answer in time")]
    Timeout,
}

/// Opens connections. Cheap to clone.
#[derive(Clone)]
pub struct Net {
    tls: Arc<ClientConfig>,
}

pub(crate) trait Stream: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Stream for T {}

type Socket = WebSocketStream<Box<dyn Stream>>;

/// Where a URL leads.
struct Place {
    secure: bool,
    host: String,
    port: u16,
    /// Host and port as they are in the URL, for the `Host` header.
    authority: String,
    path: String,
}

impl Place {
    fn parse(url: &str) -> Result<Self, NetError> {
        let uri: hyper::Uri = url.parse().map_err(|_| NetError::Url)?;
        let secure = match uri.scheme_str() {
            Some("https" | "wss") => true,
            Some("http" | "ws") => false,
            _ => return Err(NetError::Url),
        };
        let authority = uri.authority().ok_or(NetError::Url)?;
        let host = authority.host();
        Ok(Self {
            secure,
            host: host
                .trim_start_matches('[')
                .trim_end_matches(']')
                .to_owned(),
            port: authority
                .port_u16()
                .unwrap_or(if secure { 443 } else { 80 }),
            authority: authority.as_str().to_owned(),
            path: uri
                .path_and_query()
                .map_or("/", |path| path.as_str())
                .to_owned(),
        })
    }
}

impl Net {
    /// Reads the certificate authorities once.
    pub fn new(options: &TlsOptions) -> Result<Self, NetError> {
        Ok(Self {
            tls: Arc::new(tls::config(options)?),
        })
    }

    async fn open(&self, place: &Place) -> Result<Box<dyn Stream>, NetError> {
        let tcp = dial(&place.host, place.port).await?;
        if !place.secure {
            return Ok(Box::new(tcp));
        }
        let name = ServerName::try_from(place.host.clone()).map_err(|_| NetError::Url)?;
        Ok(Box::new(
            TlsConnector::from(self.tls.clone())
                .connect(name, tcp)
                .await?,
        ))
    }

    async fn connect(&self, url: &str) -> Result<Socket, NetError> {
        let connect = async {
            let stream = self.open(&Place::parse(url)?).await?;
            let (socket, _) = client_async_with_config(url, stream, Some(socket_config()))
                .await
                .map_err(|error| NetError::Protocol(error.to_string()))?;
            Ok(socket)
        };
        timeout(CONNECT_TIMEOUT, connect)
            .await
            .map_err(|_| NetError::Timeout)?
    }

    /// Makes an HTTP request.
    pub async fn http(&self, request: &HttpRequest) -> Result<HttpResponse, NetError> {
        let place = Place::parse(&request.url)?;
        let exchange = async { http::exchange(self.open(&place).await?, &place, request).await };
        timeout(HTTP_TIMEOUT, exchange)
            .await
            .map_err(|_| NetError::Timeout)?
    }

    /// Asks a relay which receiver has the public half of a typed code.
    pub async fn resolve_code(
        &self,
        relay: &RelayAddress,
        public_half: &str,
    ) -> Result<DeviceId, ResolveError> {
        let request = api::resolve_code(relay, public_half);
        let response = self
            .http(&request)
            .await
            .map_err(|_| ResolveError::Failed)?;
        api::resolved_code(&response)
    }

    /// Asks a relay what it is. `None` when it is no relay.
    pub async fn relay_info(&self, relay: &RelayAddress) -> Result<Option<RelayInfo>, NetError> {
        Ok(api::read_relay_info(
            &self.http(&api::relay_info(relay)).await?,
        ))
    }
}

/// Room for the largest envelope and for telling a larger one apart.
fn socket_config() -> WebSocketConfig {
    WebSocketConfig::default()
        .max_message_size(Some(2 * MAX_ENVELOPE))
        .max_frame_size(Some(2 * MAX_ENVELOPE))
        .read_buffer_size(16 * 1024)
        .write_buffer_size(0)
}

async fn listener(port: u16) -> io::Result<TcpListener> {
    // One socket for both families where the system allows it.
    match both_families(port) {
        Ok(listener) => Ok(listener),
        Err(_) => TcpListener::bind(("0.0.0.0", port)).await,
    }
}

/// Windows has to be told that a socket for IPv6 may take IPv4 too. Without that, nobody
/// on most home networks could reach the port.
fn both_families(port: u16) -> io::Result<TcpListener> {
    let socket = socket2::Socket::new(Domain::IPV6, Type::STREAM, None)?;
    socket.set_only_v6(false)?;
    // On Windows this would let another program take the port over.
    #[cfg(not(windows))]
    socket.set_reuse_address(true)?;
    socket.set_nonblocking(true)?;
    socket.bind(&SocketAddr::from((Ipv6Addr::UNSPECIFIED, port)).into())?;
    socket.listen(1024)?;
    TcpListener::from_std(socket.into())
}
