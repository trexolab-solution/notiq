//! What the root helper and Notiq share: a request for one root command, the bytes an approval signs, and the
//! helper's book of requests that are waiting. Nothing here runs anything or touches the system.
//!
//! The rule everything rests on: the helper checks a signature against the request **it** stored, never against one
//! that travelled back to it, so whatever sits between it and Notiq can't change what runs.

pub mod book;
pub mod checks;
pub mod daemon;
#[cfg(target_os = "linux")]
pub mod linux;
pub mod protocol;
pub mod request;

/// Goes up with every change to the helper that a server should get. Notiq offers an update to an older one.
pub const BUILD: u32 = 2;

pub use book::{Book, Refused};
pub use request::{sign, verify, Request};
