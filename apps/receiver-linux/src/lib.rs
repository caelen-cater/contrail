//! The Contrail receiver for Linux and Windows.

pub mod cli;
pub mod stage;

pub use contrail_display::{
    airplay, app, config, director, engine, folders, media, nearby, serve, state, trust, view,
    weather, web, wire,
};
