//! Runs a [`Hub`], and the sockets of the Contrail devices in it.

use std::{
    collections::HashMap,
    ops::{Deref, DerefMut},
    sync::Arc,
};

use tokio::sync::mpsc;

use super::{
    Net,
    drive::{Command, Engine, Handle, Step},
};
use crate::{
    Millis,
    api::{HttpRequest, HttpResponse},
    backend::{BackendEvent, Connection, ContrailIo, Hub},
    ids::DeviceId,
    pairing::Pairing,
    relay::{Frame, SocketId},
    sender::SenderOutput,
};

/// What a hub has to say to the app.
#[derive(Clone, Debug, PartialEq, Eq)]
#[allow(clippy::large_enum_variant)]
pub enum HubUpdate {
    /// Store this pairing. See [`SenderOutput::Save`].
    Save(Pairing),
    /// Delete the pairing with this receiver.
    Forget(DeviceId),
    /// Something happened.
    Event(BackendEvent),
}

/// A hub that is running. It is used like the [`Hub`] in it.
pub struct RunningHub {
    hub: Hub,
    contrail: ContrailIo,
    /// Every link counts its own sockets, so here they have other numbers.
    sockets: Numbers<SocketId>,
    requests: Numbers<u64>,
    /// The connections that have been told of, to be closed at the end.
    open: Vec<Connection>,
}

/// Gives what each link has numbered a number that is good for all of them.
struct Numbers<T> {
    known: HashMap<u32, (u32, T)>,
    next: u32,
}

impl<T: Copy + PartialEq> Numbers<T> {
    fn new() -> Self {
        Self {
            known: HashMap::new(),
            next: 0,
        }
    }

    fn add(&mut self, link: u32, its: T) -> u32 {
        self.next += 1;
        self.known.insert(self.next, (link, its));
        self.next
    }

    fn of(&self, link: u32, its: T) -> Option<u32> {
        let mut known = self.known.iter();
        known
            .find(|(_, known)| **known == (link, its))
            .map(|(number, _)| *number)
    }
}

impl Deref for RunningHub {
    type Target = Hub;

    fn deref(&self) -> &Hub {
        &self.hub
    }
}

impl DerefMut for RunningHub {
    fn deref_mut(&mut self) -> &mut Hub {
        &mut self.hub
    }
}

impl Engine for RunningHub {
    type Update = HubUpdate;

    fn opened(&mut self, now: Millis, socket: SocketId) {
        if let Some((link, its)) = self.sockets.known.get(&socket.0) {
            self.contrail.opened(now, *link, *its);
        }
    }

    fn frame(&mut self, now: Millis, socket: SocketId, frame: Frame) {
        if let Some((link, its)) = self.sockets.known.get(&socket.0) {
            self.contrail.frame(now, *link, *its, frame);
        }
    }

    fn closed(&mut self, now: Millis, socket: SocketId, code: Option<u16>) {
        if let Some((link, its)) = self.sockets.known.remove(&socket.0) {
            self.contrail.closed(now, link, its, code);
        }
    }

    fn http_done(&mut self, now: Millis, id: u64, response: Option<HttpResponse>) {
        let request = u32::try_from(id).ok();
        if let Some((link, its)) = request.and_then(|id| self.requests.known.remove(&id)) {
            self.contrail.http_done(now, link, its, response);
        }
    }

    fn tick(&mut self, now: Millis) {
        self.hub.tick(now);
    }

    fn deadline(&self) -> Option<Millis> {
        self.hub.deadline()
    }

    fn step(&mut self) -> Option<Step<HubUpdate>> {
        while let Some((link, output)) = self.contrail.poll() {
            return Some(match output {
                SenderOutput::Open { socket, url } => Step::Open {
                    socket: SocketId(self.sockets.add(link, socket)),
                    url,
                },
                SenderOutput::Send { socket, frame } => match self.sockets.of(link, socket) {
                    Some(socket) => Step::Send {
                        socket: SocketId(socket),
                        frame,
                    },
                    None => continue,
                },
                SenderOutput::Close { socket, code } => match self.sockets.of(link, socket) {
                    Some(socket) => {
                        self.sockets.known.remove(&socket);
                        Step::Close {
                            socket: SocketId(socket),
                            code,
                        }
                    }
                    None => continue,
                },
                SenderOutput::Http(request) => Step::Http(HttpRequest {
                    id: self.requests.add(link, request.id).into(),
                    ..request
                }),
                SenderOutput::Save(pairing) => Step::Tell(HubUpdate::Save(pairing)),
                SenderOutput::Forget(receiver) => Step::Tell(HubUpdate::Forget(receiver)),
                // A `ContrailIo` gives those to the hub.
                SenderOutput::Event(_) => continue,
            });
        }
        let event = self.hub.poll()?;
        if let BackendEvent::Connection(connection, _) = &event
            && !self.open.contains(connection)
        {
            self.open.push(connection.clone());
        }
        Some(Step::Tell(HubUpdate::Event(event)))
    }

    fn say_goodbye(&mut self, now: Millis) {
        for connection in std::mem::take(&mut self.open) {
            self.hub.disconnect(now, &connection);
        }
    }
}

/// Talks to a running [`Hub`]. [`Handle::with`] gives the hub itself.
pub type HubHandle = Handle<RunningHub>;

impl Net {
    /// Runs a hub with the backend that [`contrail`](crate::backend::contrail) made and
    /// any others. When the last handle is gone, every connection is ended.
    pub fn run_hub(
        &self,
        hub: Hub,
        contrail: ContrailIo,
    ) -> (HubHandle, mpsc::UnboundedReceiver<HubUpdate>) {
        let make = move |_| RunningHub {
            hub,
            contrail,
            sockets: Numbers::new(),
            requests: Numbers::new(),
            open: Vec::new(),
        };
        let (handle, updates) = self.run(make, |_| {});
        // Weak, because the hub has it, and would otherwise keep itself alive.
        let commands = handle.commands.downgrade();
        let wake = Arc::new(move || {
            if let Some(commands) = commands.upgrade() {
                // After any call the runner asks the engine what it has to say.
                let _ = commands.send(Command::Call(Box::new(|_, _| {})));
            }
        });
        let start = Command::Call(Box::new(|hub: &mut RunningHub, _| hub.wake_with(wake)));
        let _ = handle.commands.send(start);
        (handle, updates)
    }
}
