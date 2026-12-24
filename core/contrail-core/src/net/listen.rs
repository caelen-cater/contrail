//! The receiver's own port, for direct connections (PROTOCOL.md section 6).

use std::{io, time::Duration};

use tokio::{net::TcpListener, time::timeout};
use tokio_tungstenite::{
    accept_hdr_async_with_config,
    tungstenite::{
        handshake::server::{ErrorResponse, Request, Response},
        http::StatusCode,
    },
};

use super::{ReceiverHandle, listener, socket_config};

const UPGRADE_TIMEOUT: Duration = Duration::from_secs(10);

/// Listens on a port, or on any free one when that is taken.
pub async fn bind(port: u16) -> io::Result<TcpListener> {
    match listener(port).await {
        Ok(listener) => Ok(listener),
        Err(_) => listener(0).await,
    }
}

/// Takes direct connections on a port that has no other use, until the listener
/// fails. An app with an HTTP server on the port gives upgraded sockets to
/// [`ReceiverHandle::accept`] instead.
pub async fn serve_direct(listener: TcpListener, receiver: ReceiverHandle) -> io::Result<()> {
    loop {
        let (stream, _) = match listener.accept().await {
            Ok(connection) => connection,
            // Too many open files, or a connection that was gone before it was here.
            Err(error) if is_passing(&error) => {
                tokio::time::sleep(Duration::from_millis(100)).await;
                continue;
            }
            Err(error) => return Err(error),
        };
        let receiver = receiver.clone();
        tokio::spawn(async move {
            let _ = stream.set_nodelay(true);
            let upgrade =
                accept_hdr_async_with_config(stream, only_our_path, Some(socket_config()));
            if let Ok(Ok(socket)) = timeout(UPGRADE_TIMEOUT, upgrade).await {
                receiver.accept(socket);
            }
        });
    }
}

fn is_passing(error: &io::Error) -> bool {
    // EMFILE and ENFILE have no kind of their own.
    matches!(error.raw_os_error(), Some(23 | 24))
        || matches!(
            error.kind(),
            io::ErrorKind::ConnectionAborted
                | io::ErrorKind::ConnectionReset
                | io::ErrorKind::Interrupted
        )
}

#[allow(clippy::result_large_err)]
fn only_our_path(request: &Request, response: Response) -> Result<Response, ErrorResponse> {
    if request.uri().path() == "/v1/ws" {
        return Ok(response);
    }
    let mut refusal = ErrorResponse::new(None);
    *refusal.status_mut() = StatusCode::NOT_FOUND;
    Err(refusal)
}
