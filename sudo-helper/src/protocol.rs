//! What travels over the helper's socket: one JSON value per line.

use serde::{Deserialize, Serialize};

use crate::request::Request;

/// Longer lines end the connection.
pub const MAX_LINE: u64 = 64 * 1024;

#[derive(Serialize, Deserialize, Debug, PartialEq)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum FromClient {
    /// `notiq-run`: ask for one command. Who asks is taken from the socket, never from here.
    Run {
        cwd: String,
        argv: Vec<String>,
        #[serde(default)]
        reason: String,
    },
    /// Notiq, through the bridge: tell me what is waiting.
    Watch,
    Approve {
        id: u64,
        signature: Vec<u8>,
    },
    Deny {
        id: u64,
    },
}

#[derive(Serialize, Deserialize, Debug, PartialEq)]
#[serde(tag = "event", rename_all = "snake_case")]
pub enum ToClient {
    /// Sent now and then to notice that the other end has left.
    Ping,
    /// To a watcher, first: how new this helper is ([`crate::BUILD`]).
    Version {
        build: u32,
    },
    /// To a watcher: everything waiting, sent whenever that changes.
    Waiting {
        requests: Vec<Request>,
    },
    /// To a watcher: what became of an answer.
    Answered {
        id: u64,
        refused: Option<String>,
    },
    /// To a requester.
    Approved,
    Out {
        data: Vec<u8>,
    },
    Err {
        data: Vec<u8>,
    },
    Exit {
        code: i32,
    },
    Refused {
        why: String,
    },
}
