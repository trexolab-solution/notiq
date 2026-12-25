//! The real machine behind [`crate::daemon::System`], and what the two programs need of Linux.

use std::io::{Read, Write};
use std::os::fd::AsRawFd;
use std::os::unix::fs::{DirBuilderExt, FileTypeExt, MetadataExt, OpenOptionsExt, PermissionsExt};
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
use crate::request::{Request, Script, MAX_SCRIPT};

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
        // Only these: a terminal under /dev is a character device too, and its owner types what is read from it.
        Ok(m) if m.file_type().is_char_device() && HARMLESS.iter().any(|d| path.canonicalize().is_ok_and(|p| p == Path::new(d))) => stays_put(&path),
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

const HARMLESS: [&str; 4] = ["/dev/null", "/dev/zero", "/dev/random", "/dev/urandom"];

/// A program's name without its version, the shells counted as one.
fn family(program: &Path) -> &str {
    let name = program.file_name().and_then(|n| n.to_str()).unwrap_or_default();
    match name.trim_end_matches(|c: char| c.is_ascii_digit() || c == '.') {
        "sh" | "bash" | "dash" | "zsh" | "ksh" => "sh",
        other => other,
    }
}

/// Refuses text an interpreter could read differently from how it is shown: Python (and others) decode a file by the
/// encoding its first lines name, and a lone carriage return ends a line for some of them.
fn reads_as_shown(text: &str) -> Result<(), &'static str> {
    // Some skip the mark and still read the #! line behind it.
    if text.starts_with('\u{feff}') {
        return Err("starts with a byte order mark");
    }
    if text.replace("\r\n", "\n").contains('\r') {
        return Err("has a carriage return inside a line");
    }
    // Perl also finds a #! line behind spaces or a colon.
    if text.split('\n').next().and_then(|first| first.find("#!")).is_some_and(|at| at > 0) {
        return Err("has #! somewhere other than the very start of its first line");
    }
    for line in text.split('\n').take(2) {
        let line = line.trim_start();
        let Some(at) = line.find("coding").filter(|_| line.starts_with('#')) else { continue };
        for (at, _) in line[at..].match_indices("coding").map(|(i, w)| (i + at, w)) {
            let Some(value) = line[at + 6..].strip_prefix([':', '=']) else { continue };
            let name: String = value.trim_start().chars().take_while(|c| c.is_ascii_alphanumeric() || "-_.".contains(*c)).collect();
            if !matches!(name.to_ascii_lowercase().as_str(), "utf-8" | "utf8") {
                return Err("names an encoding other than UTF-8");
            }
        }
    }
    Ok(())
}

/// Where the copies of scripts live while they run. Each in a folder of its own that only root can enter.
const COPIES: &str = "/run/notiq";

/// Programs whose first argument, when it isn't an option, is the script they run.
fn is_interpreter(program: &Path) -> bool {
    let name = program.file_name().and_then(|n| n.to_str()).unwrap_or_default();
    let name = name.trim_end_matches(|c: char| c.is_ascii_digit() || c == '.');
    matches!(name, "sh" | "bash" | "dash" | "zsh" | "ksh" | "python" | "perl" | "ruby" | "node")
}

/// The text of a script the requester owns, so can read anyway: what goes into the request is seen by whoever
/// relays it, and must never be a file they couldn't open themselves. Read once, from the opened file.
fn read_script(path: &Path, uid: u32) -> Result<String, String> {
    let why = |e: &str| format!("{} {e}", path.display());
    let file = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .map_err(|e| why(&format!("can't be read: {e}")))?;
    let meta = file.metadata().map_err(|e| why(&e.to_string()))?;
    if !meta.is_file() || meta.uid() != uid {
        return Err(why("can be changed by a user other than root, and isn't your own script"));
    }
    let mut bytes = Vec::new();
    file.take(MAX_SCRIPT as u64 + 1).read_to_end(&mut bytes).map_err(|e| why(&e.to_string()))?;
    if bytes.len() > MAX_SCRIPT {
        return Err(why("is too long to be shown (16 KB at most)"));
    }
    let text = String::from_utf8(bytes).ok().filter(|t| !t.contains('\0')).ok_or_else(|| why("isn't text"))?;
    reads_as_shown(&text).map_err(why)?;
    Ok(text)
}

/// The interpreter a script's first line names, and the one argument it may give it, as the kernel reads them.
fn shebang(text: &str) -> Result<(&str, Option<&str>), String> {
    let line = text.strip_prefix("#!").and_then(|t| t.split('\n').next()).ok_or("a script of yours needs a #! line")?.trim();
    let (program, rest) = line.split_once([' ', '\t']).unwrap_or((line, ""));
    if !program.starts_with('/') {
        return Err("the #! line needs a full path".into());
    }
    let option = Some(rest.trim()).filter(|r| !r.is_empty());
    // Anything else on the line could name a second file that runs and was never shown.
    let name = Path::new(program).file_name().and_then(|n| n.to_str()).unwrap_or_default();
    let fine = match option {
        None => is_interpreter(Path::new(program)),
        Some(o) if name == "env" => !o.contains(['/', ' ', '\t', '=']) && !o.starts_with('-') && is_interpreter(Path::new(o)),
        Some(o) => {
            matches!(name, "sh" | "bash" | "dash" | "zsh" | "ksh")
                && o.strip_prefix('-').is_some_and(|f| !f.is_empty() && f.chars().all(|c| "eux".contains(c)))
        }
    };
    if !fine {
        return Err("the #! line may name an interpreter, env and an interpreter, or a shell with -e, -u or -x".into());
    }
    roots_own(Path::new(program))?;
    Ok((program, option))
}

/// Everything but the script's own file, which is read, not trusted.
fn check_command(cwd: &Path, argv: &[String], script: Option<&Script>) -> Result<(), String> {
    check_folder(cwd)?;
    let program = Path::new(argv.first().ok_or("no command")?);
    let copied = script.map(|s| s.arg as usize);
    if let Some(s) = script {
        // Perl and ruby can be led to a later #! line (`#line 1` is one way), so they get none but the first.
        let reader = match (s.arg, shebang(&s.text)) {
            (0, Ok((interpreter, option))) => match option {
                Some(name) if Path::new(interpreter).ends_with("env") => family(Path::new(name)),
                _ => family(Path::new(interpreter)),
            },
            _ => family(program),
        };
        if matches!(reader, "perl" | "ruby") && s.text.match_indices("#!").any(|(at, _)| at > 0) {
            return Err(format!("a {reader} script may have #! only as its very first characters"));
        }
    }
    // Held to the same rules wherever the script stands: perl and ruby act on the #! line themselves.
    if let Some(s) = script.filter(|s| s.arg == 0 || s.text.starts_with("#!")) {
        let (interpreter, option) = shebang(&s.text)?;
        if s.arg != 0 {
            let named = match option {
                Some(name) if Path::new(interpreter).ends_with("env") => Path::new(name),
                _ => Path::new(interpreter),
            };
            if family(named) != family(program) {
                return Err(format!("the script's #! line names another program than {}", program.display()));
            }
        }
    }
    if script.map_or(true, |s| s.arg != 0) {
        roots_own(program)?;
    }
    for (_, arg) in argv.iter().enumerate().skip(1).filter(|(i, _)| Some(*i) != copied) {
        for value in paths_in(arg) {
            check_path(cwd, value).map_err(|why| format!(
                "{value}: {why}. Every path in a command counts, also inside sh -c text. To name it in what you write, put the steps and the new content in a script of your own and ask for: /bin/sh /path/to/it.sh. Only that script is shown, so don't have it copy or include a file others can change."
            ))?;
        }
    }
    Ok(())
}

/// The folder of one run's copy, gone when the run is.
struct Copy(PathBuf);

impl Copy {
    fn new(nonce: &[u8; 32], name: &Path, text: &str) -> Result<(Copy, PathBuf), String> {
        let why = |e: std::io::Error| format!("couldn't copy the script: {e}");
        let id: String = nonce[..16].iter().map(|b| format!("{b:02x}")).collect();
        std::fs::create_dir_all(COPIES).map_err(why)?;
        let dir = Path::new(COPIES).join(format!("script-{id}"));
        std::fs::DirBuilder::new().mode(0o700).create(&dir).map_err(why)?;
        let copy = Copy(dir);
        let file = copy.0.join(name.file_name().ok_or("a script with no name")?);
        std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o400)
            .open(&file)
            .and_then(|mut f| f.write_all(text.as_bytes()))
            .map_err(why)?;
        Ok((copy, file))
    }
}

impl Drop for Copy {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

pub struct Machine {
    /// Who, besides root, may see what is waiting and answer it.
    pub watchers: Vec<String>,
    /// Where the approvers are read from.
    pub config: PathBuf,
}

impl System for Machine {
    fn approvers(&self) -> Option<Vec<VerifyingKey>> {
        // A file that can't be read or trusted approves nothing.
        Some(load_config(&self.config).map(|c| c.1).unwrap_or_default())
    }

    fn may_watch(&self, uid: u32) -> bool {
        uid == 0 || self.watchers.contains(&self.user_name(uid))
    }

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

    fn prepare(&self, uid: u32, cwd: &str, mut argv: Vec<String>) -> Result<(Vec<String>, Option<Script>), String> {
        let cwd = Path::new(cwd);
        check_folder(cwd)?;
        let program = resolve(cwd, argv.first().ok_or("no command")?)?;
        argv[0] = program.to_str().ok_or("a path that isn't text")?.to_string();
        // The one file that may still be the requester's: the script being run, as the program or right after it.
        let open = |p: &Path| p.is_file() && roots_own(p).is_err();
        let script = if roots_own(&program).is_err() {
            Some((0, program.clone()))
        } else if is_interpreter(&program) {
            argv.get(1).filter(|a| !a.starts_with('-')).map(|a| cwd.join(a)).filter(|p| open(p)).map(|p| (1, p))
        } else {
            None
        };
        let script = match script {
            Some((arg, path)) => Some(Script { arg, text: read_script(&path, uid)? }),
            None => None,
        };
        check_command(cwd, &argv, script.as_ref())?;
        Ok((argv, script))
    }

    fn run(
        &self,
        request: &Request,
        output: &mut dyn FnMut(ToClient) -> bool,
    ) -> Result<i32, String> {
        // Looked at again: a file may have appeared or changed while the person was deciding.
        check_command(Path::new(&request.cwd), &request.argv, request.script.as_ref())?;
        let mut argv = request.argv.clone();
        // What was shown is what runs: the approved text, from a copy, whatever the file says by now.
        let _copy = match &request.script {
            Some(s) => {
                let at = s.arg as usize;
                let name = argv.get(at).ok_or("no script")?.clone();
                let (copy, file) = Copy::new(&request.nonce, Path::new(&name), &s.text)?;
                argv[at] = file.to_str().ok_or("a path that isn't text")?.to_string();
                if at == 0 {
                    // Named to its interpreter rather than executed: /run is usually mounted noexec.
                    let (program, option) = shebang(&s.text)?;
                    argv.splice(0..0, [Some(program), option].into_iter().flatten().map(String::from));
                }
                Some(copy)
            }
            None => None,
        };
        let mut child = Command::new(&argv[0])
            .args(&argv[1..])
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

/// Adds or removes a computer's key, as root. The last one stays: without it nothing could be approved again.
pub fn change_approvers(dir: &Path, add: bool, key: &str, name: &str) -> Result<(), String> {
    // Exactly the form Notiq writes and recognises: no second spelling slips past its warning.
    if !key.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) || hex_key(key).is_none() {
        return Err("not a key".into());
    }
    if name.len() > 40 || !name.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c)) {
        return Err("a name is up to 40 letters, numbers, - _ or .".into());
    }
    let path = dir.join("approvers");
    roots_own(&path)?;
    // Two changes approved together must not undo one another.
    let lock = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .mode(0o600)
        .open(dir.join("approvers.lock"))
        .map_err(|e| format!("couldn't lock the list: {e}"))?;
    // SAFETY: the file is open; the lock goes when it is closed.
    if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX) } != 0 {
        return Err("couldn't lock the list".into());
    }
    let old = std::fs::read_to_string(&path).map_err(|e| format!("{}: {e}", path.display()))?;
    let mut lines: Vec<String> = old.lines().filter(|l| !l.trim().is_empty()).map(String::from).collect();
    let is_it = |l: &String| l.split_whitespace().next() == Some(key);
    if add {
        lines.retain(|l| !is_it(l));
        lines.push(format!("{key} {name}").trim_end().to_string());
    } else {
        if !lines.iter().any(is_it) {
            return Err("that key is not there".into());
        }
        lines.retain(|l| !is_it(l));
        if lines.iter().all(|l| l.starts_with('#')) {
            return Err("that is the last computer that can approve; remove the helper instead".into());
        }
    }
    let new = dir.join("approvers.new");
    std::fs::write(&new, lines.join("\n") + "\n")
        .and_then(|()| std::fs::set_permissions(&new, std::fs::Permissions::from_mode(0o644)))
        .and_then(|()| std::fs::rename(&new, &path))
        .map_err(|e| format!("{}: {e}", path.display()))
}

/// The server's id and who may approve, from files only root can write.
pub fn load_config(dir: &Path) -> Result<(String, Vec<VerifyingKey>, Vec<String>), String> {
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
        // The key, then the computer's name for people.
        .map(|l| l.split_whitespace().next().and_then(hex_key).ok_or_else(|| "a line in approvers isn't a key".to_string()))
        .collect::<Result<Vec<_>, _>>()?;
    if server_id.is_empty() || approvers.is_empty() {
        return Err("no server id or no approver".into());
    }
    // Without the file only root may watch.
    let watchers = if dir.join("watchers").exists() { read("watchers")? } else { String::new() };
    let watchers = watchers.lines().map(str::trim).filter(|l| !l.is_empty()).map(String::from).collect();
    Ok((server_id, approvers, watchers))
}
