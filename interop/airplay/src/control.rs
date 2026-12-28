//! The connection on which a device is asked things, one at a time, and the session on it
//! that a film needs.

use std::{
    collections::VecDeque,
    io,
    net::SocketAddr,
    sync::{
        Arc, Mutex, PoisonError,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use contrail_core::rng::Rng;
use tokio::{
    net::{TcpStream, UdpSocket},
    task::JoinHandle,
    time::{sleep, timeout},
};

use crate::{
    pairing::{Pairing, PairingError, Setup, Verify, hello},
    plist::{Map, Value},
    wire::{Channel, Message, uuid},
};

const CONNECT: Duration = Duration::from_secs(5);
/// How long a device may take to answer, as in PROTOCOL.md section 16.
const ANSWER: Duration = Duration::from_secs(10);

/// What this sender says it is. Devices have only been seen to take what an iPhone says,
/// so it says what pyatv does.
const AGENT: &str = "AirPlay/550.10";
/// A stream of commands for the device's player, and the kind of client that sends them.
const COMMANDS: i64 = 130;
const COMMANDS_CLIENT: &str = "A6B27562-B43A-4F2D-B75F-82391E250194";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Trouble {
    /// The device has closed the connection.
    Closed,
    /// It does not answer.
    Silent,
    /// It said no, with this number.
    Status(u16),
    /// It does not go on, and nothing from it has come through that it has to ask first.
    ShutOut,
    Pairing(PairingError),
}

impl From<io::Error> for Trouble {
    fn from(error: io::Error) -> Self {
        match error.kind() {
            io::ErrorKind::TimedOut
            | io::ErrorKind::HostUnreachable
            | io::ErrorKind::NetworkUnreachable => Self::Silent,
            _ => Self::Closed,
        }
    }
}

impl From<PairingError> for Trouble {
    fn from(error: PairingError) -> Self {
        Self::Pairing(error)
    }
}

type Answer = Result<Message, Trouble>;

/// What was said lately, for finding out why a device does not play: the names of requests
/// and what came of them, and nothing that they held.
#[derive(Clone, Default)]
pub struct Trace(Arc<Mutex<VecDeque<String>>>);

impl Trace {
    const LENGTH: usize = 40;

    pub fn add(&self, words: String) {
        let mut trace = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if trace.len() == Self::LENGTH {
            trace.pop_front();
        }
        trace.push_back(words);
    }

    pub fn take(&self) -> Vec<String> {
        let mut trace = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        trace.drain(..).collect()
    }
}

/// How a connection is paired: once with a code, each time anew, and proving either.
#[derive(Clone, Copy)]
enum Kind {
    Kept = 3,
    Transient = 4,
}

pub struct Control {
    channel: Channel,
    pub here: SocketAddr,
    pub device: SocketAddr,
    /// What both sides know after pairing. All other keys come from it.
    secret: Option<Vec<u8>>,
    number: u32,
    /// How the device names this sender when it wants something of it.
    remote: u64,
    uri: String,
    session: Option<String>,
    trace: Trace,
}

impl Control {
    pub async fn dial(
        addresses: &[SocketAddr],
        trace: Trace,
        rng: &mut Rng,
    ) -> Result<Self, Trouble> {
        let mut last = Trouble::Silent;
        for address in addresses {
            match timeout(CONNECT, TcpStream::connect(address)).await {
                Ok(Ok(stream)) => {
                    let channel = Channel::new(stream);
                    let (here, device) = channel.ends()?;
                    let number = u32::from_be_bytes(rng.bytes());
                    return Ok(Self {
                        uri: format!("rtsp://{}/{number}", here.ip()),
                        channel,
                        here,
                        device,
                        secret: None,
                        number: 0,
                        remote: u64::from_be_bytes(rng.bytes()),
                        session: None,
                        trace,
                    });
                }
                Ok(Err(error)) => last = error.into(),
                Err(_) => {}
            }
        }
        // Refused is as good as not there, before there has been a connection.
        Err(match last {
            Trouble::Closed => Trouble::Silent,
            other => other,
        })
    }

    async fn exchange(&mut self, message: Message) -> Answer {
        let mut words = message.start.split(' ');
        let (method, path) = (words.next(), words.next().unwrap_or_default());
        // An address of the session has nothing in it that helps.
        let path = path.split('?').next().filter(|path| path.starts_with('/'));
        let name = [method, path].into_iter().flatten().collect::<Vec<_>>();
        let name = name.join(" ");
        self.exchange_as(&name, message).await
    }

    async fn exchange_as(&mut self, name: &str, message: Message) -> Answer {
        let answer = self.ask(message).await;
        let is_routine = ["POST /feedback", "GET /playback-info", "playbackInfo"].contains(&name);
        match &answer {
            Ok(_) if is_routine => {}
            Ok(answer) => self.trace.add(format!("{name} {}", answer.status())),
            Err(Trouble::Status(status)) => self.trace.add(format!("{name} {status}")),
            Err(trouble) => self.trace.add(format!("{name} {trouble:?}")),
        }
        answer
    }

    async fn ask(&mut self, message: Message) -> Answer {
        self.number += 1;
        let remote = format!("{:016X}", self.remote);
        let message = message
            .with("CSeq", self.number)
            .with("User-Agent", AGENT)
            .with("DACP-ID", &remote)
            .with("Active-Remote", self.remote as u32)
            .with("Client-Instance", &remote);
        let answered = async {
            self.channel.send(&message).await?;
            self.channel.receive().await
        };
        let answer = match timeout(ANSWER, answered).await {
            Ok(answer) => answer?,
            Err(_) => return Err(Trouble::Silent),
        };
        // Not every device says which question it answers. One that names another is out of
        // step, or it is not the device.
        let number = answer.header("CSeq").and_then(|text| text.parse().ok());
        if number.is_some_and(|number: u32| number != self.number) {
            return Err(Trouble::Closed);
        }
        match answer.status() {
            200..=299 => Ok(answer),
            status => Err(Trouble::Status(status)),
        }
    }

    pub async fn rtsp(&mut self, method: &str, body: Option<&Map>) -> Answer {
        let uri = self.uri.clone();
        self.rtsp_at(method, &uri, body).await
    }

    async fn rtsp_at(&mut self, method: &str, uri: &str, body: Option<&Map>) -> Answer {
        let mut message = Message::new(format!("{method} {uri} RTSP/1.0"));
        if let Some(session) = &self.session {
            message = message.with("Session", session);
        }
        if let Some(body) = body {
            message = message.plist(body);
        }
        self.exchange(message).await
    }

    pub async fn http(&mut self, method: &str, path: &str, body: Option<&Map>) -> Answer {
        let mut message = Message::new(format!("{method} {path} HTTP/1.1"));
        if let Some(body) = body {
            message = message.with("X-Apple-ProtocolVersion", 1).plist(body);
        }
        self.exchange(message).await
    }

    /// What the device says of itself. It tells everybody.
    pub async fn info(&mut self) -> Result<Map, Trouble> {
        let answer = self.rtsp_at("GET", "/info", None).await?;
        Ok(answer.map().unwrap_or_default())
    }

    // ------------------------------------------------------------ pairing

    async fn pair(&mut self, path: &str, kind: Kind, body: Vec<u8>) -> Result<Vec<u8>, Trouble> {
        let message = Message::new(format!("POST {path} HTTP/1.1"))
            .with("X-Apple-HKP", kind as u8)
            .body("application/octet-stream", body);
        Ok(self.exchange(message).await?.body)
    }

    fn agree(&mut self, secret: &[u8]) -> Result<(), Trouble> {
        self.channel.encrypt(
            secret,
            "Control-Salt",
            "Control-Write-Encryption-Key",
            "Control-Read-Encryption-Key",
        )?;
        self.secret = Some(secret.to_vec());
        Ok(())
    }

    /// For a device that takes everybody.
    pub async fn pair_for_now(&mut self, code: &str, rng: &mut Rng) -> Result<(), Trouble> {
        let kind = Kind::Transient;
        let answer = self.pair("/pair-setup", kind, hello(false)).await?;
        let (setup, proof) = Setup::new(&answer, code, rng)?;
        let answer = self.pair("/pair-setup", kind, proof).await?;
        let secret = setup.secret(&answer)?.to_vec();
        self.agree(&secret)
    }

    pub async fn show_code(&mut self) -> Result<(), Trouble> {
        let message = Message::new("POST /pair-pin-start HTTP/1.1".to_owned())
            .with("X-Apple-HKP", Kind::Kept as u8);
        self.exchange(message).await.map(drop)
    }

    /// Pairs for good. The connection is of no further use after that.
    pub async fn pair_for_good(
        &mut self,
        device: &str,
        code: &str,
        name: &str,
        rng: &mut Rng,
    ) -> Result<Pairing, Trouble> {
        let kind = Kind::Kept;
        let answer = self.pair("/pair-setup", kind, hello(true)).await?;
        let (setup, proof) = Setup::new(&answer, code, rng)?;
        let answer = self.pair("/pair-setup", kind, proof).await?;
        setup.secret(&answer)?;
        let (introduced, message) = setup.introduce(name, rng);
        let answer = self.pair("/pair-setup", kind, message).await?;
        Ok(setup.finish(introduced, device, &answer)?)
    }

    pub async fn verify(&mut self, pairing: &Pairing, rng: &mut Rng) -> Result<(), Trouble> {
        let kind = Kind::Kept;
        let (verify, message) = Verify::new(pairing, rng);
        let answer = self.pair("/pair-verify", kind, message).await?;
        let (proof, secret) = verify.prove(&answer)?;
        let answer = self.pair("/pair-verify", kind, proof).await?;
        Verify::finish(&answer)?;
        self.agree(&secret)
    }
}

/// How a film is asked for.
pub enum Way {
    /// By commands, on a stream with this name.
    Queue(String),
    /// With `/play`, which Apple TVs from tvOS 18 on and televisions of other makers have
    /// no more use for.
    Play,
}

/// What a device needs around a film. The film ends with it.
pub struct Session {
    id: String,
    pub way: Way,
    /// On which the device tells what it is doing.
    pub events: Option<Channel>,
    clock: JoinHandle<()>,
}

impl Drop for Session {
    fn drop(&mut self) {
        self.clock.abort();
    }
}

impl Session {
    pub async fn new(control: &mut Control, name: &str, rng: &mut Rng) -> Result<Self, Trouble> {
        let socket = UdpSocket::bind((control.here.ip(), 0)).await?;
        let port = socket.local_addr()?.port();
        let was_asked = Arc::new(AtomicBool::new(false));
        let mut session = Self {
            id: uuid(rng),
            way: Way::Play,
            events: None,
            clock: tokio::spawn(tell_the_time(socket, control.device, was_asked.clone())),
        };
        let why = |trouble| match trouble {
            Trouble::Silent | Trouble::Status(500..) if !was_asked.load(Ordering::Relaxed) => {
                Trouble::ShutOut
            }
            trouble => trouble,
        };
        let me = made_up_address(rng);
        let body = Map::from([
            ("deviceID", me.clone().into()),
            ("macAddress", me.clone().into()),
            ("sessionUUID", session.id.clone().into()),
            ("sessionCorrelationUUID", uuid(rng).into()),
            ("timingPort", i64::from(port).into()),
            ("timingProtocol", "NTP".into()),
            ("isMultiSelectAirPlay", true.into()),
            ("groupContainsGroupLeader", false.into()),
            ("model", "iPhone14,3".into()),
            ("name", name.into()),
            ("osBuildVersion", "20F66".into()),
            ("osName", "iPhone OS".into()),
            ("osVersion", "16.5".into()),
            ("senderSupportsRelay", false.into()),
            ("sourceVersion", "690.7.1".into()),
            ("statsCollectionEnabled", false.into()),
        ]);
        let answer = match control.rtsp("SETUP", Some(&body)).await {
            // The oldest ones play without any of this.
            Err(Trouble::Status(_)) if control.secret.is_none() => return Ok(session),
            answer => answer.map_err(why)?,
        };
        control.session = answer.header("Session").map(str::to_owned);
        let port = answer.map().and_then(|map| map.whole("eventPort"));
        if let Some(port @ 1..) = port.and_then(|port| u16::try_from(port).ok()) {
            session.events = open_events(control, port).await;
        }
        // Apple TVs want to be asked again before they go on.
        match control.info().await {
            Ok(_) | Err(Trouble::Status(_)) => {}
            Err(trouble) => return Err(trouble),
        }
        control.rtsp("RECORD", None).await.map_err(why)?;
        // The answers to commands come as events.
        if session.events.is_some() {
            session.way = commands(control, &me, rng).await?;
        }
        Ok(session)
    }

    /// Asks the device's player for something.
    pub async fn command(&self, control: &mut Control, kind: &str, mut command: Map) -> Answer {
        let Way::Queue(stream) = &self.way else {
            return Err(Trouble::Status(404));
        };
        command.set("type", kind);
        let data = Map::from([("data", crate::plist::write(&command).into())]);
        let message = Message::new("POST /command HTTP/1.1".to_owned())
            .with("X-Apple-ProtocolVersion", 1)
            .with("X-Apple-Session-ID", &self.id)
            .with("X-Apple-StreamID", stream)
            .plist(&Map::from([("params", data.into())]));
        control.exchange_as(kind, message).await
    }

    pub async fn set_volume(control: &mut Control, decibels: f64) -> Answer {
        let message = Message::new(format!("SET_PARAMETER {} RTSP/1.0", control.uri)).body(
            "text/parameters",
            format!("volume: {decibels:.6}\r\n").into(),
        );
        control.exchange(message).await
    }
}

async fn open_events(control: &Control, port: u16) -> Option<Channel> {
    // Some name the port a moment before they listen there.
    for _ in 0..5 {
        let address = SocketAddr::new(control.device.ip(), port);
        if let Ok(Ok(stream)) = timeout(CONNECT, TcpStream::connect(address)).await {
            let mut channel = Channel::new(stream);
            if let Some(secret) = &control.secret {
                // Those are named as seen from the device.
                let encrypted = channel.encrypt(
                    secret,
                    "Events-Salt",
                    "Events-Read-Encryption-Key",
                    "Events-Write-Encryption-Key",
                );
                encrypted.ok()?;
            }
            return Some(channel);
        }
        sleep(Duration::from_millis(250)).await;
    }
    None
}

async fn commands(control: &mut Control, me: &str, rng: &mut Rng) -> Result<Way, Trouble> {
    let stream = Map::from([
        ("type", COMMANDS.into()),
        ("controlType", 1_i64.into()),
        ("channelID", format!("{me}-RCS-1").into()),
        ("clientUUID", uuid(rng).into()),
        ("clientTypeUUID", COMMANDS_CLIENT.into()),
    ]);
    let body = Map::from([("streams", Value::List(vec![stream.into()]))]);
    let answer = match control.rtsp("SETUP", Some(&body)).await {
        Ok(answer) => answer.map().unwrap_or_default(),
        Err(Trouble::Status(_)) => return Ok(Way::Play),
        Err(trouble) => return Err(trouble),
    };
    let stream = match answer.list("streams").first() {
        Some(Value::Map(stream)) => stream,
        _ => return Ok(Way::Play),
    };
    Ok(match stream.get("streamID") {
        Some(Value::Whole(id)) => Way::Queue((*id as u64).to_string()),
        Some(Value::Text(id)) => Way::Queue(id.clone()),
        _ => Way::Play,
    })
}

/// The address of a network card that does not exist, so that nothing about this computer
/// is told.
fn made_up_address(rng: &mut Rng) -> String {
    let mut bytes: [u8; 6] = rng.bytes();
    bytes[0] = bytes[0] & 0xfc | 0x02;
    bytes.map(|byte| format!("{byte:02X}")).join(":")
}

/// Devices ask for the time before they play, and wait for the answer.
async fn tell_the_time(socket: UdpSocket, device: SocketAddr, was_asked: Arc<AtomicBool>) {
    let mut request = [0; 64];
    loop {
        // An error here is about an answer that did not arrive, not about the socket.
        let Ok((size, from)) = socket.recv_from(&mut request).await else {
            continue;
        };
        if from.ip() != device.ip() {
            continue;
        }
        if let Some(answer) = time_answer(&request[..size], now()) {
            was_asked.store(true, Ordering::Relaxed);
            let _ = socket.send_to(&answer, from).await;
        }
    }
}

/// Seconds since 1900, and the part of a second.
fn now() -> u64 {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let part = (u64::from(now.subsec_nanos()) << 32) / 1_000_000_000;
    (now.as_secs() + 2_208_988_800) << 32 | part
}

fn time_answer(request: &[u8], now: u64) -> Option<[u8; 32]> {
    let asked = request.get(24..32)?;
    if request[1] & 0x7f != 0x52 {
        return None;
    }
    let mut answer = [0; 32];
    answer[..4].copy_from_slice(&[0x80, 0xd3, request[2], request[3]]);
    answer[8..16].copy_from_slice(asked);
    answer[16..24].copy_from_slice(&now.to_be_bytes());
    answer[24..].copy_from_slice(&now.to_be_bytes());
    Some(answer)
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    use super::*;

    #[test]
    fn the_time_is_told_to_whoever_asks_for_it() {
        let mut request = [0; 32];
        request[..4].copy_from_slice(&[0x80, 0xd2, 0, 7]);
        request[24..].copy_from_slice(&[9; 8]);
        let answer = time_answer(&request, 5 << 32).unwrap();
        assert_eq!(answer[..4], [0x80, 0xd3, 0, 7]);
        assert_eq!(answer[8..16], [9; 8]);
        assert_eq!(answer[16..24], (5_u64 << 32).to_be_bytes());
        // Another answer, or two of these would go on for ever.
        assert!(time_answer(&answer, 0).is_none());
        assert!(time_answer(&request[..31], 0).is_none());
    }

    #[tokio::test]
    async fn an_answer_to_another_question_is_not_taken() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move {
            for number in ["CSeq: 1\r\n", "", "CSeq: 2\r\n"] {
                let (mut stream, _) = listener.accept().await.unwrap();
                let answer = format!("RTSP/1.0 200 OK\r\n{number}\r\n");
                stream.write_all(answer.as_bytes()).await.unwrap();
                // Until the question has been read, closing would take the answer back.
                let _ = stream.read(&mut [0; 4096]).await;
                let _ = stream.read(&mut [0; 4096]).await;
            }
        });
        for expected in [Ok(()), Ok(()), Err(Trouble::Closed)] {
            let trace = Trace::default();
            let dialled = Control::dial(&[address], trace, &mut Rng::system()).await;
            let mut control = dialled.ok().unwrap();
            assert_eq!(control.info().await.map(drop), expected);
        }
    }

    #[test]
    fn a_made_up_address_belongs_to_nobody() {
        let address = made_up_address(&mut Rng::system());
        let first = u8::from_str_radix(&address[..2], 16).unwrap();
        assert_eq!((address.len(), first & 3), (17, 2));
    }
}
