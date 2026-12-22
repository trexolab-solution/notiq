//! What the root helper and Notiq share: a request for one root command, the bytes an approval signs, and the
//! helper's book of requests that are waiting. Nothing here runs anything or touches the system.
//!
//! The rule everything rests on: the helper checks a signature against the request **it** stored, never against one
//! that travelled back to it, so whatever sits between it and Notiq can't change what runs.

pub mod book;
pub mod daemon;
pub mod protocol;
pub mod request;

pub use book::{Book, Refused};
pub use request::{sign, verify, Request};
