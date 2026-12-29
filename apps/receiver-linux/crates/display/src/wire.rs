//! Sockets and HTTP for the engine, which has none of its own. Everything that
//! happens comes back as a [`WireEvent`].

use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, bail};
use axum::extract::ws;
use contrail_core::api::{HttpRequest, HttpResponse};
use contrail_core::net::dial;
use contrail_core::receiver::{Frame, SocketId};
use futures_util::{Sink, SinkExt, Stream, StreamExt};
use http_body_util::{BodyExt, Full, Limited};
use hyper::body::Bytes;
use hyper_util::rt::TokioIo;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::mpsc::error::TrySendError;
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinSet;
use tokio::time::timeout;
use tokio_rustls::TlsConnector;
use tokio_rustls::rustls::{self, ClientConfig, pki_types::ServerName};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::{CloseFrame, WebSocketConfig};

use crate::trust;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const HTTP_TIMEOUT: Duration = Duration::from_secs(10);
/// How long the server of a page may take until it says anything.
const ANSWER: Duration = Duration::from_secs(10);
const LARGEST_ANSWER: usize = 64 * 1024;
const LARGEST_FRAME: usize = 65_536;
/// How many frames may wait for one socket. A device that never reads what it is sent could
/// otherwise fill the memory of the display.
const WRITE_QUEUE: usize = 1024;
/// How much may wait for the engine, from all sockets together. Whoever sends more waits.
const READ_QUEUE: usize = 256;
const WRITE_TIMEOUT: Duration = Duration::from_secs(20);
/// How long what was still to be said may take when a socket is closed.
const LAST_WORDS: Duration = Duration::from_secs(1);
const GOING_AWAY: u16 = 1001;

#[derive(Debug)]
pub enum WireEvent {
    Opened(SocketId),
    Frame(SocketId, Frame),
    Closed(SocketId, Option<u16>),
    Http(u64, Option<HttpResponse>),
}

struct Socket {
    frames: mpsc::Sender<Frame>,
    /// It has a way of its own, past everything that waits.
    close: oneshot::Sender<u16>,
}

/// The other end of a [`Socket`].
struct Outbox {
    frames: mpsc::Receiver<Frame>,
    close: oneshot::Receiver<u16>,
}

pub struct Wire {
    events: mpsc::Sender<WireEvent>,
    sockets: HashMap<SocketId, Socket>,
    tasks: JoinSet<()>,
    tls: Arc<ClientConfig>,
}

impl Wire {
    /// `ca` is a certificate to trust besides the usual ones. A relay on a private
    /// address may have any certificate, because nobody could give it a real one.
    pub fn new(
        relay_host: Option<&str>,
        ca: Option<&Path>,
    ) -> anyhow::Result<(Self, mpsc::Receiver<WireEvent>)> {
        let tls = Arc::new(trust::client_config(relay_host, ca)?);
        let (events, inbox) = mpsc::channel(READ_QUEUE);
        let wire = Self {
            events,
            sockets: HashMap::new(),
            tasks: JoinSet::new(),
            tls,
        };
        Ok((wire, inbox))
    }

    /// Connects to a relay.
    pub fn open(&mut self, socket: SocketId, url: String) {
        let (events, mut outbox, tls) =
            (self.events.clone(), self.register(socket), self.tls.clone());
        self.tasks.spawn(async move {
            let config = WebSocketConfig::default()
                .max_message_size(Some(LARGEST_FRAME))
                .max_frame_size(Some(LARGEST_FRAME));
            let connected = timeout(CONNECT_TIMEOUT, async {
                let stream = connect(&url, Some(tls)).await?;
                Ok::<_, anyhow::Error>(
                    tokio_tungstenite::client_async_with_config(&url, stream, Some(config))
                        .await?
                        .0,
                )
            });
            let connected = tokio::select! {
                connected = connected => connected,
                // The engine does not want it any more.
                _ = &mut outbox.close => return,
            };
            let closed = match connected {
                Ok(Ok(stream)) => {
                    let _ = events.send(WireEvent::Opened(socket)).await;
                    return carry(socket, stream, outbox, &events).await;
                }
                Ok(Err(error)) => {
                    tracing::debug!(%error, "no connection to the relay");
                    WireEvent::Closed(socket, None)
                }
                Err(_) => WireEvent::Closed(socket, None),
            };
            let _ = events.send(closed).await;
        });
    }

    /// Takes over a socket that an app on the same network opened.
    pub fn adopt(&mut self, socket: SocketId, stream: ws::WebSocket) {
        self.take(socket, stream);
    }

    fn take<S, M, E>(&mut self, socket: SocketId, stream: S)
    where
        S: Stream<Item = Result<M, E>> + Sink<M> + Unpin + Send + 'static,
        M: WireMessage,
        E: Send,
    {
        let (events, outbox) = (self.events.clone(), self.register(socket));
        self.tasks
            .spawn(async move { carry(socket, stream, outbox, &events).await });
    }

    /// `false` when the other side has not taken anything for so long that the socket was
    /// given up. Nothing more comes from it, and the engine has to hear that it is gone.
    #[must_use]
    pub fn send(&mut self, socket: SocketId, frame: Frame) -> bool {
        let Some(to) = self.sockets.get(&socket) else {
            return true;
        };
        let is_stuck = matches!(to.frames.try_send(frame), Err(TrySendError::Full(_)));
        if is_stuck {
            self.close(socket, GOING_AWAY);
        }
        !is_stuck
    }

    pub fn close(&mut self, socket: SocketId, code: u16) {
        if let Some(socket) = self.sockets.remove(&socket) {
            let _ = socket.close.send(code);
        }
    }

    pub fn http(&mut self, request: HttpRequest) {
        let (events, tls) = (self.events.clone(), self.tls.clone());
        tracing::debug!(method = %request.method, url = %request.url, "request");
        self.tasks.spawn(async move {
            let id = request.id;
            let response = match timeout(HTTP_TIMEOUT, fetch(request, Some(tls))).await {
                Ok(Ok(response)) => Some(response),
                Ok(Err(error)) => {
                    tracing::debug!(%error, "a request to the relay failed");
                    None
                }
                Err(_) => None,
            };
            let _ = events.send(WireEvent::Http(id, response)).await;
        });
    }

    /// Lets goodbyes go out before the program ends.
    pub async fn finish(&mut self) {
        self.sockets.clear();
        let _ = timeout(Duration::from_secs(1), async {
            while self.tasks.join_next().await.is_some() {}
        })
        .await;
        self.tasks.abort_all();
    }

    fn register(&mut self, socket: SocketId) -> Outbox {
        // Finished tasks and closed sockets go here, so that neither list grows.
        while self.tasks.try_join_next().is_some() {}
        self.sockets.retain(|_, socket| !socket.close.is_closed());
        let (frames, waiting) = mpsc::channel(WRITE_QUEUE);
        let (close, closing) = oneshot::channel();
        self.sockets.insert(socket, Socket { frames, close });
        Outbox {
            frames: waiting,
            close: closing,
        }
    }
}

trait Io: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Io for T {}

/// `tls` is missing on a machine that trusts no certificates, where plain http is
/// all there is.
async fn connect(url: &str, tls: Option<Arc<ClientConfig>>) -> anyhow::Result<Box<dyn Io>> {
    let uri: hyper::Uri = url.parse()?;
    let host = uri
        .host()
        .context("the address has no host")?
        .trim_matches(['[', ']']);
    let secure = matches!(uri.scheme_str(), Some("wss" | "https"));
    let port = uri.port_u16().unwrap_or(if secure { 443 } else { 80 });
    let stream = dial(host, port).await?;
    if !secure {
        return Ok(Box::new(stream));
    }
    let tls = tls.context("this machine trusts no certificates at all")?;
    let name = ServerName::try_from(host.to_owned())?;
    Ok(Box::new(
        TlsConnector::from(tls).connect(name, stream).await?,
    ))
}

/// Whether a browser would get anything from this address: its server is there, has a
/// certificate that this machine trusts, and says something. What it says does not matter.
/// Where a browser may know better, as with the oldest ways to encrypt, the answer is yes.
pub async fn answers(url: &str, trusts_all: bool) -> bool {
    let tls = trust::client_config(None, None).ok().map(Arc::new);
    let ask = async {
        let stream = match connect(url, tls).await {
            Ok(stream) => stream,
            Err(error) => return !is_refused(&error, trusts_all),
        };
        let Ok(uri) = url.parse::<hyper::Uri>() else {
            return true;
        };
        let request = hyper::Request::builder()
            .uri(uri.path_and_query().map_or("/", |path| path.as_str()))
            .header("host", uri.authority().map_or("", |host| host.as_str()))
            .body(Full::new(Bytes::new()));
        let (Ok(request), Ok((mut sender, connection))) = (
            request,
            hyper::client::conn::http1::handshake(TokioIo::new(stream)).await,
        ) else {
            return true;
        };
        let connection = tokio::spawn(connection);
        let answer = sender.send_request(request).await;
        connection.abort();
        // Some other protocol is the browser's matter, and silence is nobody's.
        answer.map_or_else(|error| error.is_parse(), |_| true)
    };
    timeout(ANSWER, ask).await.unwrap_or(false)
}

fn is_refused(error: &anyhow::Error, trusts_all: bool) -> bool {
    let tls = error
        .downcast_ref::<std::io::Error>()
        .and_then(|error| error.get_ref()?.downcast_ref::<rustls::Error>());
    match tls {
        Some(rustls::Error::InvalidCertificate(_)) => !trusts_all,
        Some(_) => false,
        None => true,
    }
}

pub async fn fetch(
    request: HttpRequest,
    tls: Option<Arc<ClientConfig>>,
) -> anyhow::Result<HttpResponse> {
    let stream = connect(&request.url, tls).await?;
    let uri: hyper::Uri = request.url.parse()?;
    let path = uri.path_and_query().map_or("/", |path| path.as_str());
    let host = uri.authority().context("the address has no host")?.as_str();
    let mut builder = hyper::Request::builder()
        .method(request.method.as_str())
        .uri(path)
        .header("host", host)
        .header(
            "user-agent",
            concat!("contrail-receiver/", env!("CARGO_PKG_VERSION")),
        );
    if let Some(token) = &request.bearer {
        builder = builder.header("authorization", format!("Bearer {token}"));
    }
    if request.body.is_some() {
        builder = builder.header("content-type", "application/json");
    }
    let message = builder.body(Full::new(Bytes::from(request.body.unwrap_or_default())))?;

    let (mut sender, connection) =
        hyper::client::conn::http1::handshake(TokioIo::new(stream)).await?;
    let connection = tokio::spawn(connection);
    let answer = sender.send_request(message).await?;
    let status = answer.status().as_u16();
    let retry_after = answer
        .headers()
        .get("retry-after")
        .and_then(|value| value.to_str().ok()?.parse().ok());
    let Ok(body) = Limited::new(answer.into_body(), LARGEST_ANSWER)
        .collect()
        .await
    else {
        bail!("the answer broke off or is too long")
    };
    connection.abort();
    Ok(HttpResponse {
        status,
        retry_after,
        body: body.to_bytes().to_vec(),
    })
}

/// A message of a WebSocket. The web server and the client for the relay each have a type of
/// their own.
trait WireMessage: Send + 'static {
    fn of(frame: Frame) -> Self;
    fn goodbye(code: u16) -> Self;
    fn read(self) -> Read;
}

enum Read {
    Frame(Frame),
    Close(Option<u16>),
    /// Such as a ping, which the library has answered already.
    Nothing,
}

macro_rules! message {
    ($message:ty, $close:expr) => {
        impl WireMessage for $message {
            fn of(frame: Frame) -> Self {
                match frame {
                    Frame::Binary(bytes) => Self::Binary(bytes.into()),
                    Frame::Text(text) => Self::Text(text.into()),
                }
            }

            fn goodbye(code: u16) -> Self {
                Self::Close(Some($close(code)))
            }

            fn read(self) -> Read {
                match self {
                    Self::Binary(bytes) => Read::Frame(Frame::Binary(bytes.to_vec())),
                    Self::Text(text) => Read::Frame(Frame::Text(text.to_string())),
                    Self::Close(frame) => Read::Close(frame.map(|frame| frame.code.into())),
                    _ => Read::Nothing,
                }
            }
        }
    };
}

message!(Message, |code| CloseFrame {
    code: CloseCode::from(code),
    reason: "".into(),
});
message!(ws::Message, |code| ws::CloseFrame {
    code,
    reason: "".into(),
});

/// Moves frames between a socket and the engine until either side closes.
async fn carry<S, M, E>(
    socket: SocketId,
    mut stream: S,
    mut outbox: Outbox,
    events: &mpsc::Sender<WireEvent>,
) where
    S: Stream<Item = Result<M, E>> + Sink<M> + Unpin,
    M: WireMessage,
{
    let code = tokio::select! {
        code = exchange(socket, &mut stream, &mut outbox.frames, events) => code,
        code = &mut outbox.close => {
            let last_words = async {
                while let Ok(frame) = outbox.frames.try_recv() {
                    stream.send(M::of(frame)).await?;
                }
                stream.send(M::goodbye(code.unwrap_or(GOING_AWAY))).await
            };
            let _ = timeout(LAST_WORDS, last_words).await;
            return;
        }
    };
    let _ = events.send(WireEvent::Closed(socket, code)).await;
}

/// Gives the code with which the other side has closed.
async fn exchange<S, M, E>(
    socket: SocketId,
    stream: &mut S,
    frames: &mut mpsc::Receiver<Frame>,
    events: &mpsc::Sender<WireEvent>,
) -> Option<u16>
where
    S: Stream<Item = Result<M, E>> + Sink<M> + Unpin,
    M: WireMessage,
{
    loop {
        tokio::select! {
            Some(frame) = frames.recv() => {
                let sent = timeout(WRITE_TIMEOUT, stream.send(M::of(frame))).await;
                if !matches!(sent, Ok(Ok(()))) { return None }
            }
            message = stream.next() => match message?.ok()?.read() {
                Read::Frame(frame) => {
                    let _ = events.send(WireEvent::Frame(socket, frame)).await;
                }
                Read::Close(code) => return code,
                Read::Nothing => {}
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt, DuplexStream, duplex};
    use tokio::time::Instant;
    use tokio_tungstenite::WebSocketStream;
    use tokio_tungstenite::tungstenite::protocol::Role;

    const DEVICE: SocketId = SocketId(1);

    /// A device on the same network, and the wire that has its socket.
    async fn connected() -> (Wire, mpsc::Receiver<WireEvent>, DuplexStream) {
        let (mut wire, inbox) = Wire::new(None, None).unwrap();
        let (here, there) = duplex(4096);
        wire.take(
            DEVICE,
            WebSocketStream::from_raw_socket(here, Role::Server, None).await,
        );
        (wire, inbox, there)
    }

    fn pong() -> Frame {
        Frame::Text("pong".into())
    }

    /// `ping` as a browser sends it, with a mask of zeros.
    const PING: &[u8] = b"\x81\x84\0\0\0\0ping";

    /// A server that gives everybody the same answer, and hangs up.
    async fn server(answer: &'static [u8]) -> String {
        let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = server.local_addr().unwrap();
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = server.accept().await {
                let _ = stream.read(&mut [0; 4096]).await;
                let _ = stream.write_all(answer).await;
            }
        });
        format!("{address}/board")
    }

    #[tokio::test]
    async fn a_page_is_there_when_its_server_says_anything_at_all() {
        let there = server(b"HTTP/1.1 500 Oh no\r\nContent-Length: 0\r\n\r\n").await;
        assert!(answers(&format!("http://{there}"), false).await);
        let strange = server(b"\0\0\x12\x04 something newer").await;
        assert!(answers(&format!("http://{strange}"), false).await);

        let silent = server(b"").await;
        assert!(!answers(&format!("http://{silent}"), false).await);
        assert!(!answers("http://nothing.invalid/", false).await);
        assert!(!answers("http://127.0.0.1:9/", false).await);
    }

    #[test]
    fn a_certificate_that_nobody_knows_is_refused_unless_all_are_trusted() {
        let of = |error: rustls::Error| std::io::Error::other(error).into();
        let unknown = rustls::Error::InvalidCertificate(rustls::CertificateError::UnknownIssuer);
        assert!(is_refused(&of(unknown.clone()), false));
        assert!(!is_refused(&of(unknown), true));
        // The browser may know an older way.
        assert!(!is_refused(&of(rustls::Error::HandshakeNotComplete), false));
    }

    #[tokio::test(start_paused = true)]
    async fn a_device_that_does_not_listen_is_given_up() {
        let (mut wire, _inbox, _device) = connected().await;
        let answers = (0..100_000)
            .take_while(|_| wire.send(DEVICE, pong()))
            .count();
        assert_eq!(answers, WRITE_QUEUE);
        let from = Instant::now();
        wire.tasks.join_next().await.unwrap().unwrap();
        assert!(from.elapsed() <= LAST_WORDS);
        assert!(wire.send(DEVICE, pong()), "nobody is told of it twice");
    }

    #[tokio::test(start_paused = true)]
    async fn an_answer_that_nobody_takes_is_not_waited_for_without_end() {
        let (mut wire, mut inbox, _device) = connected().await;
        for _ in 0..WRITE_QUEUE {
            assert!(wire.send(DEVICE, pong()));
        }
        let from = Instant::now();
        assert!(matches!(
            inbox.recv().await,
            Some(WireEvent::Closed(DEVICE, None))
        ));
        assert!(from.elapsed() <= WRITE_TIMEOUT);
    }

    #[tokio::test(start_paused = true)]
    async fn a_flood_waits_at_its_source() {
        let (_wire, mut inbox, mut device) = connected().await;
        let mut sent = 0;
        while let Ok(Ok(())) = timeout(Duration::from_secs(5), device.write_all(PING)).await {
            sent += 1;
            assert!(sent < 100_000, "it takes everything");
        }
        let held = std::iter::from_fn(|| inbox.try_recv().ok()).count();
        assert_eq!(held, READ_QUEUE);
        // There is room again, and it goes on.
        assert!(matches!(
            inbox.recv().await,
            Some(WireEvent::Frame(DEVICE, Frame::Text(text))) if text == "ping"
        ));
    }

    #[tokio::test(start_paused = true)]
    async fn a_close_does_not_wait_behind_what_nobody_reads() {
        let (mut wire, _inbox, mut device) = connected().await;
        for _ in 0..WRITE_QUEUE {
            assert!(wire.send(DEVICE, pong()));
        }
        tokio::time::sleep(Duration::from_secs(3)).await;
        wire.close(DEVICE, 4002);
        let from = Instant::now();
        wire.tasks.join_next().await.unwrap().unwrap();
        assert!(from.elapsed() <= LAST_WORDS);
        device.read_to_end(&mut Vec::new()).await.unwrap();
    }

    #[tokio::test]
    async fn a_goodbye_is_heard_before_the_close() {
        let (mut wire, _inbox, device) = connected().await;
        let mut device = WebSocketStream::from_raw_socket(device, Role::Client, None).await;
        for word in 0..50u8 {
            assert!(wire.send(DEVICE, Frame::Binary(vec![word])));
        }
        wire.close(DEVICE, 1001);
        for word in 0..50u8 {
            let Some(Ok(Message::Binary(bytes))) = device.next().await else {
                panic!("{word} is missing");
            };
            assert_eq!(bytes[..], [word]);
        }
        let Some(Ok(Message::Close(Some(frame)))) = device.next().await else {
            panic!("no close");
        };
        assert_eq!(u16::from(frame.code), 1001);
        wire.finish().await;
    }
}
