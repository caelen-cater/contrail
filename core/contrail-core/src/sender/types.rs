//! What goes in and out of a [`SenderLink`](super::SenderLink).

use thiserror::Error;

use crate::{
    address::RelayAddress,
    api::{HttpRequest, IceServers},
    ids::{DeviceId, SessionId},
    message::{
        Body, ByeReason, Caps, CloseReason, DenyReason, Hello, PairState, Refusal, RtcIce, Status,
    },
    pairing::{Pairing, PairingLink, TypedCode},
    relay::{Frame, SocketId, Token},
};

/// Which receiver to talk to, and what this device knows about it.
#[derive(Clone, Debug)]
#[allow(clippy::large_enum_variant)]
pub enum Target {
    /// First contact with a scanned link.
    Link(PairingLink),
    /// First contact with a typed code, after the public half has been looked up.
    Code {
        /// The receiver that has the public half.
        receiver: DeviceId,
        /// What the person typed.
        code: TypedCode,
        /// The relay that was asked, or the one the receiver advertises.
        relay: Option<RelayAddress>,
        /// Direct addresses from discovery.
        direct: Vec<String>,
    },
    /// A receiver that this device is paired with, or a guest of.
    Paired {
        /// What was stored.
        pairing: Pairing,
        /// Direct addresses from discovery.
        direct: Vec<String>,
    },
}

/// What the link wants from its caller.
#[derive(Debug)]
#[allow(clippy::large_enum_variant)]
pub enum SenderOutput {
    /// Open a WebSocket. Then call `opened` or `closed`.
    Open {
        /// The name to call it by from now on.
        socket: SocketId,
        /// Where to.
        url: String,
    },
    /// Write a frame.
    Send {
        /// Which socket.
        socket: SocketId,
        /// What.
        frame: Frame,
    },
    /// Close a socket. The link wants to hear no more about it.
    Close {
        /// Which socket.
        socket: SocketId,
        /// The close code.
        code: u16,
    },
    /// Make an HTTP request. Then call `http_done`.
    Http(HttpRequest),
    /// Store this pairing, in place of an older one with the same receiver. When
    /// `guest` is set, keep it only for as long as the app or the tab lives.
    Save(Pairing),
    /// Delete the pairing with this receiver.
    Forget(DeviceId),
    /// Tell the app.
    Event(SenderEvent),
}

/// What the app may want to know.
#[derive(Clone, Debug, PartialEq, Eq)]
#[allow(clippy::large_enum_variant)]
pub enum SenderEvent {
    /// What the link is doing now.
    Phase(Phase),
    /// Whether the receiver is there, as far as its relay knows.
    Presence {
        /// Whether it is.
        online: bool,
    },
    /// How messages travel now.
    Path(Path),
    /// Who the receiver is.
    Hello(Hello),
    /// How approval stands. The latest one counts.
    Approval(PairState),
    /// What the receiver can do.
    Caps(Caps),
    /// What the receiver is doing.
    Status(Status),
    /// The receiver ended a session of this device.
    SessionClosed {
        /// Which one.
        sid: SessionId,
        /// Why.
        reason: CloseReason,
    },
    /// The outcome of a request made with `send`.
    Answer {
        /// What `send` gave.
        id: u64,
        /// The message that came back, such as `Ok` or `RtcAnswer`.
        result: Result<Body, CommandError>,
    },
    /// A candidate for the current `rtc.offer`. It never comes before the answer.
    RtcIce(RtcIce),
    /// The receiver has said that it is being switched off. It may only be restarting, so
    /// the link goes on looking for it, and the phase is [`Phase::Reconnecting`]. Only once
    /// this device has been let in: before that the link ends.
    SwitchedOff,
    /// A token for the relay's HTTP API. It replaces the last one.
    Token(Token),
    /// The answer to `fetch_ice_servers`.
    IceServers(IceServers),
    /// The link is finished and does nothing more.
    Ended(Failure),
}

/// The stages of a link.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Phase {
    /// Looking for the receiver, or shaking hands.
    Connecting,
    /// The receiver is there and has proved who it is. Nobody is asked anything until
    /// [`proceed`](super::SenderLink::proceed). Only after
    /// [`hold`](super::SenderLink::hold).
    Reached,
    /// The receiver has to accept this device first.
    WaitingForApproval,
    /// Ready for commands.
    Ready,
    /// The connection was lost and is being made again. Commands wait.
    Reconnecting,
    /// Finished.
    Ended,
}

/// How messages travel.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Path {
    /// Straight to the receiver, on the local network.
    Direct,
    /// Through the relay.
    Relay,
}

/// Why a request failed.
#[derive(Clone, Debug, PartialEq, Eq, Error)]
pub enum CommandError {
    /// The receiver said no.
    #[error("the receiver refused: {}", .0.message)]
    Refused(Refusal),
    /// No answer came in 10 seconds. It may still have worked, and `status` tells.
    #[error("the receiver did not answer")]
    NoAnswer,
    /// The message does not fit in an envelope.
    #[error("the message is too long")]
    TooLong,
    /// The link has ended.
    #[error("the connection has ended")]
    Ended,
}

/// Why a link ended.
#[derive(Clone, Debug, PartialEq, Eq, Error)]
pub enum Failure {
    /// The code or link was wrong or has changed.
    #[error("the code is wrong or has changed")]
    BadCode,
    /// Too many wrong codes, from anyone.
    #[error("too many wrong codes")]
    RateLimited {
        /// How long to wait, in seconds.
        retry_after: Option<u64>,
    },
    /// The receiver does not know this device any more. Pair again. The stored
    /// pairing is for the person to delete, not the app: this message is not proven.
    #[error("the receiver does not know this device")]
    Unpaired,
    /// The receiver turned this device down.
    #[error("the receiver said no")]
    Denied(DenyReason),
    /// The receiver is not there.
    #[error("the receiver is not reachable")]
    Offline,
    /// The relay cannot be reached, or refuses this device.
    #[error("the relay is not reachable")]
    Relay,
    /// The receiver stopped answering. A typed code has to be typed again.
    #[error("the receiver did not answer in time")]
    Timeout,
    /// The receiver has too many channels.
    #[error("the receiver is busy")]
    Busy,
    /// The two devices have no version in common.
    #[error("the receiver speaks another version of the protocol")]
    Unsupported,
    /// Someone else answered in the receiver's place, or its keys have changed.
    #[error("the receiver could not prove who it is")]
    Identity,
    /// The receiver closed the channel.
    #[error("the receiver closed the connection")]
    Closed(ByeReason),
}
