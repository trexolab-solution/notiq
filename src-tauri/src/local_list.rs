//! This computer's folders, for the file manager's two-pane view (this PC beside the server): names, kinds, sizes and
//! modified times of one folder, the home folder, and the drives on Windows, and moving or copying items between its
//! folders (dragging inside the pane). Uploads and downloads go through the SFTP commands.

use serde::Serialize;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

#[derive(Debug, Serialize, PartialEq)]
pub struct LocalEntry {
    pub name: String,
    /// "dir" | "file" | "other"
    pub kind: &'static str,
    pub size: u64,
    /// Seconds since 1970 (like the server's listing).
    pub mtime: Option<u64>,
    pub hidden: bool,
}

#[derive(Debug, Serialize)]
pub struct LocalListing {
    /// The folder, as an absolute path.
    pub path: String,
    pub parent: Option<String>,
    pub entries: Vec<LocalEntry>,
}

/// Most entries one listing returns (a huge folder is cut short rather than freezing the view).
const MAX_ENTRIES: usize = 20_000;

fn is_hidden(name: &str, _meta: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
        if _meta.file_attributes() & FILE_ATTRIBUTE_HIDDEN != 0 { return true; }
    }
    name.starts_with('.')
}

pub fn list(dir: &Path) -> Result<LocalListing, String> {
    let dir = if dir.as_os_str().is_empty() { home() } else { dir.to_path_buf() };
    if !dir.is_absolute() { return Err("Give a full path, like C:\\Users\\you\\Projects.".into()); }
    let rd = std::fs::read_dir(&dir).map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => "That folder doesn't exist on this PC.".to_string(),
        std::io::ErrorKind::PermissionDenied => "Notiq isn't allowed to open that folder.".to_string(),
        _ => format!("Couldn't open that folder: {e}"),
    })?;
    let mut entries = Vec::new();
    for e in rd.flatten().take(MAX_ENTRIES) {
        let name = e.file_name().to_string_lossy().into_owned();
        // A link is shown as what it points at (a broken one as "other").
        let meta = match std::fs::metadata(e.path()) { Ok(m) => m, Err(_) => match e.metadata() { Ok(m) => m, Err(_) => continue } };
        let kind = if meta.is_dir() { "dir" } else if meta.is_file() { "file" } else { "other" };
        let mtime = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs());
        entries.push(LocalEntry { hidden: is_hidden(&name, &meta), name, kind, size: if kind == "file" { meta.len() } else { 0 }, mtime });
    }
    let parent = dir.parent().map(|p| p.to_string_lossy().into_owned());
    Ok(LocalListing { path: dir.to_string_lossy().into_owned(), parent, entries })
}

fn home() -> PathBuf {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from).unwrap_or_else(|| PathBuf::from("/"))
}

/// The roots to start from: the drives that exist on Windows ("C:\\", "D:\\" …), "/" elsewhere.
pub fn roots() -> Vec<String> {
    if cfg!(windows) {
        (b'A'..=b'Z').map(|c| format!("{}:\\", c as char)).filter(|d| Path::new(d).exists()).collect()
    } else {
        vec!["/".into()]
    }
}

#[tauri::command]
pub async fn local_list(path: String) -> Result<LocalListing, String> {
    tauri::async_runtime::spawn_blocking(move || list(Path::new(&path))).await.map_err(|e| e.to_string())?
}

/// Copies a file, or a folder with everything in it.
fn copy_tree(from: &Path, to: &Path) -> std::io::Result<()> {
    if from.is_dir() {
        std::fs::create_dir(to)?;
        for e in std::fs::read_dir(from)? { let e = e?; copy_tree(&e.path(), &to.join(e.file_name()))?; }
        Ok(())
    } else {
        std::fs::copy(from, to).map(|_| ())
    }
}

/// Moves (or, with `copy`, copies) each of `items` (full paths) into the folder `dest`. Nothing is replaced: a name
/// that is already taken there stops with an error, and a folder can't go into itself. Items done before an error stay done.
fn transfer(items: &[String], dest: &Path, copy: bool) -> Result<(), String> {
    if !dest.is_dir() { return Err("That folder doesn't exist.".into()); }
    for item in items {
        let from = Path::new(item);
        let name = from.file_name().ok_or("That item has no name.")?;
        let to = dest.join(name);
        let shown = name.to_string_lossy();
        if to == from { continue; }
        if to.exists() { return Err(format!("\u{201c}{shown}\u{201d} already exists in that folder.")); }
        if from.is_dir() && to.starts_with(from) { return Err(format!("\u{201c}{shown}\u{201d} can't go into itself.")); }
        let done = if copy { copy_tree(from, &to) } else {
            // A rename fails across drives; then copy, and remove the original only after the copy worked.
            std::fs::rename(from, &to).or_else(|_| copy_tree(from, &to).and_then(|_| if from.is_dir() { std::fs::remove_dir_all(from) } else { std::fs::remove_file(from) }))
        };
        done.map_err(|e| format!("Couldn't {} \u{201c}{shown}\u{201d}: {e}", if copy { "copy" } else { "move" }))?;
    }
    Ok(())
}

/// Moves or copies items (full paths) into a folder on this PC.
#[tauri::command]
pub async fn local_transfer(items: Vec<String>, dest: String, copy: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || transfer(&items, Path::new(&dest), copy)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn local_roots() -> Vec<String> { roots() }

#[tauri::command]
pub fn local_home() -> String { home().to_string_lossy().into_owned() }

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(tag: &str) -> PathBuf {
        let n = std::time::SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let d = std::env::temp_dir().join(format!("notiq-local-{tag}-{}-{n}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn moves_and_copies_files_and_folders_but_never_replaces() {
        let root = temp("xfer");
        let (a, b) = (root.join("a"), root.join("b"));
        std::fs::create_dir_all(a.join("dir/inner")).unwrap();
        std::fs::create_dir_all(&b).unwrap();
        std::fs::write(a.join("f.txt"), "x").unwrap();
        std::fs::write(a.join("dir/inner/g.txt"), "y").unwrap();
        let items = vec![a.join("f.txt").to_string_lossy().into_owned(), a.join("dir").to_string_lossy().into_owned()];
        transfer(&items, &b, true).unwrap();
        assert!(a.join("f.txt").exists() && b.join("f.txt").exists() && b.join("dir/inner/g.txt").exists());
        let again = transfer(&items, &b, true).unwrap_err();
        assert!(again.contains("already exists"));
        std::fs::remove_dir_all(&b).unwrap();
        std::fs::create_dir_all(&b).unwrap();
        transfer(&items, &b, false).unwrap();
        assert!(!a.join("f.txt").exists() && !a.join("dir").exists() && b.join("dir/inner/g.txt").exists());
        let into_self = transfer(&[b.join("dir").to_string_lossy().into_owned()], &b.join("dir/inner"), false).unwrap_err();
        assert!(into_self.contains("into itself"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn lists_a_folder_with_kinds_sizes_and_hidden_names() {
        let n = std::time::SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("notiq-local-list-{}-{n}", std::process::id()));
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        std::fs::write(dir.join("a.txt"), "hello").unwrap();
        std::fs::write(dir.join(".env"), "x").unwrap();
        let l = list(&dir).unwrap();
        let mut got: Vec<_> = l.entries.iter().map(|e| (e.name.as_str(), e.kind, e.size, e.hidden)).collect();
        got.sort();
        assert_eq!(got, vec![(".env", "file", 1, true), ("a.txt", "file", 5, false), ("sub", "dir", 0, false)]);
        assert!(l.entries.iter().all(|e| e.mtime.is_some()));
        assert_eq!(l.parent.as_deref(), dir.parent().map(|p| p.to_string_lossy().into_owned()).as_deref());
        assert!(list(&dir.join("missing")).unwrap_err().contains("doesn't exist"));
        assert!(list(Path::new("relative/path")).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn has_a_root_to_start_from() {
        assert!(!roots().is_empty());
    }
}
