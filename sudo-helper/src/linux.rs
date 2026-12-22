//! The real machine behind [`crate::daemon::System`], and what the two programs need of Linux.

use std::io::Read;
use std::os::fd::AsRawFd;
use std::os::unix::fs::{FileTypeExt, MetadataExt, PermissionsExt};
use std::os::unix::net::UnixStream;
use std::os::unix::process::{CommandExt, ExitStatusExt};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use ed25519_dalek::VerifyingKey;

use crate::checks::others_can_change;
use crate::daemon::System;
use crate::protocol::ToClient;
use crate::request::Request;

pub const SOCKET: &str = "/run/notiq/sudo.sock";
pub const CONFIG: &str = "/etc/notiq";
/// Where a bare command name is looked for, and the PATH the command gets.
const PATH: &str = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

/// Refuses a path that exists when it, or a folder or link on the way to it, could be changed by someone else.
fn roots_own(path: &Path) -> Result<(), String> {
    let real = path
        .canonicalize()
        .map_err(|e| format!("{}: {e}", path.display()))?;
    // Both ways there: a link in a shared folder could be pointed elsewhere later.
    for way in [path, real.as_path()] {
        let mut here = PathBuf::new();
        for part in way.components() {
            here.push(part);
            if matches!(part, Component::ParentDir) {
                return Err(format!("{}: has \"..\" in it", way.display()));
            }
            let link = here
                .symlink_metadata()
                .map_err(|e| format!("{}: {e}", here.display()))?;
            // A link's own mode says nothing; who may replace it is its folder's business.
            if link.file_type().is_symlink() {
                if link.uid() != 0 {
                    return Err(format!(
                        "{} is a link another user can change",
                        here.display()
                    ));
                }
                continue;
            }
            if others_can_change(link.uid(), link.mode(), link.is_dir()) {
                return Err(format!(
                    "{} can be changed by a user other than root",
                    here.display()
                ));
            }
        }
    }
    Ok(())
}

fn resolve(cwd: &Path, program: &str) -> Result<PathBuf, String> {
    let runnable = |p: &Path| {
        p.metadata()
            .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
    };
    let found = if program.contains('/') {
        Some(cwd.join(program)).filter(|p| runnable(p))
    } else {
        PATH.split(':')
            .map(|dir| Path::new(dir).join(program))
            .find(|p| runnable(p))
    };
    found.ok_or_else(|| format!("no program called {program}"))
}

/// Refuses a folder someone else could swap for another, say by putting a link in its place. What is inside may
/// be theirs.
fn stays_put(folder: &Path) -> Result<(), String> {
    let real = folder
        .canonicalize()
        .map_err(|e| format!("{}: {e}", folder.display()))?;
    for way in [folder, real.as_path()] {
        let Some(parent) = way.parent() else { continue };
        roots_own(parent)?;
        let open = parent.metadata().is_ok_and(|m| m.mode() & 0o022 != 0);
        // In a shared folder such as /tmp, an owner can still rename their own.
        if open && way.symlink_metadata().is_ok_and(|m| m.uid() != 0) {
            return Err(format!("{} can be swapped by another user", way.display()));
        }
    }
    Ok(())
}

/// The folder a command runs in: only root may add, remove or rename anything in it or on the way to it, so a name
/// that means nothing now can't mean something by the time it runs.
fn check_folder(cwd: &Path) -> Result<(), String> {
    let why = |e: String| {
        format!("{e}. Run it from a folder only root can change, with full paths: cd / && notiq-run …")
    };
    if !cwd.is_absolute() || !cwd.is_dir() {
        return Err("the folder isn't there".into());
    }
    if cwd.canonicalize().map_err(|e| why(e.to_string()))? != cwd {
        return Err(why(format!("{} goes through a link", cwd.display())));
    }
    roots_own(cwd).map_err(why)?;
    match cwd.metadata() {
        Ok(m) if m.mode() & 0o022 == 0 => Ok(()),
        _ => Err(why(format!("others can put files in {}", cwd.display()))),
    }
}

/// Everything in an argument that a program could take for a path: the argument, the value after `=` or glued to
/// an option, and each word of a script handed to a shell.
fn paths_in(arg: &str) -> Vec<&str> {
    let mut found = vec![arg];
    if let Some((_, value)) = arg.split_once('=') {
        found.push(value);
    }
    // Glued to an option, as in -fhome/a/file: where the path starts isn't knowable, so every start is tried.
    if arg.starts_with('-') {
        let starts = arg.char_indices().skip(1).take(256).map(|(at, _)| &arg[at..]);
        found.extend(starts.filter(|rest| rest.contains('/')));
    }
    let words = arg.split(|c: char| c.is_whitespace() || ";&|<>()'\"`$={}".contains(c));
    found.extend(words.filter(|w| w.contains('/') && *w != arg));
    found
}

/// A file has to be out of everyone else's reach, a folder must not be swappable, and a path that isn't there yet
/// must be one nobody else can create. Not seen: files the program opens by itself, such as a Makefile in a folder.
fn check_path(cwd: &Path, value: &str) -> Result<(), String> {
    if value.is_empty() || value.len() > 4096 {
        return Ok(());
    }
    let path = cwd.join(value);
    match path.metadata() {
        Ok(m) if m.is_dir() => stays_put(&path),
        // /dev/null and its like.
        Ok(m) if m.file_type().is_char_device() && path.starts_with("/dev") => stays_put(&path),
        // Files, and also pipes and the rest: what comes out of them must be root's choice.
        Ok(_) => roots_own(&path),
        // A link to nothing: whoever can create its target decides what it means.
        Err(_) if path.symlink_metadata().is_ok() => roots_own(&path),
        // Not there (yet). A bare name is in the folder the command runs in, which only root can add to.
        Err(_) if value.contains('/') => {
            let Some(folder) = path.ancestors().skip(1).find(|p| p.is_dir()) else {
                return Ok(());
            };
            roots_own(folder)?;
            match folder.metadata() {
                Ok(m) if m.mode() & 0o022 != 0 => Err(format!(
                    "{value} isn't there yet, and others could create it"
                )),
                _ => Ok(()),
            }
        }
        Err(_) => Ok(()),
    }
}

pub struct Machine;

impl System for Machine {
    fn now(&self) -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_secs())
    }

    fn nonce(&self) -> Result<[u8; 32], String> {
        let mut nonce = [0; 32];
        std::fs::File::open("/dev/urandom")
            .and_then(|mut f| f.read_exact(&mut nonce))
            .map_err(|e| format!("no random numbers: {e}"))?;
        Ok(nonce)
    }

    fn prepare(&self, cwd: &str, mut argv: Vec<String>) -> Result<Vec<String>, String> {
        let cwd = Path::new(cwd);
        check_folder(cwd)?;
        let program = resolve(cwd, argv.first().ok_or("no command")?)?;
        roots_own(&program)?;
        for value in argv[1..].iter().flat_map(|a| paths_in(a)) {
            check_path(cwd, value)?;
        }
        argv[0] = program
            .to_str()
            .ok_or("a path that isn't text")?
            .to_string();
        Ok(argv)
    }

    fn run(
        &self,
        request: &Request,
        output: &mut dyn FnMut(ToClient) -> bool,
    ) -> Result<i32, String> {
        // Looked at again: a file may have appeared or changed while the person was deciding.
        if self.prepare(&request.cwd, request.argv.clone())? != request.argv {
            return Err("the command no longer means what was approved".into());
        }
        let mut child = Command::new(&request.argv[0])
            .args(&request.argv[1..])
            .current_dir(&request.cwd)
            .env_clear()
            .envs([
                ("PATH", PATH),
                ("HOME", "/root"),
                ("USER", "root"),
                ("LOGNAME", "root"),
                ("LANG", "C.UTF-8"),
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            // Its own group: a signal to the helper's group doesn't stop it half way.
            .process_group(0)
            .spawn()
            .map_err(|e| format!("couldn't start it: {e}"))?;

        let (parts, received) = mpsc::sync_channel::<ToClient>(16);
        fn pump(
            mut from: impl Read + Send + 'static,
            to: mpsc::SyncSender<ToClient>,
            wrap: fn(Vec<u8>) -> ToClient,
        ) {
            std::thread::spawn(move || {
                let mut buffer = [0; 4096];
                while let Ok(n @ 1..) = from.read(&mut buffer) {
                    if to.send(wrap(buffer[..n].to_vec())).is_err() {
                        break;
                    }
                }
            });
        }
        if let Some(out) = child.stdout.take() {
            pump(out, parts.clone(), |data| ToClient::Out { data });
        }
        if let Some(err) = child.stderr.take() {
            pump(err, parts.clone(), |data| ToClient::Err { data });
        }
        drop(parts);

        // Once approved it runs to the end, listened to or not.
        let mut listening = true;
        let mut ended = None;
        loop {
            match received.recv_timeout(Duration::from_millis(500)) {
                Ok(part) => listening = listening && output(part),
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
                // A service it started may hold the pipes open for good: one quiet moment after the end is enough.
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    if ended.is_some() {
                        break;
                    }
                }
            }
            if ended.is_none() {
                ended = child.try_wait().map_err(|e| e.to_string())?;
            }
        }
        let status = match ended {
            Some(status) => status,
            None => child.wait().map_err(|e| e.to_string())?,
        };
        Ok(status
            .code()
            .unwrap_or_else(|| 128 + status.signal().unwrap_or(0)))
    }

    fn user_name(&self, uid: u32) -> String {
        // SAFETY: the buffers outlive the call, and the name is copied out before they go.
        unsafe {
            let mut entry: libc::passwd = std::mem::zeroed();
            let mut found = std::ptr::null_mut();
            let mut buffer = [0 as libc::c_char; 4096];
            if libc::getpwuid_r(uid, &mut entry, buffer.as_mut_ptr(), buffer.len(), &mut found) != 0 || found.is_null() {
                return String::new();
            }
            std::ffi::CStr::from_ptr(entry.pw_name).to_string_lossy().into_owned()
        }
    }

    fn log(&self, line: &str) {
        // Under systemd this goes to the journal.
        eprintln!("{line}");
    }
}

/// The user at the other end of the socket, as the kernel knows it.
pub fn peer_uid(stream: &UnixStream) -> std::io::Result<u32> {
    let mut who = libc::ucred {
        pid: 0,
        uid: u32::MAX,
        gid: 0,
    };
    let mut size = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
    // SAFETY: the socket is open and `who` has the size given.
    let failed = unsafe {
        libc::getsockopt(
            stream.as_raw_fd(),
            libc::SOL_SOCKET,
            libc::SO_PEERCRED,
            (&raw mut who).cast(),
            &raw mut size,
        )
    };
    if failed == 0 {
        Ok(who.uid)
    } else {
        Err(std::io::Error::last_os_error())
    }
}

fn hex_key(line: &str) -> Option<VerifyingKey> {
    if line.len() != 64 || !line.is_ascii() {
        return None;
    }
    let mut bytes = [0; 32];
    for (i, byte) in bytes.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&line[i * 2..i * 2 + 2], 16).ok()?;
    }
    VerifyingKey::from_bytes(&bytes).ok()
}

/// The server's id and who may approve, from files only root can write.
pub fn load_config(dir: &Path) -> Result<(String, Vec<VerifyingKey>), String> {
    let read = |name: &str| {
        let path = dir.join(name);
        roots_own(&path)?;
        std::fs::read_to_string(&path).map_err(|e| format!("{}: {e}", path.display()))
    };
    let server_id = read("server_id")?.trim().to_string();
    let approvers = read("approvers")?
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .map(|l| hex_key(l).ok_or_else(|| "a line in approvers isn't a key".to_string()))
        .collect::<Result<Vec<_>, _>>()?;
    if server_id.is_empty() || approvers.is_empty() {
        return Err("no server id or no approver".into());
    }
    Ok((server_id, approvers))
}
