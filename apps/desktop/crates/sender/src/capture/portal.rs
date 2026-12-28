//! The ScreenCast portal, which every Wayland desktop has. The system asks what to
//! share, and the picture comes through PipeWire.

use std::os::fd::{AsRawFd, OwnedFd};
use std::sync::Arc;

use anyhow::Context;
use ashpd::desktop::screencast::{
    CursorMode, Screencast, SelectSourcesOptions, SourceType, Stream as Found,
};
use ashpd::desktop::{PersistMode, ResponseError, Session};

use crate::failure::{Failure, Reason};
use crate::media::Surface;

/// How long a screen on which nothing moves may give no picture. The display needs
/// something to show when it asks for a fresh one.
const STILL_MS: i32 = 250;

/// One thing that the person has allowed us to see, until this is dropped.
pub struct Stream {
    proxy: Screencast,
    session: Arc<Session<Screencast>>,
    node: u32,
    serial: Option<u64>,
}

pub async fn is_there() -> bool {
    let Ok(proxy) = Screencast::new().await else {
        return false;
    };
    let kinds = proxy.available_source_types().await;
    kinds.is_ok_and(|kinds| kinds.contains(SourceType::MONITOR))
        && gst::ElementFactory::find("pipewiresrc").is_some()
}

pub async fn ask(
    surface: Surface,
    token: Option<&str>,
) -> Result<(Stream, Option<String>), Failure> {
    let failed = |error: ashpd::Error| match error {
        ashpd::Error::Response(ResponseError::Cancelled) => Failure::new(Reason::Cancelled),
        error => Failure::new(Reason::ScreenFailed).because(error),
    };
    let proxy = Screencast::new().await.map_err(failed)?;
    let session = proxy
        .create_session(Default::default())
        .await
        .map_err(failed)?;
    let (found, token) = match select(&proxy, &session, surface, token).await {
        Ok(found) => found,
        Err(error) => {
            let _ = session.close().await;
            return Err(failed(error));
        }
    };
    let stream = Stream {
        proxy,
        session: Arc::new(session),
        node: found.pipe_wire_node_id(),
        serial: found.pipewire_serial(),
    };
    Ok((stream, token))
}

async fn select(
    proxy: &Screencast,
    session: &Session<Screencast>,
    surface: Surface,
    token: Option<&str>,
) -> ashpd::Result<(Found, Option<String>)> {
    let kind = match surface {
        Surface::Window => SourceType::WINDOW,
        Surface::Screen | Surface::Region => SourceType::MONITOR,
    };
    let options = SelectSourcesOptions::default()
        .set_sources(kind)
        .set_multiple(false)
        // It is left out unless it is asked for.
        .set_cursor_mode(CursorMode::EMBEDDED)
        .set_persist_mode(PersistMode::ExplicitlyRevoked)
        .set_restore_token(token);
    proxy.select_sources(session, options).await?.response()?;
    let answer = proxy
        .start(session, None, Default::default())
        .await?
        .response()?;
    let found = answer
        .streams()
        .first()
        .cloned()
        .ok_or(ashpd::Error::Response(ResponseError::Other))?;
    Ok((found, answer.restore_token().map(str::to_owned)))
}

impl Stream {
    /// A connection to PipeWire that sees this stream and nothing else.
    pub(crate) async fn remote(&self) -> anyhow::Result<OwnedFd> {
        let remote = self
            .proxy
            .open_pipe_wire_remote(&self.session, Default::default());
        Ok(remote.await?)
    }

    pub(crate) fn element(&self, remote: &OwnedFd) -> anyhow::Result<gst::Element> {
        let source = gst::ElementFactory::make("pipewiresrc")
            .property("fd", remote.as_raw_fd())
            .property("do-timestamp", true)
            .property("keepalive-time", STILL_MS)
            .property("always-copy", true);
        // A node's number may be given to another one later. Its serial never is.
        let source = match self.serial {
            Some(serial) => source.property("target-object", serial.to_string()),
            None => source.property("path", self.node.to_string()),
        };
        source
            .build()
            .context("GStreamer's PipeWire plugin is missing")
    }
}

impl Drop for Stream {
    /// Gives the permission back, and with it goes the sign that the desktop shows.
    fn drop(&mut self) {
        let session = self.session.clone();
        if let Ok(runtime) = tokio::runtime::Handle::try_current() {
            runtime.spawn(async move { session.close().await });
        }
    }
}
