//! What was decided about each root command, kept on this PC. A command can hold a secret, so every line is
//! encrypted with a key from the vault: readable only while it is unlocked. Output is never kept.

use std::path::Path;

use chacha20poly1305::aead::{Aead, Payload};
use chacha20poly1305::{Key, KeyInit, XChaCha20Poly1305, XNonce};
use rand::{rngs::OsRng, RngCore};
use serde::{Deserialize, Serialize};

const FILE: &str = "ssh_sudo_log";
/// The oldest go first.
const KEEP: usize = 500;
/// And past this size: the file is rewritten on every decision, and scripts make long lines.
const MOST_BYTES: usize = 2 * 1024 * 1024;
const AAD: &[u8] = b"notiq-sudo-log";
const NONCE: usize = 24;

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    /// Seconds since 1970 UTC, this computer's clock.
    pub at: u64,
    pub entry: String,
    /// As the dialog showed it.
    pub command: String,
    pub folder: String,
    pub user: String,
    /// "approved", "denied" or "automatic".
    pub decision: String,
    /// The script that was shown, when there was one.
    #[serde(default)]
    pub script: Option<String>,
}

/// Two decisions at once must not lose a line.
static WRITING: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn seal(key: &[u8; 32], record: &Record) -> Option<String> {
    let mut nonce = [0u8; NONCE];
    OsRng.fill_bytes(&mut nonce);
    let text = serde_json::to_vec(record).ok()?;
    let sealed = XChaCha20Poly1305::new(Key::from_slice(key))
        .encrypt(XNonce::from_slice(&nonce), Payload { msg: &text, aad: AAD })
        .ok()?;
    Some(nonce.iter().chain(&sealed).map(|b| format!("{b:02x}")).collect())
}

fn open(key: &[u8; 32], line: &str) -> Option<Record> {
    if !line.is_ascii() || line.len() % 2 != 0 || line.len() < NONCE * 2 {
        return None;
    }
    let bytes = (0..line.len()).step_by(2).map(|i| u8::from_str_radix(&line[i..i + 2], 16)).collect::<Result<Vec<_>, _>>().ok()?;
    let text = XChaCha20Poly1305::new(Key::from_slice(key))
        .decrypt(XNonce::from_slice(&bytes[..NONCE]), Payload { msg: &bytes[NONCE..], aad: AAD })
        .ok()?;
    serde_json::from_slice(&text).ok()
}

pub fn add(dir: &Path, key: &[u8; 32], record: &Record) -> Result<(), String> {
    let _writing = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    let path = dir.join(FILE);
    let old = std::fs::read_to_string(&path).unwrap_or_default();
    let mut lines: Vec<&str> = old.lines().collect();
    let line = seal(key, record).ok_or("couldn't encrypt the log line")?;
    lines.push(&line);
    let mut from = lines.len().saturating_sub(KEEP);
    let mut size: usize = lines[from..].iter().map(|l| l.len() + 1).sum();
    while size > MOST_BYTES && from + 1 < lines.len() {
        size -= lines[from].len() + 1;
        from += 1;
    }
    crate::vault::atomic_write(&path, format!("{}\n", lines[from..].join("\n")).as_bytes()).map_err(|e| e.to_string())
}

/// Drops one entry's records. Lines this vault can't read are another's and stay.
pub fn forget(dir: &Path, key: &[u8; 32], entry: &str) -> Result<(), String> {
    let _writing = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    let path = dir.join(FILE);
    let Ok(old) = std::fs::read_to_string(&path) else { return Ok(()) };
    let kept: String = old.lines().filter(|l| open(key, l).is_none_or(|r| r.entry != entry)).map(|l| format!("{l}\n")).collect();
    crate::vault::atomic_write(&path, kept.as_bytes()).map_err(|e| e.to_string())
}

/// One entry's records, newest first. Lines this vault can't read are passed over.
pub fn read(dir: &Path, key: &[u8; 32], entry: &str, most: usize) -> Vec<Record> {
    let text = std::fs::read_to_string(dir.join(FILE)).unwrap_or_default();
    text.lines().rev().filter_map(|l| open(key, l)).filter(|r| r.entry == entry).take(most).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_is_unreadable_without_the_key_and_the_oldest_are_dropped() {
        let dir = std::env::temp_dir().join(format!("notiq-sudo-log-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let _ = std::fs::remove_file(dir.join(FILE));
        let record = |n: usize| Record {
            at: n as u64, entry: "e".into(), command: format!("/bin/secret-{n}"), folder: "/".into(),
            user: "a".into(), decision: "approved".into(), script: None,
        };
        for n in 0..KEEP + 2 {
            add(&dir, &[1; 32], &record(n)).unwrap();
        }
        let file = std::fs::read_to_string(dir.join(FILE)).unwrap();
        assert_eq!(file.lines().count(), KEEP);
        assert!(!file.contains("secret"));
        assert_eq!(read(&dir, &[1; 32], "e", 2), vec![record(KEEP + 1), record(KEEP)]);
        assert!(read(&dir, &[2; 32], "e", 10).is_empty());
        assert!(read(&dir, &[1; 32], "other", 10).is_empty());
        let long = Record { script: Some("x".repeat(MOST_BYTES / 3)), ..record(0) };
        for _ in 0..3 {
            add(&dir, &[1; 32], &long).unwrap();
        }
        assert!(std::fs::metadata(dir.join(FILE)).unwrap().len() <= MOST_BYTES as u64);
        add(&dir, &[1; 32], &Record { entry: "f".into(), ..record(1) }).unwrap();
        forget(&dir, &[1; 32], "e").unwrap();
        assert!(read(&dir, &[1; 32], "e", 10).is_empty());
        assert_eq!(read(&dir, &[1; 32], "f", 10).len(), 1);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
