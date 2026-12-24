//! Connects to a name that has several addresses.

use std::io;
use std::net::SocketAddr;
use std::time::Duration;

use tokio::net::{TcpStream, lookup_host};
use tokio::task::JoinSet;
use tokio::time::sleep;

/// How long an address has to itself before the next one is tried as well (RFC 8305).
const HEAD_START: Duration = Duration::from_millis(250);

/// Opens a connection to whichever address of `host` answers first. Many networks
/// hand out IPv6 addresses that lead nowhere, so no address may hold up the others.
pub async fn dial(host: &str, port: u16) -> io::Result<TcpStream> {
    let addresses = lookup_host((host, port)).await?.collect();
    let stream = race(by_turns(addresses), TcpStream::connect).await?;
    stream.set_nodelay(true)?;
    Ok(stream)
}

/// IPv6 and IPv4 in turn, starting with the kind that the system prefers.
fn by_turns(addresses: Vec<SocketAddr>) -> Vec<SocketAddr> {
    let first = addresses.first().is_some_and(SocketAddr::is_ipv6);
    let (one, other): (Vec<_>, Vec<_>) = addresses
        .into_iter()
        .partition(|address| address.is_ipv6() == first);
    let mut other = other.into_iter();
    let mut turns = Vec::new();
    for address in one {
        turns.push(address);
        turns.extend(other.next());
    }
    turns.extend(other);
    turns
}

async fn race<T, F>(addresses: Vec<SocketAddr>, connect: impl Fn(SocketAddr) -> F) -> io::Result<T>
where
    T: Send + 'static,
    F: Future<Output = io::Result<T>> + Send + 'static,
{
    let mut waiting = addresses.into_iter();
    let mut attempts = JoinSet::new();
    let mut reason = io::Error::new(io::ErrorKind::NotFound, "the name has no address");
    loop {
        if let Some(address) = waiting.next() {
            attempts.spawn(connect(address));
        }
        tokio::select! {
            done = attempts.join_next() => match done {
                Some(Ok(Ok(connection))) => return Ok(connection),
                Some(Ok(Err(error))) => reason = error,
                Some(Err(_)) => {}
                None => return Err(reason),
            },
            () = sleep(HEAD_START), if waiting.len() > 0 => {}
        }
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use std::future::pending;
    use std::time::Instant;

    fn addresses(list: &[&str]) -> Vec<SocketAddr> {
        list.iter().map(|text| text.parse().unwrap()).collect()
    }

    #[test]
    fn both_kinds_of_address_take_turns() {
        let mixed = addresses(&["[2001:db8::1]:1", "[2001:db8::2]:1", "192.0.2.1:1"]);
        assert_eq!(
            by_turns(mixed),
            addresses(&["[2001:db8::1]:1", "192.0.2.1:1", "[2001:db8::2]:1"])
        );
        assert_eq!(by_turns(Vec::new()), []);
    }

    #[tokio::test]
    async fn an_address_that_never_answers_holds_nobody_up() {
        let start = Instant::now();
        let won = race(
            addresses(&["192.0.2.1:1", "192.0.2.2:2"]),
            async |address| {
                if address.port() == 1 {
                    pending::<()>().await;
                }
                Ok(address.port())
            },
        );
        assert_eq!(won.await.unwrap(), 2);
        assert!(start.elapsed() < Duration::from_secs(2));
    }

    #[tokio::test]
    async fn the_next_address_does_not_wait_when_one_refuses() {
        let start = Instant::now();
        let refused = || io::Error::from(io::ErrorKind::ConnectionRefused);
        let won = race(
            addresses(&["192.0.2.1:1", "192.0.2.2:2"]),
            move |address| async move { (address.port() == 2).then_some(()).ok_or_else(refused) },
        );
        won.await.unwrap();
        assert!(start.elapsed() < HEAD_START);

        let lost = race(addresses(&["192.0.2.1:1"]), move |_| async move {
            Err::<(), _>(refused())
        });
        assert_eq!(
            lost.await.unwrap_err().kind(),
            io::ErrorKind::ConnectionRefused
        );
        let nowhere = race(Vec::new(), |_| async { Ok(()) }).await;
        assert_eq!(nowhere.unwrap_err().kind(), io::ErrorKind::NotFound);
    }
}
