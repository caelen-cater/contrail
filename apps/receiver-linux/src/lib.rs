//! The Contrail receiver for Linux.

pub mod cli;
pub mod stage;

pub use contrail_display::{
    app, config, director, engine, media, nearby, serve, state, trust, view, weather, web, wire,
};
