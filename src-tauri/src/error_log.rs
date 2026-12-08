//! A local log of errors and crashes, `error.log` in the app data folder, for "Report a bug" in Settings → About.
//! The app's own panics are written here by a panic hook; the web view adds its uncaught errors. Nothing is sent
//! anywhere: the user copies the log (with the version and system) and pastes it into a report themselves.
//! Entries are cut short, and the user's home folder is replaced by `~`, so a path doesn't name the user.

use std::io::Write;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

const FILE: &str = "error.log";
/// The log is cut to its newer half when it grows past this.
const MAX_BYTES: u64 = 128 * 1024;
/// Longest single entry kept.
const MAX_ENTRY: usize = 4000;

static DIR: OnceLock<PathBuf> = OnceLock::new();
static LOCK: Mutex<()> = Mutex::new(());

fn path() -> Option<PathBuf> { DIR.get().map(|d| d.join(FILE)) }

/// `text` with the home folder as `~` (both slash styles), control characters (but line breaks) dropped, and cut short.
pub fn scrub(text: &str, home: Option<&str>) -> String {
    let mut t: String = text.chars().filter(|c| *c == '\n' || *c == '\t' || !c.is_control()).collect();
    if let Some(h) = home.filter(|h| h.len() > 3) {
        t = t.replace(h, "~").replace(&h.replace('\\', "/"), "~").replace(&h.replace('\\', "\\\\"), "~");
    }
    if t.len() > MAX_ENTRY {
        let mut cut = MAX_ENTRY;
        while !t.is_char_boundary(cut) { cut -= 1; }
        t.truncate(cut);
        t.push('…');
    }
    t
}

fn home() -> Option<String> {
    std::env::var(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).ok()
}

/// One entry: `[time] source: text`.
pub fn append(source: &str, text: &str) {
    let Some(p) = path() else { return };
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let source: String = source.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').take(24).collect();
    let line = format!("[{secs}] {source}: {}\n", scrub(text, home().as_deref()).replace('\n', "\n    "));
    if std::fs::metadata(&p).map(|m| m.len() > MAX_BYTES).unwrap_or(false) {
        if let Ok(old) = std::fs::read_to_string(&p) {
            let _ = std::fs::write(&p, crate::window_log::newer_half(&old));
        }
    }
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&p) {
        let _ = f.write_all(line.as_bytes());
    }
}

/// Where the log is, and the panic hook that writes the app's crashes to it (then does what the default hook does).
pub fn init(dir: PathBuf) {
    let _ = DIR.set(dir);
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let at = info.location().map(|l| format!(" at {}:{}", l.file(), l.line())).unwrap_or_default();
        let msg = info.payload().downcast_ref::<&str>().map(|s| s.to_string())
            .or_else(|| info.payload().downcast_ref::<String>().cloned())
            .unwrap_or_else(|| "panic".into());
        append("panic", &format!("{msg}{at}"));
        default(info);
    }));
}

#[tauri::command]
pub fn error_log_append(source: String, text: String) {
    append(&source, &text);
}

#[tauri::command]
pub fn error_log_read() -> String {
    path().and_then(|p| std::fs::read_to_string(p).ok()).unwrap_or_default()
}

#[tauri::command]
pub fn error_log_clear() {
    if let Some(p) = path() {
        let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _ = std::fs::remove_file(p);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scrubs_the_home_folder_and_control_characters_and_cuts_long_text() {
        let s = scrub("Error at C:\\Users\\asha\\app.js and C:/Users/asha/x\u{7}\nnext", Some("C:\\Users\\asha"));
        assert_eq!(s, "Error at ~\\app.js and ~/x\nnext");
        assert_eq!(scrub("é".repeat(3000).as_str(), None).chars().count(), 2001);
        assert_eq!(scrub("short", Some("/")), "short"); // too short a home to replace
    }

    #[test]
    fn appends_reads_and_clears() {
        let n = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("notiq-error-log-{}-{n}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let _ = DIR.set(dir.clone());
        let Some(p) = path() else { return };
        if p.parent() != Some(dir.as_path()) { return; } // another test set the folder first
        append("web view!", "TypeError: x is undefined\n  at f (app.js:1)");
        let log = error_log_read();
        assert!(log.contains("] webview: TypeError: x is undefined\n      at f (app.js:1)\n"), "{log}");
        error_log_clear();
        assert_eq!(error_log_read(), "");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
