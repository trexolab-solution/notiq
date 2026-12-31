//! One user-approved edit on the existing, host-verified SSH connection.
use super::{Connect, Sftp, CHANGED};
use crate::ssh_terminal::sudo::unseen;
use russh::ChannelMsg;
use sha2::{Digest, Sha256};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use zeroize::Zeroizing;

const LIMIT: usize = 2 * 1024 * 1024;
const EXPIRED: &str = "Save request expired or changed. Save again to review it.";
const CLOSED: &str = "The vault or file session closed. Check the server before retrying.";
const FAILED: &str = "The server could not confirm the save. Check the file before retrying.";
const PROMPT: &str = "NOTIQ_SUDO_PASSWORD:";
const READY: &[u8] = b"NOTIQ_READY\n";
const X86: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/file-save/x86_64-unknown-linux-musl/release/notiq-file-save"));
const ARM: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/file-save/aarch64-unknown-linux-musl/release/notiq-file-save"));

fn bootstrap(flags: &str) -> String {
    let script = include_str!("../sftp-save/bootstrap.sh").replace("\r\n", "\n");
    format!("/usr/bin/sudo -k {flags} -- /bin/sh -c {} notiq-save {} {:x} {} {:x}",
            crate::remote_archive::quote(&script), X86.len(), Sha256::digest(X86), ARM.len(), Sha256::digest(ARM))
}

pub(super) struct Session {
    pub(super) window: String,
    pub(super) server: String,
    pending: Mutex<Option<Permit>>,
}

pub(super) struct Permit {
    ticket: String,
    path: String,
    expected: String,
    opened: Option<[u8; 32]>,
    draft: [u8; 32],
    created: Instant,
}

impl Permit {
    // SFTP timestamps have one-second resolution. Also compare exactly what the editor decoded.
    pub(super) fn check_original(&self, original: &str) -> Result<(), String> {
        if self.opened.is_some_and(|hash| hash != <[u8; 32]>::from(Sha256::digest(original.as_bytes()))) {
            return Err(CHANGED.into());
        }
        Ok(())
    }
}

impl Session {
    pub(super) fn new(c: &Connect) -> Self {
        Self {
            window: String::new(),
            server: format!("{}@{}:{}", c.user, c.host, c.port),
            pending: Mutex::default(),
        }
    }

    pub(super) fn allowed(&self, window: &str) -> bool {
        window == self.window && (window == "main" || window.starts_with("remote-files-"))
    }

    pub(super) fn take(&self, window: &str, ticket: &str, path: &str, text: &str) -> Result<Permit, String> {
        if !self.allowed(window) { return Err(EXPIRED.into()); }
        let permit = self.pending.lock().map_err(|_| EXPIRED)?.take().ok_or(EXPIRED)?;
        if permit.ticket != ticket || permit.path != path || permit.created.elapsed() > Duration::from_secs(120)
            || permit.draft != <[u8; 32]>::from(Sha256::digest(text.as_bytes())) {
            return Err(EXPIRED.into());
        }
        Ok(permit)
    }
}

fn safe_path(path: &str) -> bool {
    path.starts_with('/') && path.len() <= 4096 && !path.chars().any(unseen)
        && path[1..].split('/').all(|p| !matches!(p, "" | "." | "..") && p.trim() == p)
}

fn result(output: &[u8]) -> Result<u32, String> {
    let reply = std::str::from_utf8(output).map_err(|_| FAILED)?.trim_end();
    match reply {
        "ERR changed" => Err(CHANGED.into()),
        "ERR validation" => Err("SSH configuration validation failed or sshd was unavailable. The original file was kept.".into()),
        "ERR unsafe" => Err("This file cannot be safely replaced. Check ownership, permissions and links.".into()),
        "ERR failed" | "ERR incomplete" => Err("Could not stage and verify the file. The original file was kept.".into()),
        _ => reply.strip_prefix("OK ").and_then(|n| n.parse().ok()).ok_or_else(|| FAILED.into()),
    }
}

impl Sftp {
    pub(super) async fn offer_sudo(&self, window: &str, path: &str, text: &str, expect: Option<u32>, force: bool)
        -> Result<serde_json::Value, String> {
        if !self.protected.allowed(window) || !safe_path(path) || self.protected.server.chars().any(unseen)
            || text.len() > LIMIT || text.contains('\0') {
            return Err("Permission denied. This file is not eligible for Save with sudo.".into());
        }
        let file = self.read_file(path, LIMIT as u64).await?;
        if !force && expect.is_some() && expect != file.mtime { return Err(CHANGED.into()); }
        let ticket = format!("{:032x}", rand::random::<u128>());
        let permit = Permit {
            ticket: ticket.clone(), path: path.to_owned(), expected: format!("{:x}", Sha256::digest(&file.data)),
            opened: (!force).then(|| Sha256::digest(file.data.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&file.data)).into()),
            draft: Sha256::digest(text.as_bytes()).into(), created: Instant::now(),
        };
        *self.protected.pending.lock().map_err(|_| EXPIRED)? = Some(permit);
        Ok(serde_json::json!({"kind":"sudo-required", "ticket":ticket, "server": self.protected.server}))
    }

    pub(super) async fn save_protected(&self, permit: Permit, data: &[u8], password: &str, current: impl Fn() -> bool)
        -> Result<u32, String> {
        if password.contains(['\n', '\r', '\0']) || password.len() > 1024 { return Err("Invalid sudo password format.".into()); }
        // Neither credentials nor file names/content are interpolated into shell arguments.
        let flags = if password.is_empty() { "-n".to_string() } else { format!("-S -p {PROMPT}") };
        let command = bootstrap(&flags);
        let header = format!("{}\n", serde_json::json!({"path":permit.path, "expected":permit.expected, "size":data.len()}));
        let run = async {
            let mut ch = self._conn.channel_open_session().await.map_err(|_| CLOSED)?;
            ch.exec(true, command).await.map_err(|_| "SSH commands are unavailable for this account.")?;
            let (mut stdout, mut stderr) = (Vec::new(), Vec::new());
            let (mut sent, mut answered, mut code) = (false, false, None);
            let mut transferred = false;
            while let Some(msg) = ch.wait().await {
                match msg {
                    ChannelMsg::ExtendedData { data: chunk, .. } => {
                        if stderr.len() + chunk.len() > 8192 { return Err(FAILED.into()); }
                        stderr.extend_from_slice(&chunk);
                        if !transferred && stderr.ends_with(PROMPT.as_bytes()) {
                            if answered || password.is_empty() {
                                let _ = ch.eof().await;
                                return Err("Sudo authentication failed.".into());
                            }
                            if !current() { return Err(CLOSED.into()); }
                            answered = true;
                            stderr.clear();
                            let line = Zeroizing::new(format!("{password}\n"));
                            ch.data(line.as_bytes()).await.map_err(|_| CLOSED)?;
                        }
                    }
                    ChannelMsg::Data { data: chunk } => {
                        if stdout.len() + chunk.len() > 256 { return Err(FAILED.into()); }
                        stdout.extend_from_slice(&chunk);
                        // Even with passwordless sudo, the file never becomes password input or vice versa.
                        if !transferred && stdout.ends_with(b"\n") {
                            let helper = match stdout.as_slice() {
                                b"NOTIQ_HELPER x86_64\n" => X86,
                                b"NOTIQ_HELPER aarch64\n" => ARM,
                                b"ERR arch\n" => return Err("Save with sudo supports x86-64 and ARM64 Linux servers.".into()),
                                _ => return Err(FAILED.into()),
                            };
                            if !current() { return Err(CLOSED.into()); }
                            transferred = true;
                            stdout.clear();
                            ch.data(helper).await.map_err(|_| CLOSED)?;
                        } else if transferred && !sent && stdout == READY {
                            if !current() { return Err(CLOSED.into()); }
                            sent = true;
                            stdout.clear();
                            ch.data(header.as_bytes()).await.map_err(|_| FAILED)?;
                            ch.data(data).await.map_err(|_| FAILED)?;
                            if !current() { return Err(CLOSED.into()); }
                            ch.eof().await.map_err(|_| FAILED)?;
                        }
                    }
                    ChannelMsg::ExitStatus { exit_status } => code = Some(exit_status),
                    ChannelMsg::Failure => return Err("The server refused this SSH command.".into()),
                    _ => {}
                }
            }
            if !sent {
                return Err("Could not start the protected save. Check sudo access and whether the server allows temporary executables.".into());
            }
            if code != Some(0) { return Err(FAILED.into()); }
            result(&stdout)
        };
        tokio::time::timeout(Duration::from_secs(45), run).await.map_err(|_| FAILED.to_string())?
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_are_unambiguous_and_replies_never_echo_remote_errors() {
        for bad in ["etc/a", "/etc/../file", "/etc//file", "/tmp/a\n", "/tmp/\u{202e}file", "/file "] {
            assert!(!safe_path(bad));
        }
        assert!(safe_path("/etc/ssh/sshd_config"));
        assert_eq!(result(b"OK 42\n"), Ok(42));
        assert_eq!(result(b"ERR changed\n").unwrap_err(), CHANGED);
        assert!(result(b"ERR validation").unwrap_err().contains("validation"));
        assert_eq!(result(b"secret contents").unwrap_err(), FAILED);
    }

    #[test]
    fn ticket_is_bound_to_session_window_file_and_content_and_consumed_once() {
        let session = || Session {
            window: "main".into(), server: "test".into(),
            pending: Mutex::new(Some(Permit {
                ticket: "nonce".into(), path: "/etc/test".into(), expected: String::new(), opened: None,
                draft: Sha256::digest(b"draft").into(), created: Instant::now(),
            })),
        };
        assert!(session().take("other", "nonce", "/etc/test", "draft").is_err());
        assert!(session().take("main", "nonce", "/etc/other", "draft").is_err());
        assert!(session().take("main", "nonce", "/etc/test", "changed").is_err());
        let s = session();
        assert!(s.take("main", "nonce", "/etc/test", "draft").is_ok());
        assert!(s.take("main", "nonce", "/etc/test", "draft").is_err());
    }
}
