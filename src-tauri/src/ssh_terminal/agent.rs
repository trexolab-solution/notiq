//! The app's side of `notiq mcp`: which servers an AI agent may name, and running one command the person allowed.
//! Every command is asked about, unless the person ticked "run without asking" for that server (until the vault
//! locks or Notiq quits).

use std::time::Duration;

use russh::ChannelMsg;
use tauri::{AppHandle, Manager};

use super::mcp::{Answer, Op};
use super::{Kind, Settings, SshTerminalState};
use crate::vault::VaultState;

const MAX_COMMAND: usize = 4000;
const MAX_REASON: usize = 500;
/// Per stream; the rest is dropped and said to be.
const MAX_OUTPUT: usize = 100 * 1024;
const RUN_FOR: u64 = 120;
const RUN_AT_MOST: u64 = 600;
const OFF: &str = "AI agents are turned off in Notiq (Settings, terminal access).";

/// What the person reads must be what runs: nothing invisible, nothing that reorders the text.
fn check_command(command: &str) -> Result<(), String> {
    check_shown(command, "command", MAX_COMMAND)
}

fn check_shown(text: &str, what: &str, max: usize) -> Result<(), String> {
    if text.trim().is_empty() {
        return Err(format!("The {what} is empty."));
    }
    if text.chars().count() > max {
        return Err(format!("The {what} is longer than {max} characters."));
    }
    let hidden = |c: char| (c.is_control() && c != '\n' && c != '\t')
        || matches!(c, '\u{200B}'..='\u{200F}' | '\u{2028}'..='\u{202E}' | '\u{2060}'..='\u{2069}' | '\u{FEFF}');
    if text.chars().any(hidden) {
        return Err(format!("The {what} has invisible or control characters, so it can't be shown as it is."));
    }
    Ok(())
}

#[derive(Default)]
struct Captured {
    bytes: Vec<u8>,
    cut: bool,
}

impl Captured {
    fn push(&mut self, data: &[u8]) {
        let room = MAX_OUTPUT - self.bytes.len();
        self.cut |= data.len() > room;
        self.bytes.extend_from_slice(&data[..data.len().min(room)]);
    }

    fn section(&self, name: &str) -> String {
        if self.bytes.is_empty() { return String::new(); }
        let more = if self.cut { "\n[cut here: too long]" } else { "" };
        format!("\n--- {name} ---\n{}{more}", String::from_utf8_lossy(&self.bytes))
    }
}

fn open_settings(app: &AppHandle) -> Result<Settings, String> {
    // With the vault open this also lists the entries added since the last look; locked, what was saved answers.
    let listed = {
        let state = app.state::<SshTerminalState>();
        let _files = state.files();
        super::open_settings(app, &app.state::<VaultState>())
    };
    let settings = match listed {
        Ok((_, settings)) => settings,
        Err(_) => Settings::load(&super::data_dir(app)?),
    };
    if settings.enabled && settings.agents { Ok(settings) } else { Err(OFF.into()) }
}

/// The entry this name stands for, while agents may still ask about it.
fn entry(app: &AppHandle, server: &str) -> Option<String> {
    open_settings(app).ok()?.id_of(server).map(str::to_string)
}

pub(super) async fn serve(app: &AppHandle, op: Op, program: Option<super::who::Program>) -> Answer {
    let done = match op {
        Op::List => list(app),
        Op::Run { server, command, reason, timeout_seconds } => run(app, &server, &command, &reason, timeout_seconds, program).await,
    };
    match done {
        Ok(text) => Answer { ok: true, text },
        Err(text) => Answer { ok: false, text },
    }
}

fn list(app: &AppHandle) -> Result<String, String> {
    let settings = open_settings(app)?;
    let mut names: Vec<&str> = settings.entries.values().map(|i| i.alias.as_str()).collect();
    names.sort_unstable();
    Ok(if names.is_empty() { "No server has terminal access turned on. In Notiq, open the server's entry, Connection, \"Use from your own terminal\", and turn it on.".into() } else { names.join("\n") })
}

async fn run(app: &AppHandle, server: &str, command: &str, reason: &str, timeout: Option<u64>, program: Option<super::who::Program>) -> Result<String, String> {
    check_command(command)?;
    check_shown(reason, "reason", MAX_REASON)?;
    open_settings(app)?;
    let id = entry(app, server).ok_or_else(|| format!("No server called \"{server}\". Use a name from list_servers."))?;
    let on = || entry(app, server).as_deref() == Some(id.as_str());
    let mut ended = app.state::<SshTerminalState>().end.subscribe();
    let upstream = super::allow_and_sign_in(app, Kind::Run, server, &id, Some((command, reason)), program, &on).await?;

    let limit = Duration::from_secs(timeout.unwrap_or(RUN_FOR).clamp(1, RUN_AT_MOST));
    let (mut out, mut err, mut code) = (Captured::default(), Captured::default(), None);
    let ran = async {
        let mut channel = upstream.conn.channel_open_session().await.map_err(|e| format!("Couldn't open a session: {e}"))?;
        channel.exec(true, command).await.map_err(|e| format!("Couldn't start the command: {e}"))?;
        // No input will come.
        let _ = channel.eof().await;
        while let Some(msg) = channel.wait().await {
            match msg {
                ChannelMsg::Data { data } => out.push(&data),
                ChannelMsg::ExtendedData { data, .. } => err.push(&data),
                ChannelMsg::ExitStatus { exit_status } => code = Some(exit_status),
                ChannelMsg::Failure => return Err("The server refused to run the command.".to_string()),
                _ => {}
            }
        }
        Ok(())
    };
    let stopped = tokio::select! {
        r = tokio::time::timeout(limit, ran) => match r {
            Ok(done) => done.map(|()| None),
            Err(_) => Ok(Some(format!("Stopped waiting after {} seconds. The command may still be running on the server.", limit.as_secs()))),
        },
        _ = ended.changed() => Err(super::ENDED_BY_USER.to_string()),
    };
    super::relay::disconnect(&upstream).await;
    let note = stopped?.unwrap_or_else(|| match code {
        Some(c) => format!("exit code: {c}"),
        None => "The command ended without an exit code.".into(),
    });
    Ok(format!("{note}{}{}", out.section("stdout"), err.section("stderr")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_command_that_can_be_read_as_it_is_is_asked_about() {
        assert!(check_command("apt-get update &&\n\tapt-get -y upgrade").is_ok());
        for bad in ["", "  ", "ls\u{1b}[2K", "ls\r rm -rf /", "echo \u{202E}txt", "a\u{200B}b"] {
            assert!(check_command(bad).is_err(), "{bad:?}");
        }
        assert!(check_command(&"a".repeat(MAX_COMMAND + 1)).is_err());
    }

    #[test]
    fn long_output_is_cut_and_said_to_be() {
        let mut c = Captured::default();
        c.push(&vec![b'a'; MAX_OUTPUT - 1]);
        c.push(b"bcd");
        assert_eq!(c.bytes.len(), MAX_OUTPUT);
        assert!(c.section("stdout").ends_with("[cut here: too long]"));
    }
}
