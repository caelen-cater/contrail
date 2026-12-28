//! Being a Contrail display: the engine, the player, the pages and the local API, for
//! any system. What puts the picture on a real display is the app's, see [`stage`].

pub mod airplay;
pub mod app;
pub mod config;
pub mod director;
pub mod engine;
pub mod folders;
pub mod nearby;
mod owner;
pub mod serve;
pub mod stage;
pub mod state;
pub mod trust;
pub mod view;
pub mod weather;
pub mod web;
pub mod wire;

pub use contrail_media as media;
