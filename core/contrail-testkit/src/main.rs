//! The driver of `spec/conformance/DRIVER.md`: `contrail-core` behind JSON lines on
//! standard input and output, with real sockets.
#![forbid(unsafe_code)]

use std::{
    collections::HashMap,
    io::Write,
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use contrail_core::{
    address::RelayAddress,
    cbor::Value as Cbor,
    identity::Identity,
    message::{Body, Caps, ErrorCode, Mode, Profile, VideoCap},
    net::{
        Net, NetError, ReceiverHandle, SenderHandle, SenderUpdate, TlsOptions, bind, serve_direct,
    },
    pairing::{Pairing, PairingLink, TypedCode},
    receiver::{
        Approval, AskBy, PlayerOrder, PlayerState, PlayerUpdate, Policy, Prompt, Receiver,
        ReceiverEvent, RelayState, Settings,
    },
    sender::{CommandError, Failure, SenderEvent, SenderLink, Target},
};
use contrail_testkit::{
    functions,
    json::{Problem, array, from_cbor, from_hex, text, to_hex, to_map},
    profile,
};
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    sync::mpsc,
    task::JoinHandle,
};

type Answer = Result<Value, Problem>;

/// Writes whole lines, whoever they come from.
#[derive(Clone)]
struct Output(mpsc::UnboundedSender<Value>);

impl Output {
    fn event(&self, handle: u64, name: &str, mut fields: Value) {
        fields["event"] = json!(name);
        fields["handle"] = json!(handle);
        let _ = self.0.send(fields);
    }

    fn answer(&self, id: &Value, answer: Answer) {
        let mut line = match answer {
            Ok(Value::Object(fields)) => Value::Object(fields),
            Ok(_) => json!({}),
            Err(error) => {
                let _ = self
                    .0
                    .send(json!({ "id": id, "ok": false, "error": error }));
                return;
            }
        };
        line["id"] = id.clone();
        line["ok"] = json!(true);
        let _ = self.0.send(line);
    }
}

struct SenderEntry {
    link: SenderHandle,
    /// The requests of the suite that wait for an answer, by the number that the link
    /// gave them.
    waiting: Waiting,
}

type Waiting = Arc<Mutex<HashMap<u64, Value>>>;

struct ReceiverEntry {
    receiver: ReceiverHandle,
    /// The last thing it wanted to have stored.
    stored: Arc<Mutex<Option<Vec<u8>>>>,
    listener: Option<JoinHandle<()>>,
}

struct Driver {
    net: Net,
    output: Output,
    next_handle: u64,
    senders: HashMap<u64, SenderEntry>,
    receivers: HashMap<u64, ReceiverEntry>,
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), NetError> {
    let options = TlsOptions {
        extra_ca: std::env::var_os("CONTRAIL_CA_FILE").map(Into::into),
        ..TlsOptions::default()
    };
    let (lines, mut queue) = mpsc::unbounded_channel::<Value>();
    // Standard output may block, and the sockets should not wait for that.
    let writer = std::thread::spawn(move || {
        let mut out = std::io::stdout().lock();
        while let Some(line) = queue.blocking_recv() {
            if writeln!(out, "{line}").and_then(|()| out.flush()).is_err() {
                return;
            }
        }
    });
    let mut driver = Driver {
        net: Net::new(&options)?,
        output: Output(lines),
        next_handle: 1,
        senders: HashMap::new(),
        receivers: HashMap::new(),
    };
    let mut requests = BufReader::new(tokio::io::stdin()).lines();
    while let Some(line) = requests.next_line().await? {
        match serde_json::from_str::<Value>(&line) {
            Ok(request) => driver.request(request).await,
            Err(error) => eprintln!("not a request: {error}"),
        }
    }
    // Everyone says goodbye before the program ends.
    driver.senders.clear();
    driver.receivers.clear();
    tokio::time::sleep(Duration::from_millis(50)).await;
    drop(driver);
    let _ = tokio::task::spawn_blocking(move || writer.join()).await;
    Ok(())
}

impl Driver {
    async fn request(&mut self, request: Value) {
        let id = request["id"].clone();
        let name = request["do"].as_str().unwrap_or_default().to_owned();
        if let Some(answer) = functions::call(&name, &request) {
            return self.output.answer(&id, answer);
        }
        let answer = match name.as_str() {
            "sender.start" => return self.start_sender(&id, &request).await,
            "receiver.start" => return self.start_receiver(&id, &request).await,
            "sender.send" => match self.send(&id, &request).await {
                // The answer comes with an event.
                Ok(()) => return,
                Err(problem) => Err(problem),
            },
            "sender.stop" => match self.senders.remove(&handle(&request)) {
                Some(_) => Ok(json!({})),
                None => Err(no_handle()),
            },
            _ if name.starts_with("receiver.") => self.receiver(&name, &request).await,
            _ => Err("unknown".to_owned()),
        };
        self.output.answer(&id, answer);
    }

    fn new_handle(&mut self) -> u64 {
        self.next_handle += 1;
        self.next_handle - 1
    }

    // ------------------------------------------------------------ senders

    async fn start_sender(&mut self, id: &Value, request: &Value) {
        let handle = self.new_handle();
        let started = async {
            let identity = identity(request)?;
            let profile = profile(request["name"].as_str().unwrap_or("Conformance sender"));
            let target = &request["target"];
            let target = if let Some(url) = target["link"].as_str() {
                Target::Link(PairingLink::parse(url).map_err(say)?)
            } else if let Some(code) = target["code"].as_str() {
                let code = TypedCode::parse(code).map_err(say)?;
                let relay = RelayAddress::parse(text(target, "relay")?).map_err(say)?;
                match self.net.resolve_code(&relay, code.public_half()).await {
                    Ok(receiver) => Target::Code {
                        receiver,
                        code,
                        relay: Some(relay),
                        direct: vec![],
                    },
                    // A person would see this as the outcome of what they typed.
                    Err(error) => return Ok(Err(error)),
                }
            } else {
                let pairing =
                    Pairing::from_bytes(&from_hex(text(target, "pairing")?)?).map_err(say)?;
                Target::Paired {
                    pairing,
                    direct: vec![],
                }
            };
            Ok::<_, Problem>(Ok((identity, profile, target)))
        };
        let (identity, profile, target) = match started.await {
            Err(problem) => return self.output.answer(id, Err(problem)),
            Ok(Err(error)) => {
                use contrail_core::api::ResolveError;
                let reason = match error {
                    ResolveError::NoSuchCode => "bad_code",
                    ResolveError::RateLimited { .. } => "rate_limited",
                    ResolveError::Failed => "relay",
                };
                self.output.answer(id, Ok(json!({ "handle": handle })));
                return self
                    .output
                    .event(handle, "failed", json!({ "reason": reason }));
            }
            Ok(Ok(started)) => started,
        };
        self.output.answer(id, Ok(json!({ "handle": handle })));
        let (link, updates) = self
            .net
            .run_sender(move |now| SenderLink::new(identity, profile, target, now));
        let waiting = Waiting::default();
        tokio::spawn(tell_of_sender(
            self.output.clone(),
            handle,
            updates,
            waiting.clone(),
        ));
        self.senders.insert(handle, SenderEntry { link, waiting });
    }

    async fn send(&mut self, id: &Value, request: &Value) -> Result<(), Problem> {
        let entry = self.senders.get(&handle(request)).ok_or_else(no_handle)?;
        let kind = text(request, "type")?;
        let map = if request["body"].is_null() {
            Default::default()
        } else {
            to_map(&request["body"])?
        };
        // What the core would not write itself goes out as it is.
        let body = Body::from_parts(kind, &map).unwrap_or_else(|_| Body::Unknown {
            kind: kind.to_owned(),
            body: map,
        });
        let answered = body.is_request();
        let (waiting, id) = (entry.waiting.clone(), id.clone());
        let outcome = entry.link.with(move |link, now| {
            let number = link.send(now, body);
            if answered && let Ok(mut waiting) = waiting.lock() {
                waiting.insert(number, id.clone());
            }
            id
        });
        let id = outcome.await.ok_or("the link has stopped")?;
        if !answered {
            self.output.answer(&id, Ok(json!({ "answer": null })));
        }
        Ok(())
    }

    // ------------------------------------------------------------ receivers

    async fn start_receiver(&mut self, id: &Value, request: &Value) {
        let handle = self.new_handle();
        let started = async {
            let identity = identity(request)?;
            let mut profile: Profile =
                profile(request["name"].as_str().unwrap_or("Conformance receiver"));
            profile.caps = match &request["caps"] {
                Value::Null => caps(),
                caps => match Body::from_parts("caps", &to_map(caps)?).map_err(say)? {
                    Body::Caps(caps) => caps,
                    _ => return Err("these are no caps".to_owned()),
                },
            };
            let relay = match request["relay"].as_str() {
                Some(relay) => Some(RelayAddress::parse(relay).map_err(say)?),
                None => None,
            };
            let listener = match request["direct"].as_bool() {
                Some(true) => Some(bind(0).await.map_err(say)?),
                _ => None,
            };
            let port = match &listener {
                Some(listener) => Some(listener.local_addr().map_err(say)?.port()),
                None => None,
            };
            let settings = Settings {
                relay,
                policy: policy(Policy::default(), &request["policy"])?,
                addresses: port
                    .iter()
                    .map(|port| format!("127.0.0.1:{port}"))
                    .collect(),
                ..Settings::default()
            };
            let state = match request["state"].as_str() {
                Some(state) => Some(from_hex(state)?),
                None => None,
            };
            Ok((identity, profile, settings, state, listener, port))
        };
        let (identity, profile, settings, state, listener, port) = match started.await {
            Ok(started) => started,
            Err(problem) => return self.output.answer(id, Err(problem)),
        };
        // Tried before anything runs, because there is nobody to tell later.
        let make = move |now, state: Option<&[u8]>| {
            let (identity, profile) = (identity.clone(), profile.clone());
            Receiver::new(identity, profile, settings.clone(), state, now, unix_time())
        };
        let device = match make(0, state.as_deref()) {
            Ok(receiver) => receiver.id().to_string(),
            Err(error) => return self.output.answer(id, Err(say(error))),
        };
        let mut answer = json!({ "handle": handle, "deviceId": device });
        if let Some(port) = port {
            answer["port"] = json!(port);
        }
        self.output.answer(id, Ok(answer));

        let stored = Arc::new(Mutex::new(state.clone()));
        let keep = stored.clone();
        let (receiver, events) = self.net.run_receiver(
            move |now| make(now, state.as_deref()).expect("the same state was read a moment ago"),
            move |state| {
                if let Ok(mut stored) = keep.lock() {
                    *stored = Some(state);
                }
            },
        );
        tokio::spawn(tell_of_receiver(self.output.clone(), handle, events));
        let listener = listener.map(|listener| {
            let receiver = receiver.clone();
            tokio::spawn(async move {
                if let Err(error) = serve_direct(listener, receiver).await {
                    eprintln!("the direct port is gone: {error}");
                }
            })
        });
        self.receivers.insert(
            handle,
            ReceiverEntry {
                receiver,
                stored,
                listener,
            },
        );
    }

    async fn receiver(&mut self, name: &str, request: &Value) -> Answer {
        let handle = handle(request);
        if name == "receiver.stop" {
            let entry = self.receivers.remove(&handle).ok_or_else(no_handle)?;
            if let Some(listener) = &entry.listener {
                listener.abort();
            }
            entry
                .receiver
                .with(|receiver, now| receiver.shut_down(now))
                .await;
            // The last state is stored while the engine's outputs are drained.
            entry.receiver.with(|_, _| ()).await;
            let stored = entry.stored.lock().map_err(say)?.clone();
            return Ok(json!({ "state": stored.map(|state| to_hex(&state)) }));
        }
        let receiver = &self.receivers.get(&handle).ok_or_else(no_handle)?.receiver;
        match name {
            "receiver.approve" => {
                let id = request["approval"]
                    .as_u64()
                    .ok_or("approval has to be an id")?;
                let allow = request["allow"].as_bool().unwrap_or(false);
                let remember = request["remember"].as_bool();
                let found = receiver
                    .with(move |receiver, now| receiver.answer(now, id, allow, remember))
                    .await;
                if found == Some(true) {
                    Ok(json!({}))
                } else {
                    Err("not_found".to_owned())
                }
            }
            "receiver.policy" => {
                let changes = request["policy"].clone();
                let done = receiver.with(move |receiver, now| {
                    policy(receiver.policy(), &changes)
                        .map(|policy| receiver.set_policy(now, policy))
                });
                done.await.unwrap_or(Ok(())).map(|()| json!({}))
            }
            "receiver.rotate" => done(receiver.with(|receiver, now| receiver.rotate(now)).await),
            "receiver.player" => {
                let update = player_update(request)?;
                done(
                    receiver
                        .with(move |receiver, now| receiver.player(now, update))
                        .await,
                )
            }
            "receiver.rtc_answer" => {
                let generation = request["gen"].as_u64().ok_or("gen has to be a number")?;
                let sdp = text(request, "sdp")?.to_owned();
                done(
                    receiver
                        .with(move |receiver, now| receiver.rtc_answer(now, generation, sdp))
                        .await,
                )
            }
            "receiver.end" => done(
                receiver
                    .with(|receiver, now| receiver.end_session(now))
                    .await,
            ),
            _ => Err("unknown".to_owned()),
        }
    }
}

fn say(error: impl ToString) -> Problem {
    error.to_string()
}

fn done(result: Option<()>) -> Answer {
    result
        .map(|()| json!({}))
        .ok_or_else(|| "the receiver has stopped".to_owned())
}

fn handle(request: &Value) -> u64 {
    request["handle"].as_u64().unwrap_or(0)
}

fn no_handle() -> Problem {
    "there is no such handle".to_owned()
}

fn unix_time() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |time| time.as_millis() as u64)
}

fn identity(request: &Value) -> Result<Identity, Problem> {
    match &request["identity"] {
        Value::Null => Ok(Identity::generate()),
        keys => Ok(Identity::from_keys(
            &array(keys, "idSeed")?,
            &array(keys, "staticKey")?,
        )),
    }
}

/// What a receiver can do when the suite does not say.
fn caps() -> Caps {
    let texts = |all: &[&str]| all.iter().map(|text| (*text).to_owned()).collect();
    Caps {
        modes: vec![Mode::Url, Mode::Mirror, Mode::File],
        video: vec![VideoCap {
            codec: "h264".to_owned(),
            width: 1920,
            height: 1080,
            fps: 30,
        }],
        audio: texts(&["opus"]),
        mime: texts(&[
            "video/mp4",
            "application/vnd.apple.mpegurl",
            "image/png",
            "image/jpeg",
        ]),
        screen: Some((1920, 1080)),
        volume: true,
        features: Vec::new(),
    }
}

/// A policy with the fields that the suite gives, and the rest as it was.
fn policy(old: Policy, changes: &Value) -> Result<Policy, Problem> {
    Ok(Policy {
        approval: match changes["approval"].as_str() {
            None => old.approval,
            Some("open") => Approval::Open,
            Some("onscreen") => Approval::Onscreen,
            Some("allowlist") => Approval::Allowlist,
            Some(other) => return Err(format!("there is no policy {other}")),
        },
        rotate_code: changes["rotateCode"].as_bool().unwrap_or(old.rotate_code),
        remember: changes["remember"].as_bool().unwrap_or(old.remember),
        ask_by: match changes["approvalMethod"].as_str() {
            None => old.ask_by,
            Some("auto") => AskBy::Auto,
            Some("screen") => AskBy::Screen,
            Some("number") => AskBy::Number,
            Some(other) => return Err(format!("there is no approval method {other}")),
        },
    })
}

fn player_update(request: &Value) -> Result<PlayerUpdate, Problem> {
    let state = match text(request, "state")? {
        "loading" => PlayerState::Loading,
        "playing" => PlayerState::Playing,
        "paused" => PlayerState::Paused,
        "buffering" => PlayerState::Buffering,
        "ended" => PlayerState::Ended,
        "error" => {
            let error = &request["error"];
            let code = error["code"]
                .as_str()
                .or(error.as_str())
                .unwrap_or("internal");
            PlayerState::Error {
                code: ErrorCode::parse(code),
                message: error["message"]
                    .as_str()
                    .unwrap_or("the player failed")
                    .to_owned(),
            }
        }
        other => return Err(format!("a player is never {other}")),
    };
    Ok(PlayerUpdate {
        load: None,
        state,
        position: request["position"].as_u64(),
        duration: request["duration"].as_u64(),
        live: request["live"].as_bool(),
        seekable: request["seekable"].as_bool(),
    })
}

fn fields(body: &Body) -> Value {
    from_cbor(&Cbor::Map(body.to_map()))
}

/// Passes on what a sender's link says.
async fn tell_of_sender(
    output: Output,
    handle: u64,
    mut updates: mpsc::UnboundedReceiver<SenderUpdate>,
    waiting: Waiting,
) {
    let body = |body: Body| json!({ "body": fields(&body) });
    while let Some(update) = updates.recv().await {
        let event = match update {
            SenderUpdate::Save(pairing) => {
                output.event(
                    handle,
                    "paired",
                    json!({ "pairing": to_hex(&pairing.to_bytes()) }),
                );
                continue;
            }
            SenderUpdate::Forget(_) => {
                output.event(handle, "forgotten", json!({}));
                continue;
            }
            SenderUpdate::Event(event) => event,
        };
        match event {
            SenderEvent::Approval(state) => {
                output.event(handle, "pair.state", body(Body::PairState(state)));
            }
            SenderEvent::Caps(caps) => output.event(handle, "caps", body(Body::Caps(caps))),
            SenderEvent::Status(status) => {
                output.event(handle, "status", body(Body::Status(status)))
            }
            SenderEvent::SessionClosed { sid, reason } => {
                output.event(
                    handle,
                    "session.close",
                    body(Body::SessionClose { sid, reason }),
                );
            }
            SenderEvent::RtcIce(ice) => output.event(handle, "rtc.ice", body(Body::RtcIce(ice))),
            SenderEvent::Presence { online } => {
                output.event(handle, "presence", json!({ "online": online }));
            }
            SenderEvent::Answer { id, result } => {
                if let Ok(answer @ Body::RtcAnswer(_)) = &result {
                    output.event(handle, "rtc.answer", json!({ "body": fields(answer) }));
                }
                let asked = waiting
                    .lock()
                    .ok()
                    .and_then(|mut waiting| waiting.remove(&id));
                let Some(asked) = asked else { continue };
                let answer = match result {
                    Ok(body) => Ok(body),
                    Err(CommandError::Refused(refusal)) => Ok(Body::Error(refusal)),
                    Err(error) => Err(say(error)),
                };
                let answer = answer.map(
                    |body| json!({ "answer": { "type": body.kind(), "body": fields(&body) } }),
                );
                output.answer(&asked, answer);
            }
            SenderEvent::Ended(failure) => {
                output.event(handle, "failed", json!({ "reason": reason(&failure) }));
            }
            SenderEvent::Phase(_)
            | SenderEvent::Path(_)
            | SenderEvent::Hello(_)
            | SenderEvent::SwitchedOff
            | SenderEvent::Token(_)
            | SenderEvent::IceServers(_) => {}
        }
    }
}

fn reason(failure: &Failure) -> &'static str {
    match failure {
        Failure::BadCode => "bad_code",
        Failure::RateLimited { .. } => "rate_limited",
        Failure::Unpaired | Failure::Closed(_) => "unpaired",
        Failure::Denied(_) => "denied",
        Failure::Offline => "offline",
        Failure::Relay => "relay",
        Failure::Timeout => "timeout",
        Failure::Busy => "busy",
        Failure::Unsupported => "unsupported",
        Failure::Identity => "identity",
    }
}

/// Passes on what a receiver says.
async fn tell_of_receiver(
    output: Output,
    handle: u64,
    mut events: mpsc::UnboundedReceiver<ReceiverEvent>,
) {
    let mut online = false;
    while let Some(event) = events.recv().await {
        match event {
            ReceiverEvent::Relay(state) => {
                let now = state == RelayState::Online;
                if std::mem::replace(&mut online, now) != now {
                    output.event(handle, "online", json!({ "online": now }));
                }
            }
            ReceiverEvent::Offer(offer) => {
                let code = offer.code.map(|code| code.grouped());
                output.event(handle, "offer", json!({ "code": code, "url": offer.url }));
            }
            ReceiverEvent::Prompt(Prompt {
                id,
                name,
                method,
                number,
                ..
            }) => {
                let mut prompt = json!({ "approval": id, "name": name, "method": method.as_str() });
                if let Some(number) = number {
                    prompt["number"] = json!(number);
                }
                output.event(handle, "approval", prompt);
            }
            ReceiverEvent::PromptClosed { id } => {
                output.event(handle, "approval.closed", json!({ "approval": id }));
            }
            ReceiverEvent::Player(order) => {
                if let Some(order) = player_order(order) {
                    output.event(handle, "player", order);
                }
            }
            ReceiverEvent::Status(_)
            | ReceiverEvent::Devices
            | ReceiverEvent::Token(_)
            | ReceiverEvent::IceServers(_) => {}
        }
    }
}

fn player_order(order: PlayerOrder) -> Option<Value> {
    let named = |name: &str, body: &Body| {
        let mut order = fields(body);
        order["order"] = json!(name);
        order
    };
    Some(match order {
        PlayerOrder::Open {
            sid, mode, title, ..
        } => {
            let mut order = json!({ "order": "open", "sid": sid.as_str(), "mode": mode.as_str() });
            if let Some(title) = title {
                order["title"] = json!(title);
            }
            order
        }
        PlayerOrder::Load(load) => {
            let request = contrail_core::message::MediaLoad {
                sid: load.sid,
                source: load.source,
                mime: load.mime,
                title: load.title,
                poster: load.poster,
                start_at: Some(load.start_at),
                paused: load.paused,
            };
            let mut order = named("load", &Body::MediaLoad(request));
            order["paused"] = json!(load.paused);
            order
        }
        PlayerOrder::Play => json!({ "order": "play" }),
        PlayerOrder::Pause => json!({ "order": "pause" }),
        PlayerOrder::Seek { position } => json!({ "order": "seek", "position": position }),
        PlayerOrder::Volume(volume) => {
            json!({ "order": "volume", "level": volume.level, "muted": volume.muted })
        }
        PlayerOrder::RtcOffer(offer) => named("rtc.offer", &Body::RtcOffer(offer)),
        PlayerOrder::RtcIce(ice) => named("rtc.ice", &Body::RtcIce(ice)),
        PlayerOrder::Close { sid, .. } => json!({ "order": "close", "sid": sid.as_str() }),
        // The driver protocol has no name for this, and the status says it as well.
        PlayerOrder::Halt { .. } => return None,
    })
}
