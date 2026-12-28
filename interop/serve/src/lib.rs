//! Serves files from this computer to a display that plays links (PROTOCOL.md section 13,
//! "Over HTTP"), whichever system it speaks.
//!
//! ```no_run
//! # async fn example(display: std::net::IpAddr) -> std::io::Result<()> {
//! let server = contrail_interop_serve::FileServer::start().await?;
//! let offer = server.offer("holiday.mp4")?;
//! let url = offer.url(display)?;      // cast this, with `offer.mime()`
//! # Ok(()) }
//! ```
//!
//! Nobody finds a file without its URL, which has 128 random bits in it. A file is served
//! for as long as its [`Offer`] lives.
#![forbid(unsafe_code)]
#![warn(missing_docs)]

use std::{
    collections::HashMap,
    convert::Infallible,
    fs, io,
    net::{IpAddr, SocketAddr, UdpSocket},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::Duration,
};

use data_encoding::HEXLOWER;
use futures_util::stream;
use http_body_util::{BodyExt, Empty, StreamBody, combinators::BoxBody};
use hyper::{
    Method, Request, Response, StatusCode,
    body::{Bytes, Frame, Incoming},
    header::{self, HeaderValue},
    server::conn::http1,
    service::service_fn,
};
use hyper_util::rt::{TokioIo, TokioTimer};
use socket2::{Domain, Socket, Type};
use tokio::{
    fs::File,
    io::{AsyncReadExt, AsyncSeekExt, SeekFrom},
    net::TcpListener,
    sync::Semaphore,
    task::JoinHandle,
};

/// A player opens a few at a time. More is somebody who wants to be a nuisance.
const CONNECTIONS: usize = 32;
const CHUNK: usize = 64 * 1024;
const HEADERS: Duration = Duration::from_secs(20);

type Files = Arc<Mutex<HashMap<String, Served>>>;

#[derive(Clone)]
struct Served {
    path: PathBuf,
    mime: &'static str,
    was_asked_for: bool,
}

/// An HTTP server on a port of its own, for as long as it or one of its offers lives.
#[derive(Clone)]
pub struct FileServer(Arc<Running>);

struct Running {
    files: Files,
    port: u16,
    task: JoinHandle<()>,
}

impl Drop for Running {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// A file that is being served.
pub struct Offer {
    server: FileServer,
    token: String,
    name: String,
    mime: &'static str,
}

impl FileServer {
    /// Listens on any free port, on every network of this computer.
    pub async fn start() -> io::Result<Self> {
        let listener = match both_families() {
            Ok(listener) => listener,
            Err(_) => TcpListener::bind(("0.0.0.0", 0)).await?,
        };
        let port = listener.local_addr()?.port();
        let files = Files::default();
        let task = tokio::spawn(listen(listener, files.clone()));
        Ok(Self(Arc::new(Running { files, port, task })))
    }

    /// Starts serving a file.
    pub fn offer(&self, path: impl AsRef<Path>) -> io::Result<Offer> {
        let path = fs::canonicalize(path)?;
        if !fs::metadata(&path)?.is_file() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "that is not a file",
            ));
        }
        let mut random = [0; 16];
        getrandom::fill(&mut random).map_err(io::Error::other)?;
        let token = HEXLOWER.encode(&random);
        let ending = ending(&path);
        let mime = mime(&ending);
        // Some players go by the ending. The rest of the name is nobody's business.
        let is_plain =
            !ending.is_empty() && ending.bytes().all(|byte| byte.is_ascii_alphanumeric());
        let name = if is_plain {
            format!("file.{ending}")
        } else {
            "file".to_owned()
        };
        let served = Served {
            path,
            mime,
            was_asked_for: false,
        };
        lock(&self.0.files).insert(token.clone(), served);
        Ok(Offer {
            server: self.clone(),
            token,
            name,
            mime,
        })
    }
}

impl Offer {
    /// The URL under which a device at this address finds the file.
    pub fn url(&self, device: IpAddr) -> io::Result<String> {
        let here = SocketAddr::new(local_address(device)?, self.server.0.port);
        Ok(format!("http://{here}/{}/{}", self.token, self.name))
    }

    /// The type of the file, from its ending.
    pub fn mime(&self) -> &'static str {
        self.mime
    }

    /// Whether anybody has come for the file. When a device says that it cannot open it
    /// and has never been here, something keeps it out, such as a firewall.
    pub fn was_asked_for(&self) -> bool {
        let files = lock(&self.server.0.files);
        files.get(&self.token).is_some_and(|its| its.was_asked_for)
    }
}

impl Drop for Offer {
    fn drop(&mut self) {
        lock(&self.server.0.files).remove(&self.token);
    }
}

/// One socket for IPv6 and IPv4. Windows has to be told that this is wanted.
fn both_families() -> io::Result<TcpListener> {
    let socket = Socket::new(Domain::IPV6, Type::STREAM, None)?;
    socket.set_only_v6(false)?;
    socket.set_nonblocking(true)?;
    socket.bind(&SocketAddr::from(([0_u16; 8], 0)).into())?;
    socket.listen(64)?;
    TcpListener::from_std(socket.into())
}

fn lock(files: &Files) -> MutexGuard<'_, HashMap<String, Served>> {
    files.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The address that this computer has on the way to a device.
pub fn local_address(device: IpAddr) -> io::Result<IpAddr> {
    let any: IpAddr = match device {
        IpAddr::V4(_) => [0, 0, 0, 0].into(),
        IpAddr::V6(_) => [0_u16; 8].into(),
    };
    // Connecting a UDP socket only picks a route. Nothing is sent.
    let socket = UdpSocket::bind((any, 0))?;
    socket.connect((device, 9))?;
    Ok(socket.local_addr()?.ip())
}

fn ending(path: &Path) -> String {
    let ending = path.extension().unwrap_or_default();
    ending.to_string_lossy().to_ascii_lowercase()
}

fn mime(ending: &str) -> &'static str {
    match ending {
        "mp4" | "m4v" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "ts" | "m2ts" => "video/mp2t",
        "mp3" => "audio/mpeg",
        "m4a" | "aac" => "audio/mp4",
        "ogg" | "oga" | "opus" => "audio/ogg",
        "flac" => "audio/flac",
        "wav" => "audio/wav",
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        _ => "application/octet-stream",
    }
}

async fn listen(listener: TcpListener, files: Files) {
    let room = Arc::new(Semaphore::new(CONNECTIONS));
    loop {
        let Ok((stream, _)) = listener.accept().await else {
            tokio::time::sleep(Duration::from_millis(100)).await;
            continue;
        };
        let Ok(place) = room.clone().try_acquire_owned() else {
            continue;
        };
        let files = files.clone();
        tokio::spawn(async move {
            let service = service_fn(move |request| {
                let files = files.clone();
                async move { Ok::<_, Infallible>(answer(&request, &files).await) }
            });
            let _ = http1::Builder::new()
                .timer(TokioTimer::new())
                .header_read_timeout(HEADERS)
                .serve_connection(TokioIo::new(stream), service)
                .await;
            drop(place);
        });
    }
}

type Body = BoxBody<Bytes, io::Error>;

fn nothing(status: StatusCode) -> Response<Body> {
    let body = Empty::new().map_err(|never| match never {}).boxed();
    let mut response = Response::new(body);
    *response.status_mut() = status;
    response
}

async fn answer(request: &Request<Incoming>, files: &Files) -> Response<Body> {
    let token = request.uri().path().split('/').nth(1).unwrap_or_default();
    let served = lock(files).get_mut(token).map(|served| {
        served.was_asked_for = true;
        served.clone()
    });
    let mut response = match *request.method() {
        Method::OPTIONS => nothing(StatusCode::NO_CONTENT),
        Method::GET | Method::HEAD => match served {
            Some(served) => {
                let range = request.headers().get(header::RANGE);
                let range = range.and_then(|range| range.to_str().ok());
                let is_head = request.method() == Method::HEAD;
                send(&served, range, is_head)
                    .await
                    .unwrap_or_else(|_| nothing(StatusCode::NOT_FOUND))
            }
            None => nothing(StatusCode::NOT_FOUND),
        },
        _ => nothing(StatusCode::METHOD_NOT_ALLOWED),
    };
    // Players of other systems are web pages, and a web page asks before it reads.
    let headers = response.headers_mut();
    let fixed = [
        (header::ACCESS_CONTROL_ALLOW_ORIGIN, "*"),
        (header::ACCESS_CONTROL_ALLOW_HEADERS, "Range"),
        (header::ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD"),
        (
            header::ACCESS_CONTROL_EXPOSE_HEADERS,
            "Accept-Ranges, Content-Length, Content-Range",
        ),
        (header::CACHE_CONTROL, "no-store"),
    ];
    for (name, value) in fixed {
        headers.insert(name, HeaderValue::from_static(value));
    }
    response
}

async fn send(served: &Served, range: Option<&str>, is_head: bool) -> io::Result<Response<Body>> {
    let mut file = File::open(&served.path).await?;
    let size = file.metadata().await?.len();
    let part = match range.map(|range| part(range, size)) {
        Some(Part::Nowhere) => {
            let mut response = nothing(StatusCode::RANGE_NOT_SATISFIABLE);
            let all = HeaderValue::from_str(&format!("bytes */{size}"));
            response
                .headers_mut()
                .insert(header::CONTENT_RANGE, all.map_err(io::Error::other)?);
            return Ok(response);
        }
        Some(Part::Of(start, end)) => Some((start, end)),
        Some(Part::All) | None => None,
    };
    let (start, end) = part.unwrap_or((0, size));
    let mut response = Response::builder()
        .header(header::CONTENT_TYPE, served.mime)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, end - start);
    if part.is_some() {
        response = response.status(StatusCode::PARTIAL_CONTENT).header(
            header::CONTENT_RANGE,
            format!("bytes {start}-{}/{size}", end - 1),
        );
    }
    let body = if is_head {
        Empty::new().map_err(|never| match never {}).boxed()
    } else {
        file.seek(SeekFrom::Start(start)).await?;
        let chunks = stream::try_unfold((file, end - start), async |(mut file, left)| {
            if left == 0 {
                return Ok(None);
            }
            let mut chunk = vec![0; left.min(CHUNK as u64) as usize];
            let length = file.read(&mut chunk).await?;
            if length == 0 {
                return Err(io::ErrorKind::UnexpectedEof.into());
            }
            chunk.truncate(length);
            let left = left - length as u64;
            Ok(Some((Frame::data(Bytes::from(chunk)), (file, left))))
        });
        BodyExt::boxed(StreamBody::new(Box::pin(chunks)))
    };
    response.body(body).map_err(io::Error::other)
}

#[derive(Debug, PartialEq)]
enum Part {
    /// From the first number up to, and without, the second.
    Of(u64, u64),
    /// Something that this server does not understand, and may answer with everything.
    All,
    Nowhere,
}

fn part(range: &str, size: u64) -> Part {
    let Some((from, to)) = range
        .strip_prefix("bytes=")
        .filter(|range| !range.contains(','))
        .and_then(|range| range.trim().split_once('-'))
    else {
        return Part::All;
    };
    let number = |text: &str| text.parse::<u64>().ok();
    let (start, end) = match (number(from), number(to)) {
        (Some(start), Some(last)) if last >= start => (start, last.saturating_add(1).min(size)),
        (Some(start), None) if to.is_empty() => (start, size),
        (None, Some(last)) if from.is_empty() && last > 0 => (size.saturating_sub(last), size),
        (None, Some(0)) if from.is_empty() => return Part::Nowhere,
        _ => return Part::All,
    };
    if start < end {
        Part::Of(start, end)
    } else {
        Part::Nowhere
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_part_that_is_asked_for() {
        for (range, expected) in [
            ("bytes=0-", Part::Of(0, 100)),
            ("bytes=0-0", Part::Of(0, 1)),
            ("bytes=90-200", Part::Of(90, 100)),
            ("bytes=-10", Part::Of(90, 100)),
            ("bytes=-500", Part::Of(0, 100)),
            ("bytes=100-", Part::Nowhere),
            ("bytes=-0", Part::Nowhere),
            ("bytes=0-1,5-6", Part::All),
            ("bytes=5-2", Part::All),
            ("lines=1-2", Part::All),
            ("bytes=a-b", Part::All),
        ] {
            assert_eq!(part(range, 100), expected, "{range}");
        }
        assert_eq!(part("bytes=0-", 0), Part::Nowhere);
        assert_eq!(part("bytes=1-18446744073709551615", 100), Part::Of(1, 100));
    }

    #[test]
    fn this_computer_has_an_address_for_itself() {
        let here = IpAddr::from([127, 0, 0, 1]);
        assert_eq!(local_address(here).ok(), Some(here));
    }
}
