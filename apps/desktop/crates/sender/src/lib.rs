//! Sending to a Contrail display, without a window: finding it, being let in, and putting
//! a screen, a file or a link on it. [`Sender`] is one task that owns all of it.

mod awake;
pub mod capture;
pub mod failure;
pub mod kinds;
mod link;
pub mod media;
mod nearby;
mod network;
mod sender;
mod serve;
mod vault;
pub mod view;

pub use sender::{Ask, Options, Sender, Settings, web_address};

/// To be called once, before anything else.
pub fn prepare() -> anyhow::Result<()> {
    contrail_media::init()?;
    gstrsrtp::plugin_register_static()?;
    Ok(())
}
