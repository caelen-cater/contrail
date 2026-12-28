//! A pretend relay: it lets everybody in without looking at who they are, and passes on
//! what they send to each other. Typed codes, tokens and TURN are not in it.

use std::{
    net::Ipv4Addr,
    sync::{Arc, Mutex},
};

use contrail_core::{
    cbor::{Map, Value},
    envelope::{Envelope, RELAY, VERSION},
};
use futures_util::{SinkExt, StreamExt};
use tokio::{
    net::{TcpListener, TcpStream},
    sync::mpsc,
};
use tokio_tungstenite::{
    accept_hdr_async,
    tungstenite::{Message, handshake::server},
};

struct Guest {
    id: String,
    room: String,
    out: mpsc::UnboundedSender<Message>,
}

type Guests = Arc<Mutex<Vec<Guest>>>;

/// Starts it, for as long as the test runs, and gives its address.
pub async fn start() -> String {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let address = listener.local_addr().unwrap().to_string();
    let host = address.clone();
    tokio::spawn(async move {
        let guests = Guests::default();
        while let Ok((stream, _)) = listener.accept().await {
            tokio::spawn(welcome(stream, host.clone(), guests.clone()));
        }
    });
    address
}

fn say(to: &str, kind: &str, body: &Map) -> Message {
    let envelope = Envelope {
        v: VERSION,
        from: RELAY.into(),
        to: to.into(),
        kind: kind.into(),
        seq: 0,
        ch: None,
        body: body.encode(),
    };
    Message::binary(envelope.encode().unwrap())
}

async fn welcome(stream: TcpStream, host: String, guests: Guests) {
    let mut room = String::new();
    #[allow(clippy::result_large_err, clippy::unnecessary_wraps)]
    let read_room = |request: &server::Request, response: server::Response| {
        let query = request.uri().query().unwrap_or_default();
        room = query.trim_start_matches("room=").to_owned();
        Ok(response)
    };
    // It says no to everything that is not a socket by hanging up.
    let Ok(socket) = accept_hdr_async(stream, read_room).await else {
        return;
    };
    let (mut write, mut read) = socket.split();
    let (out, mut outbox) = mpsc::unbounded_channel();
    tokio::spawn(async move {
        while let Some(message) = outbox.recv().await {
            if write.send(message).await.is_err() {
                return;
            }
        }
    });
    let challenge = Map::new()
        .with("nonce", &[7; 32])
        .with("host", &host)
        .with("time", 0)
        .with("proto", vec![Value::from(VERSION)]);
    out.send(say(&room, "relay.challenge", &challenge)).unwrap();

    let mut id = String::new();
    while let Some(Ok(message)) = read.next().await {
        let bytes = match message {
            Message::Text(_) => {
                let _ = out.send(Message::text("pong"));
                continue;
            }
            Message::Binary(bytes) => bytes,
            _ => continue,
        };
        let envelope = Envelope::decode(&bytes).unwrap();
        let mut guests = guests.lock().unwrap();
        if envelope.kind == "relay.auth" {
            id = envelope.from;
            let is_online = id == room || is_there(&guests, &room);
            let ready = Map::new()
                .with("id", &id)
                .with("online", is_online)
                .with("peers", Vec::<Value>::new())
                .with("token", "token")
                .with("expires", 3_600_000)
                .with("ping", 30);
            out.send(say(&id, "relay.ready", &ready)).unwrap();
            guests.push(Guest {
                id: id.clone(),
                room: room.clone(),
                out: out.clone(),
            });
            tell(&guests, &room, &id, true);
        } else if envelope.to != RELAY {
            for guest in guests.iter().filter(|guest| guest.id == envelope.to) {
                let _ = guest.out.send(Message::Binary(bytes.clone()));
            }
            if !is_there(&guests, &envelope.to) {
                let about = Map::new()
                    .with("to", &envelope.to)
                    .with("seq", envelope.seq)
                    .with_some("ch", envelope.ch.as_ref().map(|ch| &ch.0));
                let error = Map::new()
                    .with("code", "peer_offline")
                    .with("message", "nobody is there")
                    .with("re", about);
                let _ = out.send(say(&id, "relay.error", &error));
            }
        }
    }
    let mut guests = guests.lock().unwrap();
    guests.retain(|guest| !guest.out.same_channel(&out));
    tell(&guests, &room, &id, false);
}

fn is_there(guests: &[Guest], id: &str) -> bool {
    guests.iter().any(|guest| guest.id == id)
}

/// Tells the display about its senders, and the senders about their display.
fn tell(guests: &[Guest], room: &str, id: &str, is_online: bool) {
    let news = Map::new().with("id", id).with("online", is_online);
    let others = guests.iter().filter(|guest| guest.room == room);
    for guest in others.filter(|guest| (guest.id == room) != (id == room)) {
        let _ = guest.out.send(say(&guest.id, "relay.peer", &news));
    }
}
