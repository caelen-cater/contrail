//! Helpers for testing Contrail: a relay in memory, and a [`World`] in which a
//! receiver and its senders talk through it with a clock that the test turns.
//!
//! The program in this package is the driver of `spec/conformance/DRIVER.md`.
#![forbid(unsafe_code)]
#![warn(missing_docs)]

pub mod functions;
pub mod json;
mod relay;
mod world;

pub use relay::{MemoryRelay, RelayAction};
pub use world::{ReceiverNode, SenderNode, World, profile, settings};
