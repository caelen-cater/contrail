//! The Contrail protocol for Swift and Kotlin.
//!
//! [`SenderLink`](sender::SenderLink) and [`Receiver`](receiver::Receiver) wrap the
//! engines of `contrail-core`, which open no sockets, read no clock and start no
//! threads. The app does that, because the platform's own HTTP client knows its
//! certificates, proxies and VPNs. `README.md` has a complete loop for each language.
//!
//! Numbers are signed, as both languages like them: 64 bits for times, sizes and the
//! numbers that name something, 32 bits for everything else. A number that is out of
//! range is taken as the nearest one that is not.

pub mod discovery;
mod engine;
pub mod error;
pub mod file;
pub mod message;
mod number;
pub mod pairing;
pub mod receiver;
pub mod sender;
pub mod wire;

uniffi::setup_scaffolding!("contrail");
