//! A stand-in for xdg-desktop-portal, for tests: it says yes to everything, and gives a
//! picture that somebody else has put into PipeWire.
//!
//!     cargo run -p contrail-sender --example portal -- <number of the node> <its serial>
//!
//! What it is asked it writes down, a line for each, as JSON. A line that says `keys` is as
//! if somebody pressed the keys that it has handed out last.

#[cfg(target_os = "linux")]
#[tokio::main]
async fn main() -> anyhow::Result<()> {
    linux::run().await
}

#[cfg(not(target_os = "linux"))]
fn main() {}

#[cfg(target_os = "linux")]
mod linux {
    use std::collections::HashMap;
    use std::os::unix::net::UnixStream;
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use anyhow::Context;
    use serde_json::json;
    use tokio::io::{AsyncBufReadExt, BufReader};
    use zbus::message::Header;
    use zbus::object_server::SignalEmitter;
    use zbus::wire::{Fd, ObjectPath, OwnedObjectPath, OwnedVariant, Variant};
    use zbus::{Connection, interface};

    type Options = HashMap<String, OwnedVariant>;
    type Answer = HashMap<String, Variant<'static>>;

    const DESKTOP: &str = "/org/freedesktop/portal/desktop";

    struct ScreenCast {
        node: u32,
        serial: u64,
        /// How many tokens it has handed out. Each is good once.
        tokens: AtomicU32,
    }

    /// `true` for one that keeps the computer awake until it is closed.
    struct Request(bool);

    #[interface(name = "org.freedesktop.portal.Request")]
    impl Request {
        fn close(&self) {
            if self.0 {
                say(json!({ "awake": 0 }));
            }
        }

        #[zbus(signal)]
        async fn response(
            emitter: &SignalEmitter<'_>,
            response: u32,
            results: Answer,
        ) -> zbus::Result<()>;
    }

    struct Session;

    #[interface(name = "org.freedesktop.portal.Session")]
    impl Session {
        fn close(&self) {
            say(json!({ "closed": true }));
        }
    }

    #[interface(name = "org.freedesktop.portal.ScreenCast")]
    impl ScreenCast {
        async fn create_session(
            &self,
            #[zbus(header)] header: Header<'_>,
            #[zbus(connection)] connection: &Connection,
            options: Options,
        ) -> zbus::fdo::Result<OwnedObjectPath> {
            let session = path("session", &header, &text(&options, "session_handle_token"))?;
            connection.object_server().at(&session, Session).await?;
            let results = [(
                "session_handle".to_owned(),
                Variant::from(session.to_string()),
            )];
            answer(&header, connection, &options, results.into()).await
        }

        async fn select_sources(
            &self,
            #[zbus(header)] header: Header<'_>,
            #[zbus(connection)] connection: &Connection,
            _session: ObjectPath<'_>,
            options: Options,
        ) -> zbus::fdo::Result<OwnedObjectPath> {
            say(json!({ "select": {
            "types": number(&options, "types"),
            "cursor": number(&options, "cursor_mode"),
            "persist": number(&options, "persist_mode"),
            "token": text(&options, "restore_token"),
        } }));
            answer(&header, connection, &options, HashMap::new()).await
        }

        async fn start(
            &self,
            #[zbus(header)] header: Header<'_>,
            #[zbus(connection)] connection: &Connection,
            _session: ObjectPath<'_>,
            _parent: String,
            options: Options,
        ) -> zbus::fdo::Result<OwnedObjectPath> {
            let about: Answer = [
                ("size".to_owned(), Variant::from((1280i32, 720i32))),
                ("source_type".to_owned(), Variant::from(1u32)),
                ("pipewire-serial".to_owned(), Variant::from(self.serial)),
            ]
            .into();
            let token = format!("token-{}", self.tokens.fetch_add(1, Ordering::Relaxed) + 1);
            let results = [
                (
                    "streams".to_owned(),
                    Variant::from(vec![(self.node, about)]),
                ),
                ("restore_token".to_owned(), Variant::from(token)),
            ];
            answer(&header, connection, &options, results.into()).await
        }

        async fn open_pipe_wire_remote(
            &self,
            _session: ObjectPath<'_>,
            _options: Options,
        ) -> zbus::fdo::Result<Fd<'static>> {
            say(json!({ "remote": true }));
            let folder = std::env::var("XDG_RUNTIME_DIR").unwrap_or_default();
            let socket = UnixStream::connect(format!("{folder}/pipewire-0"))
                .map_err(|error| zbus::fdo::Error::Failed(error.to_string()))?;
            Ok(Fd::from(std::os::fd::OwnedFd::from(socket)))
        }

        #[zbus(property)]
        fn available_source_types(&self) -> u32 {
            3
        }

        #[zbus(property)]
        fn available_cursor_modes(&self) -> u32 {
            7
        }

        #[zbus(property, name = "version")]
        fn version(&self) -> u32 {
            6
        }
    }

    /// The session that has the keys, and what it calls them.
    type Keys = Arc<Mutex<Option<(OwnedObjectPath, String)>>>;

    struct GlobalShortcuts(Keys);

    #[interface(name = "org.freedesktop.portal.GlobalShortcuts")]
    impl GlobalShortcuts {
        async fn create_session(
            &self,
            #[zbus(header)] header: Header<'_>,
            #[zbus(connection)] connection: &Connection,
            options: Options,
        ) -> zbus::fdo::Result<OwnedObjectPath> {
            let session = path("session", &header, &text(&options, "session_handle_token"))?;
            connection.object_server().at(&session, Session).await?;
            let results = [(
                "session_handle".to_owned(),
                Variant::from(session.to_string()),
            )];
            answer(&header, connection, &options, results.into()).await
        }

        async fn bind_shortcuts(
            &self,
            #[zbus(header)] header: Header<'_>,
            #[zbus(connection)] connection: &Connection,
            session: OwnedObjectPath,
            shortcuts: Vec<(String, Options)>,
            _parent: String,
            options: Options,
        ) -> zbus::fdo::Result<OwnedObjectPath> {
            let mut bound = Vec::new();
            for (name, about) in shortcuts {
                let trigger = text(&about, "preferred_trigger");
                say(json!({ "keys": trigger }));
                let about: Answer = [
                    (
                        "description".to_owned(),
                        Variant::from(text(&about, "description")),
                    ),
                    ("trigger_description".to_owned(), Variant::from(trigger)),
                ]
                .into();
                if let Ok(mut keys) = self.0.lock() {
                    *keys = Some((session.clone(), name.clone()));
                }
                bound.push((name, about));
            }
            let results = [("shortcuts".to_owned(), Variant::from(bound))];
            answer(&header, connection, &options, results.into()).await
        }

        #[zbus(signal)]
        async fn activated(
            emitter: &SignalEmitter<'_>,
            session: ObjectPath<'_>,
            shortcut: &str,
            time: u64,
            options: Answer,
        ) -> zbus::Result<()>;

        #[zbus(property, name = "version")]
        fn version(&self) -> u32 {
            1
        }
    }

    struct Inhibit;

    #[interface(name = "org.freedesktop.portal.Inhibit")]
    impl Inhibit {
        async fn inhibit(
            &self,
            #[zbus(header)] header: Header<'_>,
            #[zbus(connection)] connection: &Connection,
            _window: String,
            flags: u32,
            options: Options,
        ) -> zbus::fdo::Result<OwnedObjectPath> {
            say(json!({ "awake": flags }));
            let request = path("request", &header, &text(&options, "handle_token"))?;
            connection
                .object_server()
                .at(&request, Request(true))
                .await?;
            respond(connection, &request, HashMap::new());
            Ok(request)
        }

        #[zbus(property, name = "version")]
        fn version(&self) -> u32 {
            3
        }
    }

    fn say(line: serde_json::Value) {
        use std::io::Write;
        println!("{line}");
        let _ = std::io::stdout().flush();
    }

    fn text(options: &Options, name: &str) -> String {
        options
            .get(name)
            .and_then(|value| <&str>::try_from(&**value).ok())
            .unwrap_or_default()
            .to_owned()
    }

    fn number(options: &Options, name: &str) -> Option<u32> {
        options
            .get(name)
            .and_then(|value| u32::try_from(&**value).ok())
    }

    /// Where the caller expects an object of this kind to be.
    fn path(kind: &str, header: &Header<'_>, token: &str) -> zbus::fdo::Result<OwnedObjectPath> {
        let sender = header
            .sender()
            .map(|name| name.to_string())
            .unwrap_or_default();
        let sender = sender.trim_start_matches(':').replace('.', "_");
        OwnedObjectPath::try_from(format!("{DESKTOP}/{kind}/{sender}/{token}"))
            .map_err(|error| zbus::fdo::Error::Failed(error.to_string()))
    }

    /// The portal answers with a signal, after the call itself has come back.
    fn respond(connection: &Connection, request: &OwnedObjectPath, results: Answer) {
        let (connection, place) = (connection.clone(), request.clone());
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(100)).await;
            if let Ok(emitter) = SignalEmitter::new(&connection, place) {
                let _ = Request::response(&emitter, 0, results).await;
            }
        });
    }

    async fn answer(
        header: &Header<'_>,
        connection: &Connection,
        options: &Options,
        results: Answer,
    ) -> zbus::fdo::Result<OwnedObjectPath> {
        let request = path("request", header, &text(options, "handle_token"))?;
        connection
            .object_server()
            .at(&request, Request(false))
            .await?;
        respond(connection, &request, results);
        Ok(request)
    }

    pub async fn run() -> anyhow::Result<()> {
        let mut words = std::env::args().skip(1);
        let mut word = || words.next().context("say which node");
        let screencast = ScreenCast {
            node: word()?.parse()?,
            serial: word()?.parse()?,
            tokens: AtomicU32::new(0),
        };
        let keys = Keys::default();
        let connection = zbus::connection::Builder::session()
            .serve_at(DESKTOP, screencast)
            .serve_at(DESKTOP, Inhibit)
            .serve_at(DESKTOP, GlobalShortcuts(keys.clone()))
            .name("org.freedesktop.portal.Desktop")
            .build()
            .await?;
        say(json!({ "ready": true }));
        let emitter = SignalEmitter::new(&connection, DESKTOP)?;
        let mut lines = BufReader::new(tokio::io::stdin()).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            let last = keys.lock().ok().and_then(|keys| keys.clone());
            if line == "keys"
                && let Some((session, name)) = last
            {
                GlobalShortcuts::activated(&emitter, session.as_ref(), &name, 0, Answer::new())
                    .await?;
            }
        }
        std::future::pending().await
    }
}
