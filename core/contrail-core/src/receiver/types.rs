//! What goes in and out of a [`Receiver`](super::Receiver).

use core::fmt;

use super::PlayerOrder;
use crate::{
    Millis,
    address::RelayAddress,
    api::{HttpRequest, IceServers},
    ids::DeviceId,
    message::{ApprovalMethod, DeviceKind, Status, Volume},
    pairing::TypedCode,
    relay::{Frame, SocketId, StopReason, Token},
};

/// Who may cast (section 8.4).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Approval {
    /// Anyone with the code, as a guest.
    Open,
    /// The receiver asks about each new sender.
    Onscreen,
    /// Paired senders only.
    Allowlist,
}

/// How `Onscreen` asks.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AskBy {
    /// With buttons once a key press or touch has reached the receiver, and with a
    /// number until then.
    Auto,
    /// Always with buttons.
    Screen,
    /// Always with a number.
    Number,
}

/// The rules of a receiver, as its owner set them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Policy {
    /// Who may cast.
    pub approval: Approval,
    /// Whether the code changes after each session and every hour.
    pub rotate_code: bool,
    /// Whether a sender that was let in is paired, when the answer does not say.
    pub remember: bool,
    /// How to ask.
    pub ask_by: AskBy,
}

impl Default for Policy {
    fn default() -> Self {
        Self {
            approval: Approval::Onscreen,
            rotate_code: true,
            remember: true,
            ask_by: AskBy::Auto,
        }
    }
}

/// How a receiver is set up.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Settings {
    /// Its relay, or nothing for a receiver on a closed network.
    pub relay: Option<RelayAddress>,
    /// Who may cast.
    pub policy: Policy,
    /// Whether there are typed codes at all.
    pub typed_codes: bool,
    /// Addresses where it takes direct connections, as `<address>:<port>`, to put in
    /// the link. A receiver without a relay needs at least one.
    pub addresses: Vec<String>,
    /// The most channels at once, 16 or more.
    pub max_channels: usize,
    /// The volume when it starts.
    pub volume: Volume,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            relay: None,
            policy: Policy::default(),
            typed_codes: true,
            addresses: Vec::new(),
            max_channels: 32,
            volume: Volume {
                level: 100,
                muted: false,
            },
        }
    }
}

/// What the engine wants from its caller.
#[derive(Debug)]
#[allow(clippy::large_enum_variant)]
pub enum ReceiverOutput {
    /// Open a WebSocket to the relay. Then call `opened` or `closed`.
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
    /// Close a socket. The engine wants to hear no more about it.
    Close {
        /// Which socket.
        socket: SocketId,
        /// The close code.
        code: u16,
    },
    /// Make an HTTP request. Then call `http_done`.
    Http(HttpRequest),
    /// Store these bytes in place of the last ones, before going on to the next
    /// output. They hold no secrets.
    Store(Vec<u8>),
    /// Tell the app.
    Event(ReceiverEvent),
}

/// What the app has to know.
#[derive(Clone, Debug, PartialEq, Eq)]
#[allow(clippy::large_enum_variant)]
pub enum ReceiverEvent {
    /// How the connection to the relay stands.
    Relay(RelayState),
    /// What to show to people who want to cast.
    Offer(Offer),
    /// Ask about this sender. It replaces an earlier prompt with the same `id`.
    Prompt(Prompt),
    /// A prompt was answered, ran out or is of no more use.
    PromptClosed {
        /// Which one.
        id: u64,
    },
    /// Tell the media player.
    Player(PlayerOrder),
    /// What the receiver is doing, as its senders see it. The poster is there too.
    Status(Status),
    /// The list of paired devices has changed.
    Devices,
    /// A token for the relay's HTTP API. It replaces the last one.
    Token(Token),
    /// The answer to `fetch_ice_servers`.
    IceServers(IceServers),
}

/// How the connection to the relay stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RelayState {
    /// There is no relay.
    None,
    /// Connecting for the first time.
    Connecting,
    /// Signed in.
    Online,
    /// Not signed in, and trying again.
    Offline,
    /// Another receiver uses the same identity.
    Replaced,
    /// The relay refuses this receiver. It is not tried again until it is set again.
    Refused(StopReason),
}

/// What to show to people who want to cast.
#[derive(Clone, PartialEq, Eq)]
pub struct Offer {
    /// The code to type. Nothing while there is none, or while it may not be used.
    pub code: Option<TypedCode>,
    /// Where to type it: an address for a browser, exactly as it has to be typed.
    pub site: Option<String>,
    /// What the QR code holds. Nothing when nobody could reach the receiver with it.
    pub url: Option<String>,
    /// What is wrong.
    pub problem: Option<OfferProblem>,
}

/// Prints no secrets.
impl fmt::Debug for Offer {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Offer({:?}, {:?})", self.code, self.problem)
    }
}

/// What is wrong with an offer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OfferProblem {
    /// The relay has not answered yet.
    Connecting,
    /// The relay cannot be reached. Only senders nearby can connect.
    Offline,
    /// There were too many wrong codes, so there is none for now.
    Locked,
}

/// A question about a new sender.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Prompt {
    /// Names the prompt in [`Receiver::answer`](super::Receiver::answer).
    pub id: u64,
    /// The sender.
    pub device: DeviceId,
    /// Its name, which it chose itself.
    pub name: String,
    /// What it is.
    pub kind: DeviceKind,
    /// How to ask.
    pub method: ApprovalMethod,
    /// The number to show, with [`ApprovalMethod::Number`].
    pub number: Option<String>,
    /// When the prompt runs out, on the engine's clock.
    pub expires_at: Millis,
    /// How many more senders wait.
    pub waiting: usize,
}

/// A device that may cast without asking.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PairedDevice {
    /// The device ID.
    pub id: DeviceId,
    /// Its name.
    pub name: String,
    /// What it is.
    pub kind: DeviceKind,
    /// Unix milliseconds.
    pub paired_at: u64,
    /// Unix milliseconds.
    pub last_seen_at: u64,
    /// Whether it has a channel now.
    pub connected: bool,
}
