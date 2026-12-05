//! The files and folders copied in the system's file explorer (Ctrl+C there), so the remote file manager can
//! upload them on Ctrl+V. Windows keeps them on the clipboard as a file list (`CF_HDROP`); the web view can't
//! read that, and the clipboard plugin only handles text.
//!
//! Other systems return an empty list for now (drag and drop and the Upload button still work there).

/// Full paths of the files and folders on the clipboard, or an empty list when it holds something else.
#[tauri::command]
pub fn clipboard_files() -> Vec<String> {
    files()
}

/// The most one pasted file may be (a screenshot is a few MB).
const STASH_MAX: usize = 64 * 1024 * 1024;
/// Stashed files older than this are removed the next time one is stashed.
const STASH_KEEP_SECS: u64 = 24 * 60 * 60;

/// One plain file name: no folders, no characters Windows refuses, never empty, short.
fn plain_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("");
    let clean: String = base.chars().map(|c| if c.is_control() || "<>:\"|?*".contains(c) { '_' } else { c }).collect();
    let clean = clean.trim().trim_matches('.').to_string();
    let clean: String = clean.chars().take(120).collect();
    if clean.is_empty() { "pasted".to_string() } else { clean }
}

/// Keeps the bytes of something pasted that has no file on disk (a screenshot or an image copied from a page) in a
/// private temp folder, so it can be uploaded like any file. Returns the path. `data` is base64.
#[tauri::command]
pub fn clipboard_stash(name: String, data: String) -> Result<String, String> {
    use base64::Engine;
    if data.len() > STASH_MAX / 3 * 4 + 8 { return Err("That is too big to paste (the limit is 64 MB).".into()); }
    let bytes = base64::engine::general_purpose::STANDARD.decode(data.as_bytes()).map_err(|_| "The pasted data could not be read.".to_string())?;
    if bytes.len() > STASH_MAX { return Err("That is too big to paste (the limit is 64 MB).".into()); }
    let root = std::env::temp_dir().join("notiq-paste");
    std::fs::create_dir_all(&root).map_err(|e| format!("Couldn't prepare the paste: {e}"))?;
    // Old leftovers go first.
    if let Ok(list) = std::fs::read_dir(&root) {
        for e in list.flatten() {
            let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|a| a.as_secs() > STASH_KEEP_SECS);
            if old { let _ = std::fs::remove_dir_all(e.path()); }
        }
    }
    // Where other users share the temp folder (Linux, macOS), only this user may enter these folders.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o700)).map_err(|_| "Couldn't make the paste folder private.".to_string())?;
    }
    let dir = root.join(format!("{:x}", rand::random::<u64>()));
    std::fs::create_dir(&dir).map_err(|e| format!("Couldn't prepare the paste: {e}"))?;
    let file = dir.join(plain_name(&name));
    std::fs::write(&file, bytes).map_err(|e| format!("Couldn't prepare the paste: {e}"))?;
    Ok(file.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;

    #[test]
    fn names_are_plain() {
        assert_eq!(plain_name("../../x/evil.png"), "evil.png");
        assert_eq!(plain_name("C:\\a\\b:c.png"), "b_c.png");
        assert_eq!(plain_name(""), "pasted");
        assert_eq!(plain_name(".."), "pasted");
        assert_eq!(plain_name("a|b?.txt"), "a_b_.txt");
    }

    #[test]
    fn stashes_bytes_in_a_temp_file_and_refuses_bad_data() {
        let b64 = base64::engine::general_purpose::STANDARD.encode(b"hello");
        let p = clipboard_stash("../shot.png".into(), b64).unwrap();
        assert!(p.contains("notiq-paste") && p.ends_with("shot.png"));
        assert_eq!(std::fs::read(&p).unwrap(), b"hello");
        assert!(clipboard_stash("a.png".into(), "not base64!!".into()).is_err());
        assert!(clipboard_stash("a.png".into(), "A".repeat(STASH_MAX / 3 * 4 + 100)).is_err());
        let _ = std::fs::remove_dir_all(std::path::Path::new(&p).parent().unwrap());
    }
}

#[cfg(windows)]
fn files() -> Vec<String> {
    use windows_sys::Win32::System::DataExchange::{CloseClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard};
    use windows_sys::Win32::UI::Shell::{DragQueryFileW, HDROP};

    /// The clipboard format of a list of files (`CF_HDROP`).
    const CF_HDROP: u32 = 15;

    // SAFETY: the clipboard is opened for this thread only and closed before returning; `DragQueryFileW` is given
    // the handle the clipboard owns (valid until `CloseClipboard`) and buffers of the length it asked for.
    unsafe {
        if IsClipboardFormatAvailable(CF_HDROP) == 0 || OpenClipboard(std::ptr::null_mut()) == 0 {
            return Vec::new();
        }
        let mut out = Vec::new();
        let handle = GetClipboardData(CF_HDROP);
        if !handle.is_null() {
            let drop = handle as HDROP;
            let count = DragQueryFileW(drop, 0xFFFF_FFFF, std::ptr::null_mut(), 0);
            for i in 0..count {
                let len = DragQueryFileW(drop, i, std::ptr::null_mut(), 0) as usize;
                let mut buf = vec![0u16; len + 1];
                let got = DragQueryFileW(drop, i, buf.as_mut_ptr(), buf.len() as u32) as usize;
                out.push(String::from_utf16_lossy(&buf[..got.min(len)]));
            }
        }
        CloseClipboard();
        out
    }
}

#[cfg(not(windows))]
fn files() -> Vec<String> {
    Vec::new()
}
