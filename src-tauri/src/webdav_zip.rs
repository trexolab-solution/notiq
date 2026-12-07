//! Several items from the phone share as one ZIP: `GET <folder>/?zip=1&n=<name>&n=<name>`.
//!
//! Read-only, and only what the share already gives out one file at a time:
//!  * the folder and every name are checked like any other request, links are never followed or packed;
//!  * the archive is streamed as it is made (nothing is written to disk), without compression, so it starts at once;
//!  * a download that breaks off is reported to the browser as failed, never as a finished (shorter) archive;
//!  * a file that can't be opened is left out and named in a note inside the archive.

use std::collections::HashSet;
use std::fs::File;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::task::{Context, Poll};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use hyper::body::{Bytes, Frame};
use tokio::sync::{mpsc, OwnedSemaphorePermit};
use zip::write::{SimpleFileOptions, ZipWriter};
use zip::{CompressionMethod, DateTime};

/// Names that may be picked in one request.
const MAX_PICKED: usize = 500;
/// Files and folders one archive may hold.
const MAX_ENTRIES: usize = 20_000;
/// Folders inside folders.
const MAX_DEPTH: usize = 64;
/// Archives made at the same time.
pub const MAX_AT_ONCE: usize = 2;
/// Bytes gathered before they are handed to the connection; with `QUEUED`, the most one download holds in memory.
const CHUNK: usize = 64 * 1024;
const QUEUED: usize = 8;
/// A download that takes nothing for this long is given up, so it can't hold a turn forever.
const STALLED: Duration = Duration::from_secs(120);
/// Where the names of left-out files are written.
const NOTE: &str = "notiq-left-out.txt";

/// One thing that goes into the archive.
pub struct Entry {
    path: PathBuf,
    /// Its place in the archive, with `/` between folders.
    name: String,
    dir: bool,
}

pub struct Plan {
    /// The shared folder: every file is checked against it again when it is opened.
    root: PathBuf,
    entries: Vec<Entry>,
    left_out: Vec<String>,
}

/// Why no archive is made.
#[derive(Debug, PartialEq)]
pub enum Refused {
    BadRequest,
    NotFound,
    TooMany,
}

/// Whether a request's query asks for an archive.
pub fn asked(query: Option<&str>) -> bool {
    query.is_some_and(|q| q.split('&').any(|p| p == "zip" || p.starts_with("zip=")))
}

/// The picked names in a query, still percent-encoded.
fn picked(query: &str) -> impl Iterator<Item = &str> {
    query.split('&').filter_map(|p| p.strip_prefix("n="))
}

/// The path of one folder or name below `dir`, which must exist and must not be a link.
fn step(dir: &Path, name: &str) -> Result<(PathBuf, std::fs::Metadata), Refused> {
    let path = dir.join(name);
    let meta = std::fs::symlink_metadata(&path).map_err(|_| Refused::NotFound)?;
    if meta.file_type().is_symlink() { return Err(Refused::NotFound); }
    Ok((path, meta))
}

/// Lists what goes into the archive. `root` is the shared folder (canonical), `folder` the names leading to the folder
/// the picks are in, `query` the request's query; `name_ok` and `decode` are the share's own rules for a name.
pub fn plan(root: &Path, folder: &[String], query: &str, decode: fn(&str) -> Option<String>, name_ok: fn(&str) -> bool) -> Result<Plan, Refused> {
    let mut at = root.to_path_buf();
    for part in folder {
        let (next, meta) = step(&at, part)?;
        if !meta.is_dir() { return Err(Refused::NotFound); }
        at = next;
    }
    inside(root, &at)?;

    let mut names = Vec::new();
    let mut seen = HashSet::new();
    for raw in picked(query) {
        let name = decode(raw).ok_or(Refused::BadRequest)?;
        if !name_ok(&name) || name.contains('/') { return Err(Refused::BadRequest); }
        if seen.insert(name.clone()) { names.push(name); }
        if names.len() > MAX_PICKED { return Err(Refused::TooMany); }
    }
    if names.is_empty() { return Err(Refused::BadRequest); }

    let mut plan = Plan { root: root.to_path_buf(), entries: Vec::new(), left_out: Vec::new() };
    for name in names {
        let (path, meta) = step(&at, &name)?;
        add(root, path, name, &meta, 0, &mut plan)?;
    }
    Ok(plan)
}

/// The real place of `path` must be the shared folder or something under it.
fn inside(root: &Path, path: &Path) -> Result<(), Refused> {
    match std::fs::canonicalize(path) {
        Ok(real) if real.starts_with(root) => Ok(()),
        _ => Err(Refused::NotFound),
    }
}

fn add(root: &Path, path: PathBuf, name: String, meta: &std::fs::Metadata, depth: usize, plan: &mut Plan) -> Result<(), Refused> {
    if plan.entries.len() + plan.left_out.len() >= MAX_ENTRIES || depth > MAX_DEPTH { return Err(Refused::TooMany); }
    if !meta.is_dir() {
        if meta.is_file() { plan.entries.push(Entry { path, name, dir: false }); }
        return Ok(());
    }
    if inside(root, &path).is_err() { return Ok(()); }
    let Ok(children) = std::fs::read_dir(&path) else {
        plan.left_out.push(format!("{name}/"));
        return Ok(());
    };
    plan.entries.push(Entry { path, name: name.clone(), dir: true });
    for child in children.flatten() {
        // `DirEntry::metadata` describes a link itself, not what it points to.
        let Ok(meta) = child.metadata() else { continue };
        if meta.file_type().is_symlink() { continue; }
        // A backslash is a folder separator to some unzip tools.
        let leaf = child.file_name().to_string_lossy().replace(['\\', '/'], "_");
        add(root, child.path(), format!("{name}/{leaf}"), &meta, depth + 1, plan)?;
    }
    Ok(())
}

/// The ZIP form of a file time (UTC); times outside what ZIP can say are left at its zero.
pub(crate) fn zip_time(time: SystemTime) -> DateTime {
    let seconds = time.duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let (days, rest) = ((seconds / 86_400) as i64, seconds % 86_400);
    // Days since 1970-01-01 to year, month, day (Howard Hinnant's civil_from_days).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    DateTime::from_date_and_time(u16::try_from(year).unwrap_or(0), month as u8, day as u8, (rest / 3600) as u8, (rest % 3600 / 60) as u8, (rest % 60) as u8)
        .unwrap_or_default()
}

enum Part {
    Data(Bytes),
    /// The archive is complete.
    Done,
}

/// Collects what the ZIP writer produces and sends it on in chunks. Writing fails once the download is gone.
struct Pipe {
    out: mpsc::Sender<Part>,
    buf: Vec<u8>,
    runtime: tokio::runtime::Handle,
    patience: Duration,
}

impl Pipe {
    fn hand_on(&self, part: Part) -> io::Result<()> {
        match self.runtime.block_on(async { tokio::time::timeout(self.patience, self.out.send(part)).await }) {
            Ok(Ok(())) => Ok(()),
            Ok(Err(_)) => Err(io::ErrorKind::BrokenPipe.into()),
            Err(_) => Err(io::ErrorKind::TimedOut.into()),
        }
    }

    fn send(&mut self) -> io::Result<()> {
        if self.buf.is_empty() { return Ok(()); }
        let chunk = Bytes::from(std::mem::replace(&mut self.buf, Vec::with_capacity(CHUNK)));
        self.hand_on(Part::Data(chunk))
    }
}

impl Write for Pipe {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        let take = data.len().min(CHUNK - self.buf.len());
        self.buf.extend_from_slice(&data[..take]);
        if self.buf.len() >= CHUNK { self.send()?; }
        Ok(take)
    }
    fn flush(&mut self) -> io::Result<()> { self.send() }
}

/// Writes the archive. Returns only after everything was handed on; any error leaves the download unfinished.
fn write_zip(plan: Plan, out: Pipe) -> io::Result<()> {
    let mut zip = ZipWriter::new_stream(out);
    let plain = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    let mut used = HashSet::new();
    let mut left_out = plan.left_out;
    for entry in plan.entries {
        // The folders above may have changed since the list was made (a link put in their place).
        let still_inside = inside(&plan.root, &entry.path).is_ok();
        // Two names that read the same (not valid text) can't both be in one archive.
        if !used.insert(entry.name.clone()) {
            left_out.push(entry.name);
            continue;
        }
        let meta = std::fs::symlink_metadata(&entry.path).ok().filter(|m| still_inside && !m.file_type().is_symlink());
        let options = match meta.as_ref().and_then(|m| m.modified().ok()) {
            Some(t) => plain.last_modified_time(zip_time(t)),
            None => plain,
        };
        if entry.dir {
            zip.add_directory(entry.name, options).map_err(io::Error::other)?;
            continue;
        }
        let opened = meta.filter(|m| m.is_file()).and_then(|m| File::open(&entry.path).ok().map(|f| (f, m.len())));
        let Some((mut file, len)) = opened else {
            left_out.push(entry.name);
            continue;
        };
        zip.start_file(entry.name, options.large_file(len >= u64::from(u32::MAX - 1))).map_err(io::Error::other)?;
        let mut buf = vec![0u8; CHUNK];
        loop {
            let n = file.read(&mut buf)?;
            if n == 0 { break; }
            zip.write_all(&buf[..n])?;
        }
    }
    if !left_out.is_empty() {
        let mut name = NOTE.to_string();
        while used.contains(&name) { name.insert(0, '_'); }
        zip.start_file(name, plain).map_err(io::Error::other)?;
        writeln!(zip, "These couldn't be read and are not in this archive:")?;
        for item in left_out { writeln!(zip, "{item}")?; }
    }
    let mut pipe = zip.finish().map_err(io::Error::other)?.into_inner();
    pipe.flush()?;
    pipe.hand_on(Part::Done)
}

/// The response body: the archive as it is being made.
pub struct ZipBody {
    parts: mpsc::Receiver<Part>,
    done: bool,
}

impl hyper::body::Body for ZipBody {
    type Data = Bytes;
    type Error = io::Error;

    fn poll_frame(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, io::Error>>> {
        if self.done { return Poll::Ready(None); }
        match self.parts.poll_recv(cx) {
            Poll::Pending => Poll::Pending,
            Poll::Ready(Some(Part::Data(chunk))) => Poll::Ready(Some(Ok(Frame::data(chunk)))),
            Poll::Ready(Some(Part::Done)) => {
                self.done = true;
                Poll::Ready(None)
            }
            // The writer gave up without finishing: the connection is broken off, so the download shows as failed.
            Poll::Ready(None) => {
                self.done = true;
                Poll::Ready(Some(Err(io::Error::other("the archive couldn't be finished"))))
            }
        }
    }
}

/// Starts making the archive on its own thread. `turn` is held until it ends (finished, failed or abandoned).
pub fn stream(plan: Plan, turn: OwnedSemaphorePermit) -> ZipBody {
    let (out, parts) = mpsc::channel(QUEUED);
    let runtime = tokio::runtime::Handle::current();
    tokio::task::spawn_blocking(move || {
        let _turn = turn;
        // Nothing to report: the body notices that "done" never came.
        let _ = write_zip(plan, Pipe { out, buf: Vec::with_capacity(CHUNK), runtime, patience: STALLED });
    });
    ZipBody { parts, done: false }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_times_become_zip_times() {
        let t = zip_time(UNIX_EPOCH + std::time::Duration::from_secs(1_796_281_530)); // 2026-12-03 07:05:30 UTC
        assert_eq!((t.year(), t.month(), t.day(), t.hour(), t.minute(), t.second()), (2026, 12, 3, 7, 5, 30));
        assert_eq!(zip_time(UNIX_EPOCH).year(), DateTime::default().year());
    }

    /// Runs the writer to its end and returns the archive.
    async fn written(plan: Plan) -> Vec<u8> {
        use http_body_util::BodyExt as _;
        let turn = std::sync::Arc::new(tokio::sync::Semaphore::new(1)).try_acquire_owned().unwrap();
        stream(plan, turn).collect().await.unwrap().to_bytes().to_vec()
    }

    #[tokio::test]
    async fn a_folder_swapped_for_a_link_after_listing_gives_nothing_from_outside() {
        let base = std::env::temp_dir().join(format!("notiq-zip-swap-{}", std::process::id()));
        std::fs::remove_dir_all(&base).ok();
        std::fs::create_dir_all(base.join("share").join("folder")).unwrap();
        std::fs::create_dir_all(base.join("private")).unwrap();
        std::fs::write(base.join("share").join("folder").join("f.txt"), "shared").unwrap();
        std::fs::write(base.join("private").join("f.txt"), "SECRET-outside").unwrap();
        let root = std::fs::canonicalize(base.join("share")).unwrap();
        let plan = plan(&root, &[], "zip=1&n=folder", |s| Some(s.to_string()), |_| true).unwrap();
        std::fs::remove_dir_all(root.join("folder")).unwrap();
        #[cfg(windows)]
        assert!(std::process::Command::new("cmd").args(["/C", "mklink", "/J"]).arg(root.join("folder")).arg(base.join("private")).output().unwrap().status.success());
        #[cfg(unix)]
        std::os::unix::fs::symlink(base.join("private"), root.join("folder")).unwrap();
        let bytes = written(plan).await;
        assert!(!bytes.windows(14).any(|w| w == b"SECRET-outside"));
        assert!(bytes.windows(NOTE.len()).any(|w| w == NOTE.as_bytes()), "and the note says it was left out");
        #[cfg(windows)]
        std::fs::remove_dir(root.join("folder")).ok();
        std::fs::remove_dir_all(&base).ok();
    }

    #[tokio::test]
    async fn a_download_nobody_reads_is_given_up() {
        let (out, _unread) = mpsc::channel(1);
        let runtime = tokio::runtime::Handle::current();
        let failed = tokio::task::spawn_blocking(move || {
            let pipe = Pipe { out, buf: Vec::new(), runtime, patience: Duration::from_millis(50) };
            pipe.hand_on(Part::Done)?; // fills the queue
            pipe.hand_on(Part::Done)
        })
        .await
        .unwrap();
        assert_eq!(failed.unwrap_err().kind(), io::ErrorKind::TimedOut);
    }

    #[test]
    fn a_writer_that_gives_up_ends_the_download_with_an_error() {
        use hyper::body::Body as _;
        let (out, parts) = mpsc::channel(1);
        drop(out);
        let mut body = ZipBody { parts, done: false };
        let mut cx = Context::from_waker(std::task::Waker::noop());
        assert!(matches!(Pin::new(&mut body).poll_frame(&mut cx), Poll::Ready(Some(Err(_)))));
    }
}
