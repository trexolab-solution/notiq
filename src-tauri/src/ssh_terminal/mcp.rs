//! `notiq mcp`: the MCP server an AI agent starts (stdio). No window, no vault, no secrets: each tool call is one
//! request to the running Notiq app, which asks the person before anything runs.
//!
//!  agent ⇄ JSON-RPC lines ⇄ `notiq mcp` ⇄ 127.0.0.1 + token ⇄ this app ⇄ the server

use std::io::{BufRead, BufReader, Write};
use std::net::TcpStream;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub const MCP_ARG: &str = "mcp";
const NOT_RUNNING: &str = "Notiq isn't running, or terminal access is off. Open Notiq and turn both switches on under Settings, Vault, Your own terminal.";

/// What the app is asked to do.
#[derive(Serialize, Deserialize, Debug, PartialEq)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Op {
    List,
    Run { server: String, command: String, reason: String, timeout_seconds: Option<u64> },
    RunAsRoot { server: String, argv: Vec<String>, reason: String, timeout_seconds: Option<u64> },
}

/// The app's one-line answer.
#[derive(Serialize, Deserialize)]
pub struct Answer {
    pub ok: bool,
    pub text: String,
}

/// `<exe> mcp`
pub fn wanted(args: &[String]) -> bool {
    matches!(args, [_, mode] if mode == MCP_ARG)
}

fn tools() -> Value {
    json!([
        {
            "name": "list_servers",
            "description": "Names of the servers the user lets AI agents ask to run commands on, through Notiq.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
        },
        {
            "name": "run_command",
            "description": "Run one shell command on a server over SSH. The user sees the exact command and your reason in Notiq and allows or denies it; wait for that. No terminal and no input are given, so use non-interactive flags. There is no sudo password. For a command that needs root use run_as_root.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "server": { "type": "string", "description": "A name from list_servers." },
                    "command": { "type": "string", "description": "The command, at most 4000 characters." },
                    "reason": { "type": "string", "description": "Shown to the user before they allow it, in at most 500 characters, as four lines starting with exactly \"What:\", \"Why:\", \"Changes:\" and \"Undo:\" (the rest in the user's language), one plain sentence each: what you are doing, the problem it solves, the files, services or users it touches, and how to revert it (or that nothing changes). Don't repeat the command." },
                    "timeout_seconds": { "type": "integer", "minimum": 1, "maximum": 600, "description": "Default 120." }
                },
                "required": ["server", "command", "reason"],
                "additionalProperties": false
            }
        },
        {
            "name": "run_as_root",
            "description": "Run one program as root on a server that has the Notiq helper. The user sees the exact program, arguments and your reason in Notiq and approves or denies it; wait for that. It runs in / with no input, so use non-interactive flags and full paths; files you name must be ones only root can change. For pipes or several commands give [\"/bin/sh\", \"-c\", \"...\"].",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "server": { "type": "string", "description": "A name from list_servers." },
                    "argv": { "type": "array", "items": { "type": "string" }, "minItems": 1, "description": "The program and its arguments, one per item, e.g. [\"/usr/bin/apt-get\", \"update\"]." },
                    "reason": { "type": "string", "description": "Shown to the user before they approve, in at most 500 characters, as four lines starting with exactly \"What:\", \"Why:\", \"Changes:\" and \"Undo:\" (the rest in the user's language), one plain sentence each: what you are doing, the problem it solves, the files, services or users it touches, and how to revert it (or that nothing changes). Don't repeat the command." },
                    "timeout_seconds": { "type": "integer", "minimum": 1, "maximum": 600, "description": "Includes the wait for the user. Default 300." }
                },
                "required": ["server", "argv", "reason"],
                "additionalProperties": false
            }
        }
    ])
}

fn op_of(params: &Value) -> Result<Op, String> {
    let args = &params["arguments"];
    let text = |key: &str| args[key].as_str().map(str::to_string).ok_or(format!("\"{key}\" is missing."));
    match params["name"].as_str() {
        Some("list_servers") => Ok(Op::List),
        Some("run_command") => Ok(Op::Run { server: text("server")?, command: text("command")?, reason: text("reason")?, timeout_seconds: args["timeout_seconds"].as_u64() }),
        Some("run_as_root") => {
            let argv = args["argv"].as_array().and_then(|a| a.iter().map(|v| v.as_str().map(str::to_string)).collect::<Option<Vec<_>>>())
                .ok_or("\"argv\" must be a list of strings.")?;
            Ok(Op::RunAsRoot { server: text("server")?, argv, reason: text("reason")?, timeout_seconds: args["timeout_seconds"].as_u64() })
        }
        _ => Err("There is no such tool.".into()),
    }
}

/// The response to one message, or none when it needs no answer (a notification).
pub fn reply(message: &Value, call: impl FnOnce(Op) -> Result<String, String>) -> Option<Value> {
    let id = message.get("id")?.clone();
    let result = match message["method"].as_str()? {
        "initialize" => json!({
            "protocolVersion": message["params"]["protocolVersion"].as_str().unwrap_or("2024-11-05"),
            "capabilities": { "tools": {} },
            "serverInfo": { "name": "notiq", "version": env!("CARGO_PKG_VERSION") }
        }),
        "ping" => json!({}),
        "tools/list" => json!({ "tools": tools() }),
        "tools/call" => {
            let (text, failed) = match op_of(&message["params"]).and_then(call) {
                Ok(text) => (text, false),
                Err(why) => (why, true),
            };
            json!({ "content": [{ "type": "text", "text": text }], "isError": failed })
        }
        _ => return Some(json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": "Method not found" } })),
    };
    Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }))
}

/// One request to the app. It stays open while the person decides and the command runs.
fn ask_app(op: Op) -> Result<String, String> {
    // What exactly failed goes along: an agent's environment differs from a terminal's.
    let gone = |what: String| format!("{NOT_RUNNING} ({what})");
    let path = crate::autofill::data_dir_plain().ok_or_else(|| gone("no app data folder".into()))?.join(super::IPC_FILE);
    let doc = std::fs::read_to_string(&path).map_err(|e| gone(format!("can't read {}: {e}", path.display())))?;
    let ipc: super::Ipc = serde_json::from_str(&doc).map_err(|e| gone(format!("bad {}: {e}", path.display())))?;
    let mut stream = TcpStream::connect(("127.0.0.1", ipc.port)).map_err(|e| gone(format!("port {}: {e}", ipc.port)))?;
    writeln!(stream, "{}", json!({ "token": ipc.token, "agent": op })).map_err(|e| gone(format!("send: {e}")))?;
    let mut line = String::new();
    BufReader::new(stream).read_line(&mut line).map_err(|e| gone(format!("reply: {e}")))?;
    let answer: Answer = serde_json::from_str(&line).map_err(|_| gone("Notiq closed the connection without answering".into()))?;
    if answer.ok { Ok(answer.text) } else { Err(answer.text) }
}

/// Serves until the agent closes stdin. Returns the process exit code.
pub fn run() -> i32 {
    let out = Arc::new(Mutex::new(std::io::stdout()));
    let mut waiting: Vec<std::thread::JoinHandle<()>> = Vec::new();
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        let Ok(message) = serde_json::from_str::<Value>(&line) else { continue };
        let out = out.clone();
        // On its own thread: a command waiting for the person must not hold up a ping.
        waiting.retain(|t| !t.is_finished());
        waiting.push(std::thread::spawn(move || {
            if let Some(response) = reply(&message, ask_app) {
                let mut out = out.lock().unwrap_or_else(|e| e.into_inner());
                let _ = writeln!(out, "{response}").and_then(|()| out.flush());
            }
        }));
    }
    // What was asked is still answered, not cut off half way.
    for thread in waiting {
        let _ = thread.join();
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn call(name: &str, arguments: Value) -> Value {
        json!({ "jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": { "name": name, "arguments": arguments } })
    }

    #[test]
    fn only_the_exact_form_is_the_server() {
        let args = |a: &[&str]| a.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert!(wanted(&args(&["notiq", "mcp"])));
        assert!(!wanted(&args(&["notiq", "mcp", "x"])) && !wanted(&args(&["notiq"])));
    }

    #[test]
    fn a_tool_call_becomes_one_request_and_a_notification_gets_no_answer() {
        let mut seen = None;
        let response = reply(&call("run_command", json!({ "server": "web", "command": "uptime", "reason": "load check" })), |op| { seen = Some(op); Ok("up".into()) }).unwrap();
        assert_eq!(seen, Some(Op::Run { server: "web".into(), command: "uptime".into(), reason: "load check".into(), timeout_seconds: None }));
        assert_eq!(response["result"]["content"][0]["text"], "up");
        assert_eq!(response["result"]["isError"], false);
        assert!(reply(&json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }), |_| panic!("called")).is_none());
    }

    #[test]
    fn refusals_and_bad_calls_are_tool_errors() {
        let denied = reply(&call("run_command", json!({ "server": "web", "command": "id", "reason": "who am I" })), |_| Err("Not allowed in Notiq.".into())).unwrap();
        assert_eq!(denied["result"]["isError"], true);
        let missing = reply(&call("run_command", json!({ "server": "web" })), |_| panic!("called")).unwrap();
        assert_eq!(missing["result"]["isError"], true);
        let unknown = reply(&call("read_password", json!({})), |_| panic!("called")).unwrap();
        assert_eq!(unknown["result"]["isError"], true);
    }
}
