//! A file for a display on the same network, over HTTP (PROTOCOL.md, section 13).
//!
//! Whoever knows the address may read the file, so the address holds 128 random bits,
//! and it goes to the display alone, over the sealed channel.

use std::convert::Infallible;
use std::io;
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};

use contrail_core::rng::Rng;
use futures_util::Stream;
use http_body_util::combinators::BoxBody;
use http_body_util::{BodyExt, Empty, StreamBody};
use hyper::body::{Bytes, Frame, Incoming};
use hyper::header::{self, HeaderValue};
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::{TokioIo, TokioTimer};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio::net::TcpListener;
use tokio::task::JoinHandle;

const PIECE: usize = 64 * 1024;

/// One file, for as long as this lives.
pub struct Served {
    pub url: String,
    task: JoinHandle<()>,
}

impl Drop for Served {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// `at` is the address of this computer that the display is talking to.
pub async fn serve(path: PathBuf, at: IpAddr) -> io::Result<Served> {
    let listener = TcpListener::bind(SocketAddr::new(at, 0)).await?;
    let address = listener.local_addr()?;
    let secret = data_encoding::HEXLOWER.encode(&Rng::system().bytes::<16>());
    // The player looks at the extension when the type does not help.
    let extension = path
        .extension()
        .and_then(|extension| extension.to_str())
        .filter(|extension| extension.bytes().all(|b| b.is_ascii_alphanumeric()))
        .map(|extension| format!(".{}", extension.to_lowercase()))
        .unwrap_or_default();
    let place = format!("/{secret}/file{extension}");
    let url = format!("http://{address}{place}");
    let task = tokio::spawn(async move {
        // Connections end with the task that made them.
        let mut connections = tokio::task::JoinSet::new();
        loop {
            tokio::select! {
                Some(_) = connections.join_next() => {}
                accepted = listener.accept() => {
                    let Ok((stream, _)) = accepted else { continue };
                    let _ = stream.set_nodelay(true);
                    let (path, place) = (path.clone(), place.clone());
                    let service = service_fn(move |request| {
                        let (path, place) = (path.clone(), place.clone());
                        async move { Ok::<_, Infallible>(answer(&request, &path, &place).await) }
                    });
                    connections.spawn(async move {
                        let _ = http1::Builder::new()
                            .timer(TokioTimer::new())
                            .serve_connection(TokioIo::new(stream), service)
                            .await;
                    });
                }
            }
        }
    });
    Ok(Served { url, task })
}

type Body = BoxBody<Bytes, io::Error>;

async fn answer(request: &Request<Incoming>, path: &Path, place: &str) -> Response<Body> {
    if request.uri().path() != place {
        return only(StatusCode::NOT_FOUND);
    }
    if !matches!(*request.method(), Method::GET | Method::HEAD) {
        return only(StatusCode::METHOD_NOT_ALLOWED);
    }
    let range = request
        .headers()
        .get(header::RANGE)
        .and_then(|value| value.to_str().ok());
    match read(path, range, *request.method() == Method::HEAD).await {
        Ok(response) => response,
        Err(error) => {
            tracing::warn!(%error, "the file cannot be read");
            only(StatusCode::NOT_FOUND)
        }
    }
}

async fn read(path: &Path, range: Option<&str>, head: bool) -> io::Result<Response<Body>> {
    let mut file = tokio::fs::File::open(path).await?;
    let size = file.metadata().await?.len();
    let part = match range.map(|range| part_of(range, size)) {
        Some(Part::Outside) => {
            let mut response = only(StatusCode::RANGE_NOT_SATISFIABLE);
            if let Ok(value) = HeaderValue::from_str(&format!("bytes */{size}")) {
                response.headers_mut().insert(header::CONTENT_RANGE, value);
            }
            return Ok(response);
        }
        Some(Part::Some(start, end)) => Some((start, end)),
        Some(Part::Whole) | None => None,
    };
    let (start, end) = part.unwrap_or((0, size));
    let body = if head {
        Empty::new().map_err(|never| match never {}).boxed()
    } else {
        file.seek(io::SeekFrom::Start(start)).await?;
        StreamBody::new(pieces(file, end - start)).boxed()
    };
    let mut response = Response::builder()
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, end - start)
        .header(
            header::CONTENT_TYPE,
            crate::kinds::mime(path).unwrap_or("application/octet-stream"),
        );
    if part.is_some() {
        response = response.status(StatusCode::PARTIAL_CONTENT).header(
            header::CONTENT_RANGE,
            format!("bytes {start}-{}/{size}", end - 1),
        );
    }
    response.body(body).map_err(io::Error::other)
}

fn pieces(
    file: tokio::fs::File,
    length: u64,
) -> impl Stream<Item = io::Result<Frame<Bytes>>> + Send + Sync {
    futures_util::stream::try_unfold((file, length), |(mut file, left)| async move {
        if left == 0 {
            return Ok(None);
        }
        let mut piece = vec![0; PIECE.min(usize::try_from(left).unwrap_or(PIECE))];
        let got = file.read(&mut piece).await?;
        if got == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        piece.truncate(got);
        Ok(Some((
            Frame::data(Bytes::from(piece)),
            (file, left - got as u64),
        )))
    })
}

fn only(status: StatusCode) -> Response<Body> {
    let mut response = Response::new(Empty::new().map_err(|never| match never {}).boxed());
    *response.status_mut() = status;
    response
}

#[derive(Debug, PartialEq, Eq)]
enum Part {
    Whole,
    /// From the first up to and without the second.
    Some(u64, u64),
    Outside,
}

/// What a `Range` header asks for. One that makes no sense, or asks for several parts at
/// once, gets the whole file, as RFC 9110 allows.
fn part_of(range: &str, size: u64) -> Part {
    let Some((from, to)) = range
        .strip_prefix("bytes=")
        .and_then(|range| range.trim().split_once('-'))
    else {
        return Part::Whole;
    };
    let (start, end) = match (from.parse::<u64>(), to.parse::<u64>()) {
        (Ok(from), Ok(to)) if from <= to => (from, to.saturating_add(1).min(size)),
        (Ok(from), Err(_)) if to.is_empty() => (from, size),
        // The last so many bytes.
        (Err(_), Ok(last)) if from.is_empty() && last > 0 => (size.saturating_sub(last), size),
        _ => return Part::Whole,
    };
    if start >= size {
        return Part::Outside;
    }
    Part::Some(start, end)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::AsyncWriteExt;
    use tokio::net::TcpStream;

    #[test]
    fn a_range_is_read_the_way_players_write_it() {
        assert_eq!(part_of("bytes=0-", 100), Part::Some(0, 100));
        assert_eq!(part_of("bytes=10-19", 100), Part::Some(10, 20));
        assert_eq!(part_of("bytes=90-500", 100), Part::Some(90, 100));
        assert_eq!(part_of("bytes=-10", 100), Part::Some(90, 100));
        assert_eq!(part_of("bytes=-500", 100), Part::Some(0, 100));
        assert_eq!(part_of("bytes=100-", 100), Part::Outside);
        assert_eq!(part_of("bytes=5-1", 100), Part::Whole);
        assert_eq!(part_of("bytes=0-1,5-6", 100), Part::Whole);
        assert_eq!(part_of("lines=1-2", 100), Part::Whole);
    }

    async fn ask(url: &str, more: &str) -> String {
        let (host, path) = url
            .strip_prefix("http://")
            .unwrap()
            .split_once('/')
            .unwrap();
        let mut stream = TcpStream::connect(host).await.unwrap();
        let request =
            format!("GET /{path} HTTP/1.1\r\nhost: {host}\r\nconnection: close\r\n{more}\r\n");
        stream.write_all(request.as_bytes()).await.unwrap();
        let mut answer = String::new();
        stream.read_to_string(&mut answer).await.unwrap();
        answer
    }

    #[tokio::test]
    async fn gives_the_file_to_whoever_knows_its_address() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("My film.MP4");
        std::fs::write(&path, "0123456789").unwrap();
        let served = serve(path.clone(), "127.0.0.1".parse().unwrap())
            .await
            .unwrap();
        assert!(served.url.ends_with("/file.mp4"), "{}", served.url);
        assert!(!served.url.contains("film"));

        let whole = ask(&served.url, "").await;
        assert!(whole.starts_with("HTTP/1.1 200"), "{whole}");
        assert!(whole.contains("content-type: video/mp4"), "{whole}");
        assert!(whole.ends_with("\r\n\r\n0123456789"), "{whole}");
        let part = ask(&served.url, "range: bytes=2-4\r\n").await;
        assert!(part.starts_with("HTTP/1.1 206"), "{part}");
        assert!(part.contains("content-range: bytes 2-4/10"), "{part}");
        assert!(part.ends_with("\r\n\r\n234"), "{part}");
        let outside = ask(&served.url, "range: bytes=10-\r\n").await;
        assert!(outside.starts_with("HTTP/1.1 416"), "{outside}");
        let guess = served.url.replace("/file", "/other");
        assert!(ask(&guess, "").await.starts_with("HTTP/1.1 404"));

        std::fs::remove_file(&path).unwrap();
        assert!(ask(&served.url, "").await.starts_with("HTTP/1.1 404"));
        let address = served.url.split('/').nth(2).unwrap().to_owned();
        drop(served);
        tokio::task::yield_now().await;
        assert!(TcpStream::connect(address).await.is_err());
    }
}
