//! Several remote items (or a folder) downloaded as one ZIP on this computer.
//!
//! Nothing runs on the server but SFTP: every file is read in chunks and handed to a writer thread that adds it to
//! the archive, so no file is ever held in memory whole and the server needs no `zip` program.
//!  * The selected items are taken as they are (a selected link is followed, like a single download); inside a
//!    folder links are left out, like a folder download, so a loop can't make it run forever.
//!  * A file or folder the server won't let us read is left out and named in a note inside the archive.
//!  * The archive is written beside the target as `.notiq-part` and renamed at the end; a cancelled or failed
//!    download removes it, so a short archive never takes the target's place.

use std::collections::HashSet;
use std::io::Write;
use std::path::Path;
use std::time::{Duration, UNIX_EPOCH};

use russh_sftp::client::error::Error as SftpError;
use russh_sftp::protocol::StatusCode;
use tokio::sync::mpsc;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

use super::*;

/// Where the names of left-out items are written.
const NOTE: &str = "notiq-left-out.txt";
/// Chunks waiting for the writer; with `CHUNK`, the most one download holds in memory.
const QUEUED: usize = 8;
/// What the feeding side says when the writer is gone (its own error is the one reported).
const WRITER_GONE: &str = "writer_gone";

#[derive(Debug, Clone, PartialEq)]
pub(super) enum ItemKind { Dir, File(u64) }

/// One thing the archive will hold.
#[derive(Debug, Clone, PartialEq)]
pub(super) struct Item {
    /// Its place in the archive, with `/` between folders.
    pub name: String,
    /// Where it is on the server.
    pub remote: String,
    pub kind: ItemKind,
    pub mtime: Option<u32>,
    pub mode: Option<u32>,
}

/// Everything that goes into the archive, found before copying so the progress has a total.
#[derive(Debug, Default)]
pub(super) struct ZipPlan {
    pub items: Vec<Item>,
    pub total: u64,
    /// Items that couldn't be read, as their place in the archive.
    pub left_out: Vec<String>,
}

/// A server name as one part of an archive path: `\` (a folder break to Windows tools) becomes `_`. Names that
/// can't be a path part at all are refused.
pub(super) fn zip_component(name: &str) -> Result<String, String> {
    if name.is_empty() || name == "." || name == ".." || name.contains('/') || name.contains('\0') {
        return Err(format!("\u{201c}{name}\u{201d} has a name that can't be put in a ZIP file."));
    }
    Ok(name.replace('\\', "_"))
}

/// `path` itself, or `name (2)` and so on when the archive already has it (two names that became the same once
/// cleaned up). Names are compared ignoring case, as Windows and macOS would on extracting.
pub(super) fn unique(used: &mut HashSet<String>, path: String) -> String {
    let (dir, name) = match path.rsplit_once('/') { Some((d, n)) => (format!("{d}/"), n.to_string()), None => (String::new(), path.clone()) };
    let mut cand = path;
    let mut n = 2;
    while !used.insert(cand.to_lowercase()) {
        cand = format!("{dir}{}", numbered(&name, n));
        n += 1;
    }
    cand
}

/// Whether compressing a file is worth it: files that are already compressed are stored as they are.
pub(super) fn compressible(name: &str) -> bool {
    const PACKED: &[&str] = &[
        "zip", "gz", "tgz", "bz2", "tbz2", "xz", "txz", "zst", "7z", "rar", "lz", "lz4", "lzma", "br",
        "jpg", "jpeg", "png", "gif", "webp", "avif", "heic", "mp3", "mp4", "m4a", "m4v", "mkv", "mov", "avi", "webm",
        "ogg", "opus", "flac", "aac", "jar", "war", "apk", "docx", "xlsx", "pptx", "odt", "ods", "odp", "epub", "woff", "woff2",
    ];
    match name.rsplit_once('.') {
        Some((_, ext)) => !PACKED.contains(&ext.to_ascii_lowercase().as_str()),
        None => true,
    }
}

/// Whether a failed read just means this item can't be read (it is left out), not that the connection broke.
fn unreadable(e: &SftpError) -> bool {
    matches!(e, SftpError::Status(s) if matches!(s.status_code, StatusCode::PermissionDenied | StatusCode::NoSuchFile))
}

fn options(item: &Item) -> SimpleFileOptions {
    let mut o = SimpleFileOptions::default();
    if let Some(t) = item.mtime { o = o.last_modified_time(crate::webdav_zip::zip_time(UNIX_EPOCH + Duration::from_secs(t.into()))); }
    if let Some(m) = item.mode { o = o.unix_permissions(m & 0o7777); }
    match item.kind {
        ItemKind::Dir => o,
        ItemKind::File(size) => o
            .compression_method(if compressible(&item.name) { CompressionMethod::Deflated } else { CompressionMethod::Stored })
            .large_file(size >= u64::from(u32::MAX) - 1),
    }
}

/// What the writer thread is told to do.
pub(super) enum Op {
    Dir(String, SimpleFileOptions),
    File(String, SimpleFileOptions),
    Data(Vec<u8>),
    /// Everything was sent: finish the archive. Without it (the sender went away) the archive is given up.
    Finish,
}

/// The writer thread: builds the archive in `file` from `rx`. Returns [`CANCELLED`] when the sender stops early.
pub(super) fn write_ops(file: std::fs::File, mut rx: mpsc::Receiver<Op>, shown: &str) -> Result<(), String> {
    let fail = |e: &dyn std::fmt::Display| format!("Couldn't write {shown}: {e}");
    let mut zip = ZipWriter::new(std::io::BufWriter::new(file));
    while let Some(op) = rx.blocking_recv() {
        match op {
            Op::Dir(name, o) => zip.add_directory(name, o).map_err(|e| fail(&e))?,
            Op::File(name, o) => zip.start_file(name, o).map_err(|e| fail(&e))?,
            Op::Data(d) => zip.write_all(&d).map_err(|e| fail(&e))?,
            Op::Finish => {
                let out = zip.finish().map_err(|e| fail(&e))?;
                let file = out.into_inner().map_err(|e| fail(&e.into_error()))?;
                file.sync_all().map_err(|e| fail(&e))?;
                return Ok(());
            }
        }
    }
    Err(CANCELLED.into())
}

/// The note listing what was left out.
fn note(left_out: &[String]) -> String {
    let mut t = String::from("These items couldn't be read on the server, so they aren't in this archive:\n\n");
    for n in left_out { t.push_str(n); t.push('\n'); }
    t
}

impl Sftp {
    /// Lists what goes into the archive: `names` in the folder `dir`, with everything inside the folders among them.
    pub(super) async fn plan_zip(&self, dir: &str, names: &[String], cancel: &AtomicBool) -> Result<ZipPlan, String> {
        let mut plan = ZipPlan::default();
        let mut used = HashSet::new();
        used.insert(NOTE.to_lowercase());
        for name in names {
            let abs = join_path(dir, name);
            // A selected link is followed, like a single download.
            let m = self.sftp.metadata(abs.as_str()).await.map_err(nice)?;
            let rel = unique(&mut used, zip_component(name)?);
            if m.is_regular() {
                let size = m.size.unwrap_or(0);
                plan.total += size;
                plan.items.push(Item { name: rel, remote: abs, kind: ItemKind::File(size), mtime: m.mtime, mode: m.permissions });
                continue;
            }
            if !m.is_dir() { continue; }
            plan.items.push(Item { name: rel.clone(), remote: abs.clone(), kind: ItemKind::Dir, mtime: m.mtime, mode: m.permissions });
            let mut stack = vec![(abs, rel, 1u32)];
            while let Some((abs, rel, depth)) = stack.pop() {
                if cancel.load(Ordering::Relaxed) { return Err(CANCELLED.into()); }
                if depth > MAX_DEPTH { return Err("That folder is nested too deeply to download here.".into()); }
                let mut entries: Vec<_> = match self.sftp.read_dir(abs.as_str()).await {
                    Ok(rd) => rd.collect(),
                    Err(e) if unreadable(&e) => { plan.left_out.push(format!("{rel}/")); continue; }
                    Err(e) => return Err(nice(e)),
                };
                entries.sort_by_key(|e| e.file_name());
                let mut sub = Vec::new();
                for e in entries {
                    let name = e.file_name();
                    // Links inside a folder are left out, like a folder download (a loop can't hang it).
                    if name == "." || name == ".." || e.file_type().is_symlink() { continue; }
                    let child_rel = unique(&mut used, format!("{rel}/{}", zip_component(&name)?));
                    let child_abs = join_path(&abs, &name);
                    let m = e.metadata();
                    if m.is_dir() {
                        plan.items.push(Item { name: child_rel.clone(), remote: child_abs.clone(), kind: ItemKind::Dir, mtime: m.mtime, mode: m.permissions });
                        sub.push((child_abs, child_rel, depth + 1));
                    } else if m.is_regular() {
                        let size = m.size.unwrap_or(0);
                        plan.total += size;
                        plan.items.push(Item { name: child_rel, remote: child_abs, kind: ItemKind::File(size), mtime: m.mtime, mode: m.permissions });
                    }
                }
                stack.extend(sub.into_iter().rev());
            }
        }
        Ok(plan)
    }

    /// Reads every planned file and sends it to the writer. Returns the bytes copied.
    async fn feed_zip(&self, plan: &mut ZipPlan, tx: &mpsc::Sender<Op>, progress: &(dyn Fn(u64, u64) + Sync), cancel: &AtomicBool) -> Result<u64, String> {
        let send = |op: Op| async move { tx.send(op).await.map_err(|_| WRITER_GONE.to_string()) };
        let total = plan.total;
        let mut done = 0u64;
        progress(0, total);
        for item in &plan.items {
            if cancel.load(Ordering::Relaxed) { return Err(CANCELLED.into()); }
            match item.kind {
                ItemKind::Dir => send(Op::Dir(format!("{}/", item.name), options(item))).await?,
                ItemKind::File(size) => {
                    let mut src = match self.sftp.open(item.remote.as_str()).await {
                        Ok(f) => f,
                        Err(e) if unreadable(&e) => {
                            plan.left_out.push(item.name.clone());
                            done += size;
                            progress(done, total.max(done));
                            continue;
                        }
                        Err(e) => return Err(nice(e)),
                    };
                    let copied: Result<(), String> = async {
                        send(Op::File(item.name.clone(), options(item))).await?;
                        loop {
                            if cancel.load(Ordering::Relaxed) { return Err(CANCELLED.into()); }
                            let mut buf = vec![0u8; CHUNK];
                            let n = src.read(&mut buf).await.map_err(|e| format!("The download stopped: {e}"))?;
                            if n == 0 { return Ok(()); }
                            buf.truncate(n);
                            send(Op::Data(buf)).await?;
                            done += n as u64;
                            progress(done, total.max(done));
                        }
                    }.await;
                    let _ = src.shutdown().await;
                    copied?;
                }
            }
        }
        if !plan.left_out.is_empty() {
            send(Op::File(NOTE.into(), SimpleFileOptions::default())).await?;
            send(Op::Data(note(&plan.left_out).into_bytes())).await?;
        }
        progress(done, total.max(done));
        Ok(done)
    }

    /// Downloads `names` from the folder `dir` (folders with everything in them) as one ZIP file at `local`,
    /// reporting `(done, total)` bytes. Stops with [`EXISTS`] when `local` is there and `overwrite` is off.
    pub async fn download_zip(&self, dir: &str, names: &[String], local: &Path, overwrite: bool, progress: &(dyn Fn(u64, u64) + Sync), cancel: &AtomicBool) -> Result<u64, String> {
        if names.is_empty() { return Err("Nothing was selected to download.".into()); }
        if !overwrite && tokio::fs::try_exists(local).await.unwrap_or(false) { return Err(EXISTS.into()); }
        let mut plan = self.plan_zip(dir, names, cancel).await?;
        let mut part = local.as_os_str().to_owned();
        part.push(".notiq-part");
        let part = std::path::PathBuf::from(part);
        let shown = local.display().to_string();
        let file = std::fs::File::create(&part).map_err(|e| format!("Couldn't write {shown}: {e}"))?;
        let (tx, rx) = mpsc::channel(QUEUED);
        let writer = tokio::task::spawn_blocking(move || write_ops(file, rx, &shown));
        let fed = match self.feed_zip(&mut plan, &tx, progress, cancel).await {
            Ok(n) => tx.send(Op::Finish).await.map(|_| n).map_err(|_| WRITER_GONE.to_string()),
            Err(e) => Err(e),
        };
        drop(tx);
        // The writer has closed the file once it returns, so a partial archive can be removed even on Windows.
        let wrote = writer.await.map_err(|e| e.to_string()).and_then(|r| r);
        let result = match (fed, wrote) {
            (Err(e), _) if e == CANCELLED => Err(e),
            (_, Err(w)) if w != CANCELLED => Err(w),
            (Err(e), _) => Err(e),
            (Ok(_), Err(w)) => Err(w),
            (Ok(n), Ok(())) => tokio::fs::rename(&part, local).await.map(|_| n).map_err(|e| format!("Couldn't save {}: {e}", local.display())),
        };
        if result.is_err() { let _ = tokio::fs::remove_file(&part).await; }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_cleaned_and_kept_apart() {
        assert_eq!(zip_component("a\\b.txt").unwrap(), "a_b.txt");
        for bad in ["", ".", "..", "a/b", "a\0b"] { assert!(zip_component(bad).is_err(), "{bad:?}"); }
        let mut used = HashSet::new();
        assert_eq!(unique(&mut used, "dir/a_b.txt".into()), "dir/a_b.txt");
        assert_eq!(unique(&mut used, "dir/A_b.txt".into()), "dir/A_b (2).txt");
        assert_eq!(unique(&mut used, "dir/a_b.txt".into()), "dir/a_b (3).txt");
        assert_eq!(unique(&mut used, "other".into()), "other");
        assert_eq!(unique(&mut used, "other".into()), "other (2)");
    }

    #[test]
    fn packed_files_are_stored_and_the_rest_compressed() {
        assert!(compressible("notes.txt"));
        assert!(compressible("Makefile"));
        assert!(!compressible("photo.JPG"));
        assert!(!compressible("backup.tar.gz"));
    }

    fn temp_file(tag: &str) -> std::path::PathBuf {
        let n = std::time::SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        std::env::temp_dir().join(format!("notiq-sftp-zip-{tag}-{}-{n}.zip", std::process::id()))
    }

    #[tokio::test]
    async fn the_writer_builds_an_archive_and_gives_up_without_finish() {
        let path = temp_file("ok");
        let (tx, rx) = mpsc::channel(QUEUED);
        let file = std::fs::File::create(&path).unwrap();
        let w = tokio::task::spawn_blocking(move || write_ops(file, rx, "x.zip"));
        let item = Item { name: "d/a.txt".into(), remote: "/d/a.txt".into(), kind: ItemKind::File(5), mtime: Some(1_700_000_000), mode: Some(0o100644) };
        tx.send(Op::Dir("d/".into(), SimpleFileOptions::default())).await.unwrap();
        tx.send(Op::File(item.name.clone(), options(&item))).await.unwrap();
        tx.send(Op::Data(b"hel".to_vec())).await.unwrap();
        tx.send(Op::Data(b"lo".to_vec())).await.unwrap();
        tx.send(Op::Finish).await.unwrap();
        w.await.unwrap().unwrap();
        let mut z = zip::ZipArchive::new(std::fs::File::open(&path).unwrap()).unwrap();
        let mut s = String::new();
        std::io::Read::read_to_string(&mut z.by_name("d/a.txt").unwrap(), &mut s).unwrap();
        assert_eq!(s, "hello");
        // Archives written on Windows are marked as made by DOS there, so the mode only reads back elsewhere.
        if !cfg!(windows) { assert_eq!(z.by_name("d/a.txt").unwrap().unix_mode().map(|m| m & 0o777), Some(0o644)); }
        assert!(z.by_name("d/").unwrap().is_dir());
        let _ = std::fs::remove_file(&path);

        let path = temp_file("cancel");
        let (tx, rx) = mpsc::channel(QUEUED);
        let file = std::fs::File::create(&path).unwrap();
        let w = tokio::task::spawn_blocking(move || write_ops(file, rx, "x.zip"));
        tx.send(Op::File("a".into(), SimpleFileOptions::default())).await.unwrap();
        drop(tx);
        assert_eq!(w.await.unwrap().unwrap_err(), CANCELLED);
        let _ = std::fs::remove_file(&path);
    }
}
