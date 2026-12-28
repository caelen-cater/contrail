//! Runs an engine: one task that owns it, and one for each socket.

use std::{collections::HashMap, time::Duration};

use futures_util::{SinkExt, StreamExt};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite},
    sync::{mpsc, oneshot},
    time::{Instant, sleep_until, timeout},
};
use tokio_tungstenite::{
    WebSocketStream,
    tungstenite::{
        Error as WsError, Message,
        protocol::{CloseFrame, frame::coding::CloseCode},
    },
};

use super::Net;
use crate::{
    Millis,
    api::{HttpRequest, HttpResponse},
    ids::DeviceId,
    message::Body,
    pairing::Pairing,
    receiver::{Receiver, ReceiverEvent, ReceiverOutput},
    relay::{Frame, SocketId, close},
    sender::{SenderEvent, SenderLink, SenderOutput},
};

/// How many frames of one socket may wait to be written before it counts as stuck.
const WRITE_QUEUE: usize = 1024;
/// How many frames of all sockets may wait to be read by the engine.
const READ_QUEUE: usize = 256;
const WRITE_TIMEOUT: Duration = Duration::from_secs(20);
const CLOSE_TIMEOUT: Duration = Duration::from_secs(2);

/// What an engine wants, whichever engine it is.
pub(crate) enum Step<U> {
    Open { socket: SocketId, url: String },
    Send { socket: SocketId, frame: Frame },
    Close { socket: SocketId, code: u16 },
    Http(HttpRequest),
    Store(Vec<u8>),
    Tell(U),
}

/// What the two engines have in common.
pub(crate) trait Engine: Send + 'static {
    type Update: Send + 'static;
    fn opened(&mut self, now: Millis, socket: SocketId);
    fn frame(&mut self, now: Millis, socket: SocketId, frame: Frame);
    fn closed(&mut self, now: Millis, socket: SocketId, code: Option<u16>);
    fn http_done(&mut self, now: Millis, id: u64, response: Option<HttpResponse>);
    fn tick(&mut self, now: Millis);
    fn deadline(&self) -> Option<Millis>;
    fn step(&mut self) -> Option<Step<Self::Update>>;
    fn say_goodbye(&mut self, now: Millis);
}

/// What a sender's link has to say to the app.
#[derive(Clone, Debug, PartialEq, Eq)]
#[allow(clippy::large_enum_variant)]
pub enum SenderUpdate {
    /// Store this pairing. See [`SenderOutput::Save`].
    Save(Pairing),
    /// Delete the pairing with this receiver.
    Forget(DeviceId),
    /// Something happened.
    Event(SenderEvent),
}

macro_rules! forward {
    () => {
        fn opened(&mut self, now: Millis, socket: SocketId) {
            self.opened(now, socket);
        }
        fn frame(&mut self, now: Millis, socket: SocketId, frame: Frame) {
            self.frame(now, socket, frame);
        }
        fn closed(&mut self, now: Millis, socket: SocketId, code: Option<u16>) {
            self.closed(now, socket, code);
        }
        fn http_done(&mut self, now: Millis, id: u64, response: Option<HttpResponse>) {
            self.http_done(now, id, response);
        }
        fn tick(&mut self, now: Millis) {
            self.tick(now);
        }
        fn deadline(&self) -> Option<Millis> {
            self.deadline()
        }
    };
}

impl Engine for SenderLink {
    type Update = SenderUpdate;
    forward!();

    fn step(&mut self) -> Option<Step<SenderUpdate>> {
        Some(match self.poll()? {
            SenderOutput::Open { socket, url } => Step::Open { socket, url },
            SenderOutput::Send { socket, frame } => Step::Send { socket, frame },
            SenderOutput::Close { socket, code } => Step::Close { socket, code },
            SenderOutput::Http(request) => Step::Http(request),
            SenderOutput::Save(pairing) => Step::Tell(SenderUpdate::Save(pairing)),
            SenderOutput::Forget(receiver) => Step::Tell(SenderUpdate::Forget(receiver)),
            SenderOutput::Event(event) => Step::Tell(SenderUpdate::Event(event)),
        })
    }

    fn say_goodbye(&mut self, now: Millis) {
        self.close(now);
    }
}

impl Engine for Receiver {
    type Update = ReceiverEvent;
    forward!();

    fn step(&mut self) -> Option<Step<ReceiverEvent>> {
        Some(match self.poll()? {
            ReceiverOutput::Open { socket, url } => Step::Open { socket, url },
            ReceiverOutput::Send { socket, frame } => Step::Send { socket, frame },
            ReceiverOutput::Close { socket, code } => Step::Close { socket, code },
            ReceiverOutput::Http(request) => Step::Http(request),
            ReceiverOutput::Store(state) => Step::Store(state),
            ReceiverOutput::Event(event) => Step::Tell(event),
        })
    }

    fn say_goodbye(&mut self, now: Millis) {
        self.shut_down(now);
    }
}

pub(crate) type Call<E> = Box<dyn FnOnce(&mut E, Millis) + Send>;
/// Gives a socket that the caller has opened to the task, which has a name for it.
pub(crate) type Adopt<E> = Box<dyn FnOnce(&mut E, Millis) -> (SocketId, Start) + Send>;
pub(crate) type Start =
    Box<dyn FnOnce(SocketId, mpsc::Sender<Input>, mpsc::Receiver<Write>) + Send>;

pub(crate) enum Command<E> {
    Call(Call<E>),
    Adopt(Adopt<E>),
}

pub(crate) enum Input {
    Opened(SocketId),
    Frame(SocketId, Frame),
    Closed(SocketId, Option<u16>),
    Http(u64, Option<HttpResponse>),
}

pub(crate) enum Write {
    Frame(Frame),
    Close(u16),
}

/// Talks to a running engine. The engine says goodbye and stops when the last handle
/// is gone.
pub struct Handle<E> {
    pub(crate) commands: mpsc::UnboundedSender<Command<E>>,
}

/// Talks to a running [`SenderLink`].
pub type SenderHandle = Handle<SenderLink>;
/// Talks to a running [`Receiver`].
pub type ReceiverHandle = Handle<Receiver>;

impl<E> Clone for Handle<E> {
    fn clone(&self) -> Self {
        Self {
            commands: self.commands.clone(),
        }
    }
}

impl<E> Handle<E> {
    /// Calls the engine, with the time on its clock, and gives what it returned.
    /// `None` when the engine has stopped.
    pub async fn with<R: Send + 'static>(
        &self,
        call: impl FnOnce(&mut E, Millis) -> R + Send + 'static,
    ) -> Option<R> {
        let (send, receive) = oneshot::channel();
        let call = Box::new(move |engine: &mut E, now| {
            // Nobody may be waiting any more, and that is fine.
            let _ = send.send(call(engine, now));
        });
        self.commands.send(Command::Call(call)).ok()?;
        receive.await.ok()
    }
}

impl SenderHandle {
    /// Sends a request. The outcome comes as [`SenderEvent::Answer`] with this number.
    pub async fn send(&self, body: Body) -> Option<u64> {
        self.with(move |link, now| link.send(now, body)).await
    }
}

impl ReceiverHandle {
    /// Takes a direct connection: a WebSocket on `/v1/ws` that some HTTP server has
    /// already upgraded. For one that was accepted in another way, see
    /// [`serve_direct`](super::serve_direct).
    pub fn accept<S>(&self, socket: WebSocketStream<S>)
    where
        S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
    {
        let start: Start = Box::new(move |id, inputs, writes| {
            tokio::spawn(serve(id, socket, inputs, writes));
        });
        let adopt = Box::new(move |engine: &mut Receiver, now| (engine.accept_direct(now), start));
        // A receiver that has stopped drops the socket, which closes it.
        let _ = self.commands.send(Command::Adopt(adopt));
    }
}

impl Net {
    /// Runs a sender's link. `make` gets the time on the link's clock.
    pub fn run_sender(
        &self,
        make: impl FnOnce(Millis) -> SenderLink,
    ) -> (SenderHandle, mpsc::UnboundedReceiver<SenderUpdate>) {
        self.run(make, |_| {})
    }

    /// Runs a receiver. `store` is called with the bytes to keep, before anything that
    /// depends on them is sent, so it should not return before they are safe.
    pub fn run_receiver(
        &self,
        make: impl FnOnce(Millis) -> Receiver,
        store: impl FnMut(Vec<u8>) + Send + 'static,
    ) -> (ReceiverHandle, mpsc::UnboundedReceiver<ReceiverEvent>) {
        self.run(make, store)
    }

    pub(crate) fn run<E: Engine>(
        &self,
        make: impl FnOnce(Millis) -> E,
        store: impl FnMut(Vec<u8>) + Send + 'static,
    ) -> (Handle<E>, mpsc::UnboundedReceiver<E::Update>) {
        let clock = Clock(Instant::now());
        let (commands, command_queue) = mpsc::unbounded_channel();
        let (updates, update_queue) = mpsc::unbounded_channel();
        let (inputs, input_queue) = mpsc::channel(READ_QUEUE);
        let runner = Runner {
            net: self.clone(),
            engine: make(clock.now()),
            clock,
            store: Box::new(store),
            updates,
            inputs,
            sockets: HashMap::new(),
        };
        tokio::spawn(runner.run(command_queue, input_queue));
        (Handle { commands }, update_queue)
    }
}

#[derive(Clone, Copy)]
struct Clock(Instant);

impl Clock {
    fn now(self) -> Millis {
        self.0.elapsed().as_millis() as Millis
    }

    fn at(self, time: Millis) -> Instant {
        self.0 + Duration::from_millis(time)
    }
}

struct Runner<E: Engine> {
    net: Net,
    engine: E,
    clock: Clock,
    store: Box<dyn FnMut(Vec<u8>) + Send>,
    updates: mpsc::UnboundedSender<E::Update>,
    inputs: mpsc::Sender<Input>,
    sockets: HashMap<SocketId, mpsc::Sender<Write>>,
}

impl<E: Engine> Runner<E> {
    async fn run(
        mut self,
        mut commands: mpsc::UnboundedReceiver<Command<E>>,
        mut inputs: mpsc::Receiver<Input>,
    ) {
        loop {
            self.obey();
            let deadline = self.engine.deadline().map(|at| self.clock.at(at));
            let due = async {
                match deadline {
                    Some(at) => sleep_until(at).await,
                    None => std::future::pending().await,
                }
            };
            tokio::select! {
                command = commands.recv() => match command {
                    Some(command) => self.command(command),
                    None => break,
                },
                Some(input) = inputs.recv() => self.input(input),
                () = due => self.engine.tick(self.clock.now()),
            }
        }
        self.engine.say_goodbye(self.clock.now());
        self.obey();
    }

    fn command(&mut self, command: Command<E>) {
        let now = self.clock.now();
        match command {
            Command::Call(call) => call(&mut self.engine, now),
            Command::Adopt(adopt) => {
                let (socket, start) = adopt(&mut self.engine, now);
                let (writes, queue) = mpsc::channel(WRITE_QUEUE);
                self.sockets.insert(socket, writes);
                start(socket, self.inputs.clone(), queue);
            }
        }
    }

    fn input(&mut self, input: Input) {
        let now = self.clock.now();
        match input {
            // The engine may have closed the socket in the meantime.
            Input::Opened(socket) if self.sockets.contains_key(&socket) => {
                self.engine.opened(now, socket);
            }
            Input::Frame(socket, frame) if self.sockets.contains_key(&socket) => {
                self.engine.frame(now, socket, frame);
            }
            Input::Closed(socket, code) => {
                if self.sockets.remove(&socket).is_some() {
                    self.engine.closed(now, socket, code);
                }
            }
            Input::Http(id, response) => self.engine.http_done(now, id, response),
            Input::Opened(_) | Input::Frame(..) => {}
        }
    }

    /// Does everything the engine wants done.
    fn obey(&mut self) {
        while let Some(step) = self.engine.step() {
            match step {
                Step::Open { socket, url } => {
                    let (writes, queue) = mpsc::channel(WRITE_QUEUE);
                    self.sockets.insert(socket, writes);
                    tokio::spawn(open(
                        self.net.clone(),
                        url,
                        socket,
                        self.inputs.clone(),
                        queue,
                    ));
                }
                Step::Send { socket, frame } => {
                    let stuck = self
                        .sockets
                        .get(&socket)
                        .is_some_and(|writes| writes.try_send(Write::Frame(frame)).is_err());
                    if stuck {
                        self.sockets.remove(&socket);
                        self.engine.closed(self.clock.now(), socket, None);
                    }
                }
                Step::Close { socket, code } => {
                    if let Some(writes) = self.sockets.remove(&socket) {
                        // Without room for it, dropping the queue ends the socket too.
                        let _ = writes.try_send(Write::Close(code));
                    }
                }
                Step::Http(request) => {
                    let (net, inputs) = (self.net.clone(), self.inputs.clone());
                    tokio::spawn(async move {
                        let response = net.http(&request).await.ok();
                        let _ = inputs.send(Input::Http(request.id, response)).await;
                    });
                }
                Step::Store(state) => (self.store)(state),
                Step::Tell(update) => {
                    // The app may not care.
                    let _ = self.updates.send(update);
                }
            }
        }
    }
}

async fn open(
    net: Net,
    url: String,
    id: SocketId,
    inputs: mpsc::Sender<Input>,
    mut writes: mpsc::Receiver<Write>,
) {
    let socket = tokio::select! {
        socket = net.connect(&url) => socket,
        // The engine has changed its mind.
        _ = writes.recv() => return,
    };
    match socket {
        Ok(socket) => {
            if inputs.send(Input::Opened(id)).await.is_ok() {
                serve(id, socket, inputs, writes).await;
            }
        }
        Err(_) => {
            let _ = inputs.send(Input::Closed(id, None)).await;
        }
    }
}

/// Moves frames between a socket and the engine until one of them has had enough.
async fn serve<S>(
    id: SocketId,
    mut socket: WebSocketStream<S>,
    inputs: mpsc::Sender<Input>,
    mut writes: mpsc::Receiver<Write>,
) where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let code = loop {
        tokio::select! {
            write = writes.recv() => match write {
                Some(Write::Frame(frame)) => {
                    let message = match frame {
                        Frame::Text(text) => Message::Text(text.into()),
                        Frame::Binary(bytes) => Message::Binary(bytes.into()),
                    };
                    if !matches!(timeout(WRITE_TIMEOUT, socket.send(message)).await, Ok(Ok(()))) {
                        break None;
                    }
                }
                Some(Write::Close(code)) => return hang_up(socket, code).await,
                None => return,
            },
            message = socket.next() => {
                let frame = match message {
                    Some(Ok(Message::Text(text))) => Frame::Text(text.as_str().to_owned()),
                    Some(Ok(Message::Binary(bytes))) => Frame::Binary(bytes.to_vec()),
                    Some(Ok(Message::Close(frame))) => {
                        let code = frame.map(|frame| u16::from(frame.code));
                        // Reading on sends the answer to the close.
                        let _ = timeout(CLOSE_TIMEOUT, socket.next()).await;
                        break code;
                    }
                    Some(Ok(_)) => continue,
                    Some(Err(WsError::Capacity(_))) => {
                        hang_up(socket, close::TOO_LARGE).await;
                        break None;
                    }
                    Some(Err(_)) | None => break None,
                };
                if inputs.send(Input::Frame(id, frame)).await.is_err() {
                    return;
                }
            }
        }
    };
    let _ = inputs.send(Input::Closed(id, code)).await;
}

async fn hang_up<S>(mut socket: WebSocketStream<S>, code: u16)
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let frame = CloseFrame {
        code: CloseCode::from(code),
        reason: "".into(),
    };
    let say_and_listen = async {
        let _ = socket.close(Some(frame)).await;
        loop {
            match socket.next().await {
                Some(Ok(Message::Close(_))) => return,
                Some(Ok(_)) => {}
                // After an error there is nothing more from here, whatever still comes in.
                Some(Err(_)) | None => break,
            }
        }
        // The rest of a frame that was too large, for one. A system that finds unread data
        // in a socket when it is closed takes back what was sent last, Windows above all,
        // and that is the reason for closing it.
        let mut rest = [0; 4096];
        while matches!(socket.get_mut().read(&mut rest).await, Ok(1..)) {}
    };
    let _ = timeout(CLOSE_TIMEOUT, say_and_listen).await;
}
