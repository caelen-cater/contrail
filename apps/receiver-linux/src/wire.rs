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
use tokio::sync::mpsc;
use tokio::task::JoinSet;
use tokio::time::timeout;
use tokio_rustls::TlsConnector;
use tokio_rustls::rustls::{ClientConfig, pki_types::ServerName};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::{CloseFrame, WebSocketConfig};

use crate::trust;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const HTTP_TIMEOUT: Duration = Duration::from_secs(10);
const LARGEST_ANSWER: usize = 64 * 1024;
const LARGEST_FRAME: usize = 65_536;

#[derive(Debug)]
pub enum WireEvent {
    Opened(SocketId),
    Frame(SocketId, Frame),
    Closed(SocketId, Option<u16>),
    Http(u64, Option<HttpResponse>),
}

enum Out {
    Frame(Frame),
    Close(u16),
}

pub struct Wire {
    events: mpsc::UnboundedSender<WireEvent>,
    sockets: HashMap<SocketId, mpsc::UnboundedSender<Out>>,
    tasks: JoinSet<()>,
    tls: Arc<ClientConfig>,
}

impl Wire {
    /// `ca` is a certificate to trust besides the usual ones. A relay on a private
    /// address may have any certificate, because nobody could give it a real one.
    pub fn new(
        events: mpsc::UnboundedSender<WireEvent>,
        relay_host: Option<&str>,
        ca: Option<&Path>,
    ) -> anyhow::Result<Self> {
        let tls = Arc::new(trust::client_config(relay_host, ca)?);
        Ok(Self {
            events,
            sockets: HashMap::new(),
            tasks: JoinSet::new(),
            tls,
        })
    }

    /// Connects to a relay.
    pub fn open(&mut self, socket: SocketId, url: String) {
        let (events, inbox, tls) = (self.events.clone(), self.register(socket), self.tls.clone());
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
            match connected.await {
                Ok(Ok(stream)) => {
                    let _ = events.send(WireEvent::Opened(socket));
                    relay_frames(socket, stream, inbox, &events).await;
                }
                Ok(Err(error)) => {
                    tracing::debug!(%error, "no connection to the relay");
                    let _ = events.send(WireEvent::Closed(socket, None));
                }
                Err(_) => {
                    let _ = events.send(WireEvent::Closed(socket, None));
                }
            }
        });
    }

    /// Takes over a socket that an app on the same network opened.
    pub fn adopt(&mut self, socket: SocketId, stream: ws::WebSocket) {
        let (events, inbox) = (self.events.clone(), self.register(socket));
        self.tasks
            .spawn(async move { direct_frames(socket, stream, inbox, &events).await });
    }

    pub fn send(&mut self, socket: SocketId, frame: Frame) {
        if let Some(outbox) = self.sockets.get(&socket) {
            let _ = outbox.send(Out::Frame(frame));
        }
    }

    pub fn close(&mut self, socket: SocketId, code: u16) {
        if let Some(outbox) = self.sockets.remove(&socket) {
            let _ = outbox.send(Out::Close(code));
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
            let _ = events.send(WireEvent::Http(id, response));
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

    fn register(&mut self, socket: SocketId) -> mpsc::UnboundedReceiver<Out> {
        // Finished tasks and closed sockets go here, so that neither list grows.
        while self.tasks.try_join_next().is_some() {}
        self.sockets.retain(|_, outbox| !outbox.is_closed());
        let (outbox, inbox) = mpsc::unbounded_channel();
        self.sockets.insert(socket, outbox);
        inbox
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

pub(crate) async fn fetch(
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

/// Moves frames between a socket and the engine until either side closes.
async fn relay_frames<S>(
    socket: SocketId,
    mut stream: S,
    mut inbox: mpsc::UnboundedReceiver<Out>,
    events: &mpsc::UnboundedSender<WireEvent>,
) where
    S: Stream<Item = Result<Message, tokio_tungstenite::tungstenite::Error>>
        + Sink<Message>
        + Unpin,
{
    let code = loop {
        tokio::select! {
            out = inbox.recv() => {
                let message = match out {
                    Some(Out::Frame(Frame::Binary(bytes))) => Message::Binary(bytes.into()),
                    Some(Out::Frame(Frame::Text(text))) => Message::Text(text.into()),
                    Some(Out::Close(code)) => {
                        let frame = CloseFrame { code: CloseCode::from(code), reason: "".into() };
                        let _ = timeout(Duration::from_secs(1), stream.send(Message::Close(Some(frame)))).await;
                        return;
                    }
                    None => {
                        let _ = timeout(Duration::from_secs(1), stream.close()).await;
                        return;
                    }
                };
                if stream.send(message).await.is_err() { break None }
            }
            message = stream.next() => match message {
                Some(Ok(Message::Binary(bytes))) => { let _ = events.send(WireEvent::Frame(socket, Frame::Binary(bytes.to_vec()))); }
                Some(Ok(Message::Text(text))) => { let _ = events.send(WireEvent::Frame(socket, Frame::Text(text.to_string()))); }
                Some(Ok(Message::Close(frame))) => break frame.map(|frame| frame.code.into()),
                Some(Ok(_)) => {}
                Some(Err(_)) | None => break None,
            },
        }
    };
    let _ = events.send(WireEvent::Closed(socket, code));
}

/// The same for a socket that came in through the web server, which has types of its own.
async fn direct_frames(
    socket: SocketId,
    mut stream: ws::WebSocket,
    mut inbox: mpsc::UnboundedReceiver<Out>,
    events: &mpsc::UnboundedSender<WireEvent>,
) {
    let code = loop {
        tokio::select! {
            out = inbox.recv() => {
                let message = match out {
                    Some(Out::Frame(Frame::Binary(bytes))) => ws::Message::Binary(bytes.into()),
                    Some(Out::Frame(Frame::Text(text))) => ws::Message::Text(text.into()),
                    Some(Out::Close(code)) => {
                        let frame = ws::CloseFrame { code, reason: "".into() };
                        let _ = timeout(Duration::from_secs(1), stream.send(ws::Message::Close(Some(frame)))).await;
                        return;
                    }
                    None => return,
                };
                if stream.send(message).await.is_err() { break None }
            }
            message = stream.recv() => match message {
                Some(Ok(ws::Message::Binary(bytes))) => { let _ = events.send(WireEvent::Frame(socket, Frame::Binary(bytes.to_vec()))); }
                Some(Ok(ws::Message::Text(text))) => { let _ = events.send(WireEvent::Frame(socket, Frame::Text(text.to_string()))); }
                Some(Ok(ws::Message::Close(frame))) => break frame.map(|frame| frame.code),
                Some(Ok(_)) => {}
                Some(Err(_)) | None => break None,
            },
        }
    };
    let _ = events.send(WireEvent::Closed(socket, code));
}
