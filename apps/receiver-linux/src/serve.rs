//! Takes connections for the local API, the settings page and apps on the same network.
//!
//! Anyone on the network can open one, so none may cost much: a device that opens a
//! thousand and says nothing must not keep the others out.

use std::collections::HashMap;
use std::io;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use axum::extract::ConnectInfo;
use axum::{Extension, Router};
use hyper::server::conn::http1;
use hyper_util::rt::{TokioIo, TokioTimer};
use hyper_util::service::TowerToHyperService;
use tokio::net::TcpListener;

/// Connections from other devices, all of them and for each. A browser opens six.
const FROM_ELSEWHERE: usize = 192;
const FROM_ONE: usize = 24;
/// How long a request may take to say what it wants, and how long an idle connection stays.
const PATIENCE: Duration = Duration::from_secs(10);
const BUFFER: usize = 32 * 1024;

pub async fn serve(listener: TcpListener, router: Router) {
    let seats = Arc::new(Seats::default());
    loop {
        let (stream, from) = match listener.accept().await {
            Ok(connection) => connection,
            Err(error) => {
                tracing::warn!(%error, "a connection could not be taken");
                tokio::time::sleep(Duration::from_millis(200)).await;
                continue;
            }
        };
        let Some(seat) = seats.take(from.ip().to_canonical()) else {
            continue;
        };
        let _ = stream.set_nodelay(true);
        let service = TowerToHyperService::new(router.clone().layer(Extension(ConnectInfo(from))));
        tokio::spawn(async move {
            let _seat = seat;
            let _ = http1::Builder::new()
                .timer(TokioTimer::new())
                .header_read_timeout(PATIENCE)
                .max_buf_size(BUFFER)
                .serve_connection(TokioIo::new(stream), service)
                .with_upgrades()
                .await;
        });
    }
}

#[derive(Default)]
struct Seats(Mutex<HashMap<IpAddr, usize>>);

struct Seat {
    seats: Arc<Seats>,
    from: Option<IpAddr>,
}

impl Seats {
    /// Nothing when there are too many already. This computer itself is never kept out.
    fn take(self: &Arc<Self>, from: IpAddr) -> Option<Seat> {
        let from = (!from.is_loopback()).then_some(from);
        if let Some(from) = from {
            let mut taken = self.0.lock().unwrap_or_else(PoisonError::into_inner);
            let mine = taken.get(&from).copied().unwrap_or_default();
            if mine >= FROM_ONE || taken.values().sum::<usize>() >= FROM_ELSEWHERE {
                return None;
            }
            taken.insert(from, mine + 1);
        }
        Some(Seat {
            seats: self.clone(),
            from,
        })
    }
}

impl Drop for Seat {
    fn drop(&mut self) {
        let Some(from) = self.from else { return };
        let mut taken = self.seats.0.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(count) = taken.get_mut(&from) {
            *count -= 1;
            if *count == 0 {
                taken.remove(&from);
            }
        }
    }
}

/// The user whose program opened this connection, if it came from this computer.
pub fn user_of(from: SocketAddr) -> io::Result<Option<u32>> {
    let IpAddr::V4(ip) = from.ip().to_canonical() else {
        return Ok(None);
    };
    let wanted = format!(
        "{:08X}:{:04X}",
        u32::from_ne_bytes(ip.octets()),
        from.port()
    );
    let table = std::fs::read_to_string("/proc/net/tcp")?;
    Ok(table.lines().find_map(|line| {
        let mut fields = line.split_whitespace();
        (fields.nth(1)? == wanted).then_some(())?;
        fields.nth(5)?.parse().ok()
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::MetadataExt;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpStream;

    #[test]
    fn one_device_cannot_take_all_the_seats() {
        let seats = Arc::new(Seats::default());
        let one: IpAddr = "192.168.1.7".parse().unwrap();
        let mut taken: Vec<_> = (0..FROM_ONE).map(|_| seats.take(one).unwrap()).collect();
        assert!(seats.take(one).is_none());
        assert!(seats.take("192.168.1.8".parse().unwrap()).is_some());
        taken.pop();
        assert!(seats.take(one).is_some());
        for host in 0..=255 {
            let from = IpAddr::from([10, 0, 0, host]);
            taken.extend(seats.take(from));
        }
        assert!(seats.take("10.0.1.1".parse().unwrap()).is_none());
        assert!(seats.take("127.0.0.1".parse().unwrap()).is_some());
        drop(taken);
        assert!(seats.0.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn silence_and_endless_headers_are_cut_off() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let router = Router::new().route("/", axum::routing::get(|| async { "here" }));
        tokio::spawn(serve(listener, router));

        let mut endless = TcpStream::connect(address).await.unwrap();
        endless.write_all(b"GET / HTTP/1.1\r\n").await.unwrap();
        let line = format!("x-more: {}\r\n", "y".repeat(1000));
        let mut sent = 0;
        while endless.write_all(line.as_bytes()).await.is_ok() && sent < 10_000 {
            sent += 1;
        }
        assert!(sent < 10_000, "a header without an end");

        let mut polite = TcpStream::connect(address).await.unwrap();
        polite
            .write_all(b"GET / HTTP/1.1\r\nhost: x\r\nconnection: close\r\n\r\n")
            .await
            .unwrap();
        let mut answer = String::new();
        polite.read_to_string(&mut answer).await.unwrap();
        assert!(answer.ends_with("here"));

        let mut silent = TcpStream::connect(address).await.unwrap();
        let mut rest = Vec::new();
        let closed = tokio::time::timeout(PATIENCE * 2, silent.read_to_end(&mut rest));
        assert!(closed.await.is_ok());
    }

    #[tokio::test]
    async fn a_connection_from_here_has_a_user() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let _client = TcpStream::connect(listener.local_addr().unwrap())
            .await
            .unwrap();
        let (_stream, from) = listener.accept().await.unwrap();
        let me = std::fs::metadata("/proc/self").unwrap().uid();
        assert_eq!(user_of(from).unwrap(), Some(me));
    }
}
