//! Reading and saving a file that needs administrator (root) rights, without running Notiq as administrator.
//!
//! One helper process per file: `notiq elevated-file …`, started through UAC (Windows) or `pkexec` (Linux). It can
//! only read and write the one file named when it started, it serves only the Notiq that started it, and it exits
//! when that Notiq closes the connection. So the person is asked once per file per app session.
//!
//! Windows: the app owns a named pipe and accepts only the process it started; the helper checks that the pipe's
//! owner is that same Notiq program. Linux: the helper talks over stdin/stdout, which only the app holds.
//! Neither side relies on a secret on the command line.

use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::io::{ErrorKind, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager, State, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

const MODE_ARG: &str = "elevated-file";
const MAX_LEN: u32 = 20 * 1024 * 1024;
const OP_READ: u8 = b'R';
const OP_WRITE: u8 = b'W';
const OK: u8 = 0;
const FAILED: u8 = 1;

// ---- helper process (runs as administrator) --------------------------------

/// `<exe> elevated-file <pipe> <app pid> <path>` (on Linux the first two are `-`).
pub fn wanted(args: &[String]) -> Option<(&str, &str, &str)> {
    match args {
        [_, mode, pipe, pid, path] if mode == MODE_ARG => Some((pipe, pid, path)),
        _ => None,
    }
}

pub fn run_helper((pipe, pid, path): (&str, &str, &str)) -> i32 {
    match helper(pipe, pid, Path::new(path)) {
        Ok(()) => 0,
        Err(_) => 1,
    }
}

#[cfg(windows)]
fn helper(pipe: &str, pid: &str, path: &Path) -> std::io::Result<()> {
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::System::Pipes::GetNamedPipeServerProcessId;

    let refuse = || std::io::Error::from(ErrorKind::PermissionDenied);
    let app: u32 = pid.parse().map_err(|_| refuse())?;
    if !pipe.starts_with(r"\\.\pipe\notiq-elevated-") {
        return Err(refuse());
    }
    // SECURITY_IDENTIFICATION: the pipe's owner may not act as this administrator process.
    let stream = OpenOptions::new().read(true).write(true).security_qos_flags(0x0001_0000).open(pipe)?;
    let mut server = 0u32;
    // SAFETY: the handle is open and `server` is a valid out pointer.
    let ok = unsafe { GetNamedPipeServerProcessId(stream.as_raw_handle() as _, &mut server) };
    if ok == 0 || server != app || !same_program(app) {
        return Err(refuse());
    }
    serve(path, &mut &stream, &mut &stream)
}

/// Whether process `pid` is this same program file.
#[cfg(windows)]
fn same_program(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION};

    // SAFETY: the handle is checked and closed; the buffer holds `len` UTF-16 units.
    let theirs = unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            return false;
        }
        let mut name = vec![0u16; 32 * 1024];
        let mut len = name.len() as u32;
        let ok = QueryFullProcessImageNameW(process, 0, name.as_mut_ptr(), &mut len);
        CloseHandle(process);
        if ok == 0 {
            return false;
        }
        String::from_utf16_lossy(&name[..len as usize])
    };
    let mine = std::env::current_exe().and_then(std::fs::canonicalize);
    let theirs = std::fs::canonicalize(theirs);
    matches!((mine, theirs), (Ok(a), Ok(b)) if a == b)
}

#[cfg(not(windows))]
fn helper(_pipe: &str, _pid: &str, path: &Path) -> std::io::Result<()> {
    serve(path, &mut std::io::stdin().lock(), &mut std::io::stdout().lock())
}

fn send(to: &mut impl Write, status: u8, body: &[u8]) -> std::io::Result<()> {
    to.write_all(&[status])?;
    to.write_all(&(body.len() as u32).to_le_bytes())?;
    to.write_all(body)?;
    to.flush()
}

/// Says it is ready, then answers requests for `path` until the app goes away.
fn serve(path: &Path, from: &mut impl Read, to: &mut impl Write) -> std::io::Result<()> {
    let links = File::open(path).ok().and_then(|f| link_count(&f).ok()).unwrap_or(1);
    send(to, OK, &[])?;
    loop {
        let mut head = [0u8; 5];
        match from.read_exact(&mut head) {
            Ok(()) => {}
            Err(e) if matches!(e.kind(), ErrorKind::UnexpectedEof | ErrorKind::BrokenPipe) => return Ok(()),
            Err(e) => return Err(e),
        }
        let len = u32::from_le_bytes([head[1], head[2], head[3], head[4]]);
        if len > MAX_LEN {
            return Err(ErrorKind::InvalidData.into());
        }
        let mut body = vec![0u8; len as usize];
        from.read_exact(&mut body)?;
        let done = match head[0] {
            OP_READ => read_it(path, links),
            OP_WRITE => write_it(path, links, &body).map(|()| Vec::new()),
            _ => return Err(ErrorKind::InvalidData.into()),
        };
        match done {
            Ok(bytes) => send(to, OK, &bytes)?,
            Err(e) => send(to, FAILED, e.to_string().as_bytes())?,
        }
    }
}

#[cfg(windows)]
fn link_count(file: &File) -> std::io::Result<u64> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION};
    // SAFETY: the handle is open and `info` is a valid out pointer.
    unsafe {
        let mut info: BY_HANDLE_FILE_INFORMATION = std::mem::zeroed();
        if GetFileInformationByHandle(file.as_raw_handle() as _, &mut info) == 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok(u64::from(info.nNumberOfLinks))
    }
}

#[cfg(unix)]
fn link_count(file: &File) -> std::io::Result<u64> {
    use std::os::unix::fs::MetadataExt;
    Ok(file.metadata()?.nlink())
}

/// Where the open file really is, after every link and junction.
#[cfg(windows)]
fn real_path(file: &File) -> std::io::Result<PathBuf> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::GetFinalPathNameByHandleW;
    let mut name = vec![0u16; 32 * 1024];
    // SAFETY: the handle is open and the buffer holds `name.len()` units.
    let len = unsafe { GetFinalPathNameByHandleW(file.as_raw_handle() as _, name.as_mut_ptr(), name.len() as u32, 0) } as usize;
    if len == 0 || len > name.len() {
        return Err(std::io::Error::last_os_error());
    }
    Ok(plain(&PathBuf::from(String::from_utf16_lossy(&name[..len]))))
}

#[cfg(unix)]
fn real_path(file: &File) -> std::io::Result<PathBuf> {
    use std::os::fd::AsRawFd;
    std::fs::read_link(format!("/proc/self/fd/{}", file.as_raw_fd()))
}

/// Without Windows' `\\?\` prefix.
fn plain(path: &Path) -> PathBuf {
    match path.to_str().and_then(|s| s.strip_prefix(r"\\?\")) {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => PathBuf::from(rest),
        _ => path.to_path_buf(),
    }
}

/// The file that was approved, and nothing that has since been put in its place.
fn check(file: &File, path: &Path, links: u64) -> std::io::Result<()> {
    let real = real_path(file)?;
    let same = if cfg!(windows) {
        real.to_string_lossy().to_lowercase() == path.to_string_lossy().to_lowercase()
    } else {
        real == path
    };
    if !same || !file.metadata()?.is_file() || link_count(file)? > links {
        return Err(std::io::Error::other("This path now leads to another file, so Notiq left it alone."));
    }
    Ok(())
}

fn read_it(path: &Path, links: u64) -> std::io::Result<Vec<u8>> {
    let file = File::open(path)?;
    check(&file, path, links)?;
    let mut bytes = Vec::new();
    file.take(u64::from(MAX_LEN) + 1).read_to_end(&mut bytes)?;
    if bytes.len() > MAX_LEN as usize {
        return Err(std::io::Error::other("The file is larger than 20 MB."));
    }
    Ok(bytes)
}

/// Writes in place, so the file keeps its owner and permissions.
fn write_it(path: &Path, links: u64, bytes: &[u8]) -> std::io::Result<()> {
    let mut made = false;
    let mut file = match OpenOptions::new().write(true).open(path) {
        Err(e) if e.kind() == ErrorKind::NotFound => {
            made = true;
            OpenOptions::new().write(true).create_new(true).open(path)?
        }
        other => other?,
    };
    if let Err(e) = check(&file, path, links) {
        // A folder swapped for a junction must not leave an empty file behind somewhere else.
        if made {
            drop(file);
            let _ = std::fs::remove_file(path);
        }
        return Err(e);
    }
    file.set_len(0)?;
    file.seek(SeekFrom::Start(0))?;
    file.write_all(bytes)?;
    file.sync_all()
}

// ---- the app's side ---------------------------------------------------------

trait Stream: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Stream for T {}

/// The helpers that are running, by the path the app asked for.
#[derive(Default)]
pub struct ElevatedState(tokio::sync::Mutex<HashMap<String, Box<dyn Stream>>>);

const GONE: &str = "Administrator access to this file ended. Try again to allow it.";

async fn answer(stream: &mut (impl AsyncRead + Unpin + ?Sized)) -> std::io::Result<Result<Vec<u8>, String>> {
    let status = stream.read_u8().await?;
    let len = stream.read_u32_le().await?;
    if len > MAX_LEN {
        return Err(ErrorKind::InvalidData.into());
    }
    let mut body = vec![0u8; len as usize];
    stream.read_exact(&mut body).await?;
    Ok(match status {
        OK => Ok(body),
        _ => Err(String::from_utf8_lossy(&body).into_owned()),
    })
}

async fn ask(state: &ElevatedState, path: &str, op: u8, body: &[u8]) -> Result<Vec<u8>, String> {
    if body.len() > MAX_LEN as usize {
        return Err("The file is larger than 20 MB.".into());
    }
    let mut helpers = state.0.lock().await;
    let stream = helpers.get_mut(path).ok_or(GONE)?;
    let exchange = async {
        stream.write_u8(op).await?;
        stream.write_u32_le(body.len() as u32).await?;
        stream.write_all(body).await?;
        stream.flush().await?;
        answer(stream).await
    };
    match exchange.await {
        Ok(done) => done,
        Err(_) => {
            helpers.remove(path);
            Err(GONE.into())
        }
    }
}

/// The full local path a helper is allowed to touch, with links already followed.
fn target(path: &str) -> Result<PathBuf, String> {
    const REFUSED: &str = "Administrator access works only for files on this computer.";
    let path = Path::new(path);
    if !path.is_absolute() {
        return Err(REFUSED.into());
    }
    let full = std::fs::canonicalize(path).or_else(|_| {
        // A new file, or one whose folder can't be listed.
        match (path.parent().map(std::fs::canonicalize), path.file_name()) {
            (Some(Ok(dir)), Some(name)) => Ok(dir.join(name)),
            _ => std::path::absolute(path),
        }
    });
    let full = plain(&full.map_err(|e| e.to_string())?);
    let text = full.to_str().ok_or(REFUSED)?;
    let network = cfg!(windows) && text.starts_with(r"\\");
    if network || text.chars().any(|c| c == '"' || c.is_control()) {
        return Err(REFUSED.into());
    }
    Ok(full)
}

/// Starts the helper and waits until it is ready. `Ok(None)`: the person closed the system's prompt.
#[cfg(windows)]
async fn start(path: &Path) -> Result<Option<Box<dyn Stream>>, String> {
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::io::AsRawHandle;
    use tokio::net::windows::named_pipe::ServerOptions;
    use windows_sys::Win32::Foundation::{CloseHandle, ERROR_CANCELLED};
    use windows_sys::Win32::System::Pipes::GetNamedPipeClientProcessId;
    use windows_sys::Win32::System::Threading::GetProcessId;
    use windows_sys::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW};

    let name = format!(r"\\.\pipe\notiq-elevated-{:032x}", rand::random::<u128>());
    let mut server = ServerOptions::new().first_pipe_instance(true).max_instances(1).create(&name).map_err(|e| e.to_string())?;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let args = format!("{MODE_ARG} \"{name}\" {} \"{}\"", std::process::id(), path.display());

    // The UAC prompt blocks, so it is shown from a blocking thread.
    let launched = tokio::task::spawn_blocking(move || {
        let wide = |s: &std::ffi::OsStr| s.encode_wide().chain(Some(0)).collect::<Vec<u16>>();
        let (verb, file, params) = (wide("runas".as_ref()), wide(exe.as_os_str()), wide(args.as_ref()));
        // SAFETY: the struct is zeroed apart from fields set here; the strings outlive the call.
        unsafe {
            let mut info: SHELLEXECUTEINFOW = std::mem::zeroed();
            info.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
            info.fMask = SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC;
            info.lpVerb = verb.as_ptr();
            info.lpFile = file.as_ptr();
            info.lpParameters = params.as_ptr();
            info.nShow = 0; // SW_HIDE
            if ShellExecuteExW(&mut info) == 0 {
                return Err(std::io::Error::last_os_error());
            }
            let pid = GetProcessId(info.hProcess);
            CloseHandle(info.hProcess);
            Ok(pid)
        }
    })
    .await
    .map_err(|e| e.to_string())?;
    let pid = match launched {
        Ok(pid) => pid,
        Err(e) if e.raw_os_error() == Some(ERROR_CANCELLED as i32) => return Ok(None),
        Err(e) => return Err(format!("Windows couldn't start the administrator helper: {e}")),
    };

    let wait = std::time::Duration::from_secs(30);
    let failed = || "The administrator helper didn't start.".to_string();
    tokio::time::timeout(wait, server.connect()).await.map_err(|_| failed())?.map_err(|_| failed())?;
    let mut client = 0u32;
    // SAFETY: the handle is open and `client` is a valid out pointer.
    let ok = unsafe { GetNamedPipeClientProcessId(server.as_raw_handle() as _, &mut client) };
    if ok == 0 || client != pid {
        return Err(failed());
    }
    tokio::time::timeout(wait, answer(&mut server)).await.map_err(|_| failed())?.map_err(|_| failed())??;
    Ok(Some(Box::new(server)))
}

#[cfg(not(windows))]
async fn start(path: &Path) -> Result<Option<Box<dyn Stream>>, String> {
    use std::process::Stdio;
    // An AppImage's own program file is in a mount that root can't read: start the AppImage itself.
    let exe = match std::env::var_os("APPIMAGE") {
        Some(image) => PathBuf::from(image),
        None => std::env::current_exe().map_err(|e| e.to_string())?,
    };
    let mut child = tokio::process::Command::new("pkexec")
        .arg(exe)
        .args([MODE_ARG, "-", "-"])
        .arg(path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Couldn't start pkexec, which asks for the administrator password: {e}"))?;
    let (Some(input), Some(output)) = (child.stdin.take(), child.stdout.take()) else {
        return Err("The administrator helper didn't start.".into());
    };
    let mut stream = tokio::io::join(output, input);
    // As long as the password prompt may stay open.
    let ready = tokio::time::timeout(std::time::Duration::from_secs(180), answer(&mut stream)).await;
    match ready {
        Ok(Ok(done)) => {
            done?;
            tokio::spawn(async move { child.wait().await });
            Ok(Some(Box::new(stream)))
        }
        _ => {
            drop(stream);
            // 126: the prompt was dismissed; 127: not allowed.
            match child.wait().await.ok().and_then(|s| s.code()) {
                Some(126 | 127) => Ok(None),
                _ => Err("The administrator helper didn't start.".into()),
            }
        }
    }
}

// ---- commands ---------------------------------------------------------------

fn from_main(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("Not allowed from this window.".into())
    }
}

/// True when this file can't be read (or written) only because it needs more rights.
#[tauri::command(async)]
pub fn elevated_needed(path: String, write: bool, window: WebviewWindow) -> Result<bool, String> {
    from_main(&window)?;
    Ok(needs_rights(Path::new(&path), write))
}

fn needs_rights(path: &Path, write: bool) -> bool {
    let meta = std::fs::metadata(path);
    // The read-only mark stops an administrator too: asking would not help.
    if write && meta.as_ref().is_ok_and(|m| cfg!(windows) && m.permissions().readonly()) {
        return false;
    }
    let tried = match &meta {
        Ok(m) if m.is_dir() => return false,
        Err(e) if write && e.kind() == ErrorKind::NotFound => {
            let Some(dir) = path.parent() else { return false };
            let probe = dir.join(format!(".notiq-probe-{:016x}", rand::random::<u64>()));
            let made = OpenOptions::new().write(true).create_new(true).open(&probe).map(drop);
            let _ = std::fs::remove_file(&probe);
            made
        }
        _ => OpenOptions::new().read(!write).write(write).open(path).map(drop),
    };
    matches!(tried, Err(e) if e.kind() == ErrorKind::PermissionDenied)
}

/// Asks the person (here, not in the page, so the page can't skip or reword it), then the system. False: refused.
#[tauri::command]
pub async fn elevated_grant(path: String, window: WebviewWindow, app: AppHandle, state: State<'_, ElevatedState>) -> Result<bool, String> {
    from_main(&window)?;
    if state.0.lock().await.contains_key(&path) {
        return Ok(true);
    }
    let full = target(&path)?;
    let text = format!(
        "This file needs administrator access:\n\n{}\n\nAllow Notiq to read and save this one file until you close Notiq?",
        full.display()
    );
    let handle = app.clone();
    let parent = window.clone();
    let allowed = tokio::task::spawn_blocking(move || {
        handle
            .dialog()
            .message(text)
            .title("Administrator access")
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom("Allow".into(), "Cancel".into()))
            .parent(&parent)
            .blocking_show()
    })
    .await
    .map_err(|e| e.to_string())?;
    if !allowed {
        return Ok(false);
    }
    let Some(stream) = start(&full).await? else { return Ok(false) };
    app.state::<ElevatedState>().0.lock().await.insert(path, stream);
    Ok(true)
}

#[tauri::command]
pub async fn elevated_read(path: String, window: WebviewWindow, state: State<'_, ElevatedState>) -> Result<tauri::ipc::Response, String> {
    from_main(&window)?;
    ask(&state, &path, OP_READ, &[]).await.map(tauri::ipc::Response::new)
}

#[tauri::command]
pub async fn elevated_write(path: String, content: String, window: WebviewWindow, state: State<'_, ElevatedState>) -> Result<(), String> {
    from_main(&window)?;
    ask(&state, &path, OP_WRITE, content.as_bytes()).await.map(drop)
}

/// Closing the connection ends the helper.
#[tauri::command]
pub async fn elevated_revoke(path: String, window: WebviewWindow, state: State<'_, ElevatedState>) -> Result<(), String> {
    from_main(&window)?;
    state.0.lock().await.remove(&path);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("notiq-elevated-{:016x}", rand::random::<u64>()));
        std::fs::create_dir_all(&dir).unwrap();
        target(dir.join(name).to_str().unwrap()).unwrap()
    }

    fn request(op: u8, body: &[u8]) -> Vec<u8> {
        let mut bytes = vec![op];
        bytes.extend((body.len() as u32).to_le_bytes());
        bytes.extend(body);
        bytes
    }

    fn replies(mut out: &[u8]) -> Vec<(u8, Vec<u8>)> {
        let mut all = Vec::new();
        while !out.is_empty() {
            let len = u32::from_le_bytes(out[1..5].try_into().unwrap()) as usize;
            all.push((out[0], out[5..5 + len].to_vec()));
            out = &out[5 + len..];
        }
        all
    }

    #[test]
    fn only_the_exact_form_is_the_helper() {
        let args = |a: &[&str]| a.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert!(wanted(&args(&["notiq", MODE_ARG, "-", "-", "/etc/hosts"])).is_some());
        assert!(wanted(&args(&["notiq", MODE_ARG, "-", "-"])).is_none());
        assert!(wanted(&args(&["notiq", "elevated-file.md"])).is_none());
    }

    #[test]
    fn writes_and_reads_its_one_file() {
        let path = temp("hosts");
        std::fs::write(&path, "a long first version").unwrap();
        let mut input = request(OP_WRITE, b"short");
        input.extend(request(OP_READ, b""));
        let mut out = Vec::new();
        serve(&path, &mut input.as_slice(), &mut out).unwrap();
        assert_eq!(replies(&out), vec![(OK, vec![]), (OK, vec![]), (OK, b"short".to_vec())]);
        assert_eq!(std::fs::read(&path).unwrap(), b"short");
    }

    #[test]
    fn leaves_alone_a_file_that_gained_a_second_name() {
        let path = temp("hosts");
        let other = path.with_file_name("other");
        std::fs::write(&other, "keep").unwrap();
        std::fs::write(&path, "mine").unwrap();
        let links = link_count(&File::open(&path).unwrap()).unwrap();
        std::fs::remove_file(&path).unwrap();
        std::fs::hard_link(&other, &path).unwrap();
        assert!(write_it(&path, links, b"changed").is_err());
        assert_eq!(std::fs::read(&other).unwrap(), b"keep");
    }

    #[cfg(windows)]
    #[test]
    fn leaves_alone_what_a_junction_points_at() {
        let real = temp("hosts");
        std::fs::write(&real, "keep").unwrap();
        let link = temp("unused").with_file_name("link");
        let out = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&link)
            .arg(real.parent().unwrap())
            .output()
            .unwrap();
        assert!(out.status.success());
        assert!(write_it(&link.join("hosts"), 1, b"changed").is_err());
        assert_eq!(std::fs::read(&real).unwrap(), b"keep");
    }

    #[test]
    fn asks_only_when_rights_are_the_problem() {
        let path = temp("plain");
        assert!(!needs_rights(&path, true), "a new file in my own folder");
        std::fs::write(&path, "x").unwrap();
        assert!(!needs_rights(&path, false));
        assert!(!needs_rights(&path, true));
        assert!(target("relative.txt").is_err());
    }
}
