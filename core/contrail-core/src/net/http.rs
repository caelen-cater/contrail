//! One HTTP/1.1 request on one connection.

use http_body_util::{BodyExt, Full, Limited};
use hyper::{
    Request,
    body::Bytes,
    header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, HOST, RETRY_AFTER, USER_AGENT},
};
use hyper_util::rt::TokioIo;

use super::{NetError, Place, Stream};
use crate::api::{HttpRequest, HttpResponse};

const MAX_BODY: usize = 256 * 1024;

fn unexpected(error: impl std::fmt::Display) -> NetError {
    NetError::Protocol(error.to_string())
}

pub(super) async fn exchange(
    stream: Box<dyn Stream>,
    place: &Place,
    request: &HttpRequest,
) -> Result<HttpResponse, NetError> {
    let (mut sender, connection) = hyper::client::conn::http1::handshake(TokioIo::new(stream))
        .await
        .map_err(unexpected)?;
    let mut message = Request::builder()
        .method(request.method.as_str())
        .uri(&place.path)
        .header(HOST, &place.authority)
        .header(
            USER_AGENT,
            concat!("contrail-core/", env!("CARGO_PKG_VERSION")),
        )
        .header(ACCEPT, "application/json");
    if let Some(token) = &request.bearer {
        message = message.header(AUTHORIZATION, format!("Bearer {token}"));
    }
    if request.body.is_some() {
        message = message.header(CONTENT_TYPE, "application/json");
    }
    let body = Full::new(Bytes::from(request.body.clone().unwrap_or_default()));
    let message = message.body(body).map_err(unexpected)?;

    let answer = async move {
        let response = sender.send_request(message).await.map_err(unexpected)?;
        let status = response.status().as_u16();
        let retry_after = response
            .headers()
            .get(RETRY_AFTER)
            .and_then(|value| value.to_str().ok()?.trim().parse().ok());
        let body = Limited::new(response.into_body(), MAX_BODY)
            .collect()
            .await
            .map_err(unexpected)?;
        Ok(HttpResponse {
            status,
            retry_after,
            body: body.to_bytes().to_vec(),
        })
    };
    tokio::pin!(answer);
    // The connection only moves while it is polled, and is of no use after the answer.
    tokio::select! {
        answer = &mut answer => answer,
        ended = connection => match ended {
            Ok(()) => answer.await,
            Err(error) => Err(unexpected(error)),
        },
    }
}
