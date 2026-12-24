//! The Contrail casting protocol: identity, encryption, pairing, the relay client,
//! channels and sessions.
//!
//! The two engines, [`SenderLink`](sender::SenderLink) and
//! [`Receiver`](receiver::Receiver), have no I/O, clock or threads of their own. The
//! caller tells them what happened and what time it is, drains `poll()` after every
//! call, and calls `tick()` when `deadline()` has come. See `core/README.md`.
#![forbid(unsafe_code)]
#![warn(missing_docs)]

pub mod address;
pub mod api;
pub mod backend;
pub mod cbor;
mod channel;
pub mod cpace;
pub mod discovery;
pub mod envelope;
pub mod identity;
pub mod ids;
#[cfg(feature = "mdns")]
pub mod mdns;
pub mod message;
#[cfg(feature = "net")]
pub mod net;
pub mod noise;
pub mod pairing;
pub mod receiver;
pub mod relay;
pub mod rng;
pub mod sender;
pub mod text;

/// A time or a length of time, in milliseconds. As a time, it is from any clock that
/// does not go backwards.
pub type Millis = u64;
