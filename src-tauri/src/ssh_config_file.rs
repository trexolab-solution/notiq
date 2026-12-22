//! Writes Notiq's `Host` blocks for OpenSSH, only when the user asks for it.
//!
//! Blocks live in `<ssh_dir>/notiq_config`, which Notiq owns. The user's
//! `<ssh_dir>/config` gets exactly one added line, `Include notiq_config`, at the
//! very top (ssh keeps the first value it finds, and an `Include` does not
//! change which `Host` section the lines after it belong to). No other byte of
//! the user's file is changed.
//!
//! Everything written is validated first, because an entry can come from
//! someone else and ssh runs `ProxyCommand` as a command.

use std::fs::{self, OpenOptions};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

const CONFIG: &str = "config";
const OWNED: &str = "notiq_config";
const BACKUP: &str = "config.notiq-backup";
const INCLUDE_LINE: &str = "Include notiq_config";
const BOM: &str = "\u{feff}";
const MAX_LEN: u64 = 1024 * 1024;

const HEADER: &str = "# Managed by Notiq. Do not edit: changes are overwritten.";
const FLAGS: &str = "# notiq-flags:";
const FLAG_INCLUDE: &str = "include-added";
const FLAG_CREATED: &str = "config-created";
const BEGIN: &str = "# >>> notiq ";
const END: &str = "# <<< notiq ";

/// One `Host` entry that sends `ssh <alias>` through Notiq.
pub struct HostBlock {
    pub alias: String,
    pub user: String,
    pub proxy_exe: PathBuf,
    pub known_hosts: PathBuf,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConfigState {
    Absent,
    Added,
    Outdated,
}

/// `^[a-z0-9][a-z0-9._-]{0,62}$`
pub fn valid_alias(alias: &str) -> bool {
    let plain = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit();
    let bytes = alias.as_bytes();
    bytes.len() <= 63
        && bytes.first().is_some_and(|&b| plain(b))
        && bytes
            .iter()
            .all(|&b| plain(b) || matches!(b, b'.' | b'_' | b'-'))
}

fn check_alias(alias: &str) -> Result<(), String> {
    if valid_alias(alias) {
        Ok(())
    } else {
        Err(
            "The name must be 1 to 63 characters: lowercase letters, digits, '.', '_' or '-', \
             starting with a letter or digit."
                .into(),
        )
    }
}

fn check_user(user: &str) -> Result<(), String> {
    let allowed = |c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '@' | '-');
    if user.is_empty() || user.len() > 64 || user.starts_with('-') || !user.chars().all(allowed) {
        return Err(
            "This user name cannot be written to the SSH config. Use up to 64 letters, \
                    digits, '_', '.', '@' or '-', not starting with '-'."
                .into(),
        );
    }
    Ok(())
}

/// Turns a path into the text that goes between double quotes in the config.
fn config_path(path: &Path, what: &str) -> Result<String, String> {
    let refuse = |why: &str| {
        Err(format!(
            "The {what} path cannot be written to the SSH config: {why}."
        ))
    };
    let Some(text) = path.to_str() else {
        return refuse("it is not valid Unicode");
    };
    if !path.is_absolute() {
        return refuse("it is not a full path");
    }
    // `$` starts `${VAR}` expansion in ssh, and the shell expands it outside Windows.
    if text
        .chars()
        .any(|c| c.is_control() || matches!(c, '"' | '$' | '\u{2028}' | '\u{2029}'))
    {
        return refuse("it contains a quote, '$' or a control character");
    }
    let text = if cfg!(windows) {
        // `\\?\C:\...` is only understood by Windows APIs; write the plain form.
        let plain = match text.strip_prefix(r"\\?\") {
            Some(rest) if rest.as_bytes().get(1) == Some(&b':') => rest,
            Some(_) => return refuse("this kind of Windows path is not supported"),
            None => text,
        };
        plain.replace('\\', "/")
    } else {
        if text.contains(['\\', '`']) {
            return refuse("it contains a backslash or a backtick");
        }
        text.to_string()
    };
    // ssh expands `%` tokens in both ProxyCommand and UserKnownHostsFile.
    Ok(text.replace('%', "%%"))
}

/// The `Host` block as it is written, ending with a newline.
///
/// The three `no` lines matter: when Notiq refuses, ssh would otherwise offer the person's own keys and then ask
/// for a password in the terminal.
pub fn render(block: &HostBlock) -> Result<String, String> {
    check_alias(&block.alias)?;
    check_user(&block.user)?;
    let exe = config_path(&block.proxy_exe, "program")?;
    let known_hosts = config_path(&block.known_hosts, "known hosts")?;
    let (alias, user) = (&block.alias, &block.user);
    Ok(format!(
        "Host {alias}\n    User {user}\n    ProxyCommand \"{exe}\" ssh-proxy {alias}\n    \
         HostKeyAlias notiq-local\n    UserKnownHostsFile \"{known_hosts}\"\n    \
         StrictHostKeyChecking yes\n    PubkeyAuthentication no\n    PasswordAuthentication no\n    \
         KbdInteractiveAuthentication no\n"
    ))
}

// ---- reading the OpenSSH format -------------------------------------------

/// Splits one config line into its lowercased keyword and its arguments, the
/// way ssh does (`Key value`, `Key=value`, quotes, backslash escapes, comments).
fn parse_line(line: &str) -> Option<(String, Vec<String>)> {
    let space = |c: char| matches!(c, ' ' | '\t' | '\r' | '\n' | '\x0c');
    let line = line.trim_start_matches(space);
    if line.is_empty() || line.starts_with('#') {
        return None;
    }
    // The keyword itself may be quoted.
    let (keyword, rest) = match line.strip_prefix('"').and_then(|l| l.split_once('"')) {
        Some(split) => split,
        None => line.split_at(line.find(|c| space(c) || c == '=').unwrap_or(line.len())),
    };
    let mut rest = rest.trim_start_matches(space);
    if let Some(after) = rest.strip_prefix('=') {
        rest = after.trim_start_matches(space);
    }

    let mut args = Vec::new();
    let mut chars = rest.chars().peekable();
    loop {
        while chars.next_if(|&c| space(c)).is_some() {}
        if matches!(chars.peek(), None | Some('#')) {
            break;
        }
        let mut arg = String::new();
        let mut quote = None;
        while let Some(c) = chars.next() {
            match c {
                '\\' => match chars.next_if(|&n| matches!(n, '\\' | '"' | '\'' | ' ')) {
                    Some(escaped) => arg.push(escaped),
                    None => arg.push('\\'),
                },
                c if quote == Some(c) => quote = None,
                '"' | '\'' if quote.is_none() => quote = Some(c),
                c if quote.is_none() && space(c) => break,
                c => arg.push(c),
            }
        }
        args.push(arg);
    }
    Some((keyword.to_ascii_lowercase(), args))
}

fn lines_of(text: &str) -> impl Iterator<Item = (String, Vec<String>)> + '_ {
    text.strip_prefix(BOM)
        .unwrap_or(text)
        .lines()
        .filter_map(parse_line)
}

/// True when `notiq_config` is included before any `Host` or `Match` line.
fn includes_owned(config: &str, ssh_dir: &Path) -> bool {
    let full = ssh_dir.join(OWNED);
    for (keyword, args) in lines_of(config) {
        match keyword.as_str() {
            "host" | "match" => return false,
            "include" => {
                let ours = |a: &String| {
                    a == OWNED || a == "~/.ssh/notiq_config" || Path::new(a) == full.as_path()
                };
                if args.iter().any(ours) {
                    return true;
                }
            }
            _ => {}
        }
    }
    false
}

fn names_alias(config: &str, alias: &str) -> bool {
    lines_of(config).any(|(keyword, args)| keyword == "host" && args.iter().any(|a| a == alias))
}

/// `*` and `?` matching for the file name part of an `Include` argument.
fn wildcard(pattern: &[char], name: &[char]) -> bool {
    let (mut p, mut n) = (0, 0);
    let mut star: Option<(usize, usize)> = None;
    while n < name.len() {
        if p < pattern.len() && pattern[p] == '*' {
            star = Some((p, n));
            p += 1;
        } else if p < pattern.len() && (pattern[p] == '?' || pattern[p] == name[n]) {
            p += 1;
            n += 1;
        } else if let Some((sp, sn)) = star {
            star = Some((sp, sn + 1));
            p = sp + 1;
            n = sn + 1;
        } else {
            return false;
        }
    }
    pattern[p..].iter().all(|&c| c == '*')
}

/// The files an `Include` argument in the user's config points at.
fn include_targets(arg: &str, ssh_dir: &Path) -> Vec<PathBuf> {
    let path = if let Some(rest) = arg.strip_prefix("~/.ssh/") {
        ssh_dir.join(rest)
    } else if let Some(rest) = arg.strip_prefix("~/") {
        ssh_dir.parent().unwrap_or(ssh_dir).join(rest)
    } else {
        ssh_dir.join(arg) // an absolute argument replaces `ssh_dir`
    };
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return Vec::new();
    };
    if !name.contains(['*', '?']) {
        return vec![path];
    }
    let pattern: Vec<char> = name.chars().collect();
    let Some(entries) = path.parent().and_then(|dir| fs::read_dir(dir).ok()) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter(|e| {
            let name: Vec<char> = e.file_name().to_string_lossy().chars().collect();
            wildcard(&pattern, &name)
        })
        .map(|e| e.path())
        .collect()
}

/// Fails if the user's config, or a file it includes directly, names `alias`.
fn check_conflict(ssh_dir: &Path, config: &str, alias: &str) -> Result<(), String> {
    let taken = |file: &Path| {
        Err(format!(
            "\"{alias}\" is already a Host in {}. Pick another name.",
            file.display()
        ))
    };
    if names_alias(config, alias) {
        return taken(&ssh_dir.join(CONFIG));
    }
    let owned = ssh_dir.join(OWNED);
    for (_, args) in lines_of(config).filter(|(keyword, _)| keyword == "include") {
        for target in args.iter().flat_map(|a| include_targets(a, ssh_dir)) {
            let readable = fs::metadata(&target).is_ok_and(|m| m.is_file() && m.len() <= MAX_LEN);
            if target == owned || !readable {
                continue;
            }
            if let Ok(bytes) = fs::read(&target) {
                if names_alias(&String::from_utf8_lossy(&bytes), alias) {
                    return taken(&target);
                }
            }
        }
    }
    Ok(())
}

// ---- files ----------------------------------------------------------------

/// Reads a text file; `None` if it does not exist.
fn read_text(path: &Path) -> Result<Option<String>, String> {
    let shown = path.display();
    let meta = match fs::metadata(path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("Cannot read {shown}: {e}")),
    };
    if !meta.is_file() {
        return Err(format!("{shown} is not a regular file."));
    }
    if meta.len() > MAX_LEN {
        return Err(format!("{shown} is larger than 1 MB."));
    }
    let bytes = fs::read(path).map_err(|e| format!("Cannot read {shown}: {e}"))?;
    match String::from_utf8(bytes) {
        Ok(text) if !text.contains('\0') => Ok(Some(text)),
        _ => Err(format!(
            "{shown} is not a UTF-8 text file (it may be saved as UTF-16)."
        )),
    }
}

#[cfg(windows)]
fn is_link(meta: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    meta.file_type().is_symlink() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
}

#[cfg(not(windows))]
fn is_link(meta: &fs::Metadata) -> bool {
    meta.file_type().is_symlink()
}

/// Like `read_text`, but also refuses files that Notiq must not replace.
fn read_for_write(path: &Path) -> Result<Option<String>, String> {
    let shown = path.display();
    match fs::symlink_metadata(path) {
        Ok(meta) if is_link(&meta) => {
            return Err(format!("{shown} is a link, so Notiq will not change it."));
        }
        Ok(meta) if meta.is_dir() => return Err(format!("{shown} is a folder, not a file.")),
        Ok(meta) if meta.permissions().readonly() => {
            return Err(format!(
                "{shown} is read-only, so Notiq will not change it."
            ));
        }
        Ok(_) => {}
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("Cannot read {shown}: {e}")),
    }
    read_text(path)
}

/// Moves `temp` over `target`. On Windows an existing target keeps its access
/// list, which OpenSSH checks; a plain rename would lose a custom one.
#[cfg(windows)]
fn move_over(temp: &Path, target: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    extern "system" {
        fn ReplaceFileW(
            replaced: *const u16,
            replacement: *const u16,
            backup: *const u16,
            flags: u32,
            exclude: *mut std::ffi::c_void,
            reserved: *mut std::ffi::c_void,
        ) -> i32;
    }
    if !target.exists() {
        return fs::rename(temp, target);
    }
    let wide = |p: &Path| -> std::io::Result<Vec<u16>> {
        let full = std::path::absolute(p)?;
        Ok(full.as_os_str().encode_wide().chain(Some(0)).collect())
    };
    let (target, temp) = (wide(target)?, wide(temp)?);
    // SAFETY: both strings are NUL-terminated and outlive the call; the other
    // pointers are documented as optional or reserved.
    let ok = unsafe {
        ReplaceFileW(
            target.as_ptr(),
            temp.as_ptr(),
            std::ptr::null(),
            0,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    if ok == 0 {
        Err(std::io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(not(windows))]
fn move_over(temp: &Path, target: &Path) -> std::io::Result<()> {
    fs::rename(temp, target)
}

/// Gives `file` the access list of `like`. ssh refuses to run at all when an
/// included file can be changed by others, so a new file must not be looser than
/// the user's config, even if the folder around it is.
#[cfg(windows)]
fn copy_access(like: &Path, file: &Path) -> std::io::Result<()> {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "advapi32")]
    extern "system" {
        fn GetFileSecurityW(
            name: *const u16,
            wanted: u32,
            descriptor: *mut c_void,
            length: u32,
            needed: *mut u32,
        ) -> i32;
        fn SetFileSecurityW(name: *const u16, wanted: u32, descriptor: *const c_void) -> i32;
    }
    const DACL_SECURITY_INFORMATION: u32 = 4;
    let wide = |p: &Path| -> std::io::Result<Vec<u16>> {
        let full = std::path::absolute(p)?;
        Ok(full.as_os_str().encode_wide().chain(Some(0)).collect())
    };
    let (like, file) = (wide(like)?, wide(file)?);
    let mut needed = 0u32;
    // SAFETY: the name is NUL-terminated; a zero length only asks for the size.
    unsafe {
        GetFileSecurityW(
            like.as_ptr(),
            DACL_SECURITY_INFORMATION,
            std::ptr::null_mut(),
            0,
            &mut needed,
        )
    };
    // `u64` keeps the descriptor aligned.
    let mut descriptor = vec![0u64; (needed as usize).div_ceil(8).max(1)];
    let length = (descriptor.len() * 8) as u32;
    // SAFETY: the buffer holds `length` bytes.
    let read = unsafe {
        GetFileSecurityW(
            like.as_ptr(),
            DACL_SECURITY_INFORMATION,
            descriptor.as_mut_ptr().cast(),
            length,
            &mut needed,
        )
    };
    if read == 0 {
        return Err(std::io::Error::last_os_error());
    }
    // SAFETY: the descriptor was filled in by the call above.
    let set = unsafe {
        SetFileSecurityW(
            file.as_ptr(),
            DACL_SECURITY_INFORMATION,
            descriptor.as_ptr().cast(),
        )
    };
    if set == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(not(windows))]
fn copy_access(like: &Path, file: &Path) -> std::io::Result<()> {
    fs::set_permissions(file, fs::metadata(like)?.permissions())
}

/// Replaces `path` in one step, through a temporary file in the same folder.
/// A file that did not exist gets the access rights of `like`, if that exists.
fn write_atomic(path: &Path, bytes: &[u8], like: &Path) -> Result<(), String> {
    let fail = |e: std::io::Error| format!("Cannot write {}: {e}", path.display());
    if bytes.len() as u64 > MAX_LEN {
        return Err(format!("{} would become larger than 1 MB.", path.display()));
    }
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or(CONFIG);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    let temp = path.with_file_name(format!(".{name}.notiq-tmp-{}-{nanos}", std::process::id()));

    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&temp).map_err(fail)?;
    let result = file
        .write_all(bytes)
        .and_then(|()| file.sync_all())
        .and_then(|()| {
            drop(file);
            let exists = path.exists();
            // On Windows a replaced file keeps its own access list.
            let source = if exists { path } else { like };
            if (cfg!(unix) || !exists) && source.exists() {
                copy_access(source, &temp)?;
            }
            move_over(&temp, path)
        });
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result.map_err(fail)
}

/// Keeps the user's config as it was before Notiq first changed it.
fn back_up(ssh_dir: &Path, original: &str) -> Result<(), String> {
    let backup = ssh_dir.join(BACKUP);
    match fs::symlink_metadata(&backup) {
        Ok(_) => Ok(()),
        Err(e) if e.kind() == ErrorKind::NotFound => {
            write_atomic(&backup, original.as_bytes(), &ssh_dir.join(CONFIG))
        }
        Err(e) => Err(format!("Cannot check {}: {e}", backup.display())),
    }
}

fn remove_file(path: &Path) -> Result<(), String> {
    fs::remove_file(path).map_err(|e| format!("Cannot delete {}: {e}", path.display()))
}

/// What `notiq_config` holds.
#[derive(Default)]
struct Owned {
    /// Notiq added the `Include` line, so Notiq removes it.
    include_added: bool,
    /// Notiq created `config`, so it is deleted again if nothing else is in it.
    config_created: bool,
    /// `(alias, block text)`, in file order.
    blocks: Vec<(String, String)>,
}

impl Owned {
    fn parse(text: &str) -> Result<Self, String> {
        let broken = || {
            Err(format!(
                "{OWNED} was not written by Notiq or was edited by hand. Move or delete that file \
                 and try again."
            ))
        };
        let mut owned = Owned::default();
        let mut lines = text.strip_prefix(BOM).unwrap_or(text).lines();
        match lines.next() {
            None => return Ok(owned),
            Some(first) if first == HEADER => {}
            Some(_) => return broken(),
        }
        let mut open: Option<(String, String)> = None;
        for line in lines {
            if let Some((alias, body)) = &mut open {
                if line.strip_prefix(END) == Some(alias.as_str()) {
                    owned.blocks.extend(open.take());
                } else if line.starts_with(BEGIN) || line.starts_with(END) {
                    return broken();
                } else {
                    body.push_str(line);
                    body.push('\n');
                }
            } else if let Some(alias) = line.strip_prefix(BEGIN) {
                open = Some((alias.to_string(), String::new()));
            } else if let Some(flags) = line.strip_prefix(FLAGS) {
                owned.include_added = flags.split_whitespace().any(|f| f == FLAG_INCLUDE);
                owned.config_created = flags.split_whitespace().any(|f| f == FLAG_CREATED);
            } else if !line.trim().is_empty() && !line.starts_with('#') {
                return broken();
            }
        }
        if open.is_some() {
            return broken();
        }
        Ok(owned)
    }

    fn to_text(&self) -> String {
        let mut text = format!("{HEADER}\n{FLAGS}");
        for (set, flag) in [
            (self.include_added, FLAG_INCLUDE),
            (self.config_created, FLAG_CREATED),
        ] {
            if set {
                text.push(' ');
                text.push_str(flag);
            }
        }
        text.push('\n');
        for (alias, body) in &self.blocks {
            text.push_str(&format!("\n{BEGIN}{alias}\n{body}{END}{alias}\n"));
        }
        text
    }
}

/// The config with the `Include` line first (after a BOM), in its line ending.
fn with_include(config: &str) -> String {
    let (bom, rest) = match config.strip_prefix(BOM) {
        Some(rest) => (BOM, rest),
        None => ("", config),
    };
    let crlf = rest.find('\n').is_some_and(|i| rest[..i].ends_with('\r'));
    let eol = if crlf { "\r\n" } else { "\n" };
    format!("{bom}{INCLUDE_LINE}{eol}{rest}")
}

/// The config without the first line that is exactly the one Notiq adds.
fn without_include(config: &str) -> String {
    let mut start = if config.starts_with(BOM) {
        BOM.len()
    } else {
        0
    };
    for line in config[start..].split_inclusive('\n') {
        let end = start + line.len();
        if line.trim_end_matches(['\r', '\n']) == INCLUDE_LINE {
            return format!("{}{}", &config[..start], &config[end..]);
        }
        start = end;
    }
    config.to_string()
}

/// One change at a time inside this process.
fn lock() -> MutexGuard<'static, ()> {
    static LOCK: Mutex<()> = Mutex::new(());
    LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

// ---- access rights that make ssh refuse the config --------------------------

/// A file ssh will not read because another account can change it.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccessProblem {
    pub file: String,
    /// The account ssh named, such as `PC\SomeGroup`.
    pub account: String,
    /// The file is one of the two Notiq may change: `config` and `notiq_config`.
    pub fixable: bool,
    #[serde(skip)]
    sid: String,
}

/// Reads ssh's "Bad permissions" complaint.
fn parse_access_problem(ssh_dir: &Path, stderr: &str) -> Option<AccessProblem> {
    const LEAD: &str = "Bad permissions. Try removing permissions for user: ";
    let rest = stderr.lines().find_map(|l| l.trim().split_once(LEAD))?.1;
    let (who, file) = rest.rsplit_once(" on file ")?;
    let (account, sid) = who.strip_suffix(')')?.rsplit_once(" (")?;
    let sid_ok = sid.starts_with("S-1-") && sid.bytes().all(|b| b == b'S' || b == b'-' || b.is_ascii_digit());
    if !sid_ok {
        return None;
    }
    // ssh mixes slashes and doubles backslashes in what it prints.
    let plain = |p: &str| {
        let mut p = p.replace('\\', "/");
        while p.contains("//") {
            p = p.replace("//", "/");
        }
        p.to_lowercase()
    };
    let file = file.trim_end_matches('.');
    let ours = [CONFIG, OWNED]
        .map(|name| ssh_dir.join(name))
        .into_iter()
        .find(|p| plain(&p.to_string_lossy()) == plain(file));
    Some(AccessProblem {
        fixable: ours.is_some(),
        file: ours.map_or_else(|| file.to_string(), |p| p.display().to_string()),
        // An account Windows has no name for comes as `UNKNOWN\UNKNOWN`.
        account: if account.starts_with("UNKNOWN") {
            format!("Unknown account ({sid})")
        } else {
            account.replace("\\\\", "\\")
        },
        sid: sid.to_string(),
    })
}

#[cfg(windows)]
fn quiet(program: PathBuf) -> std::process::Command {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let mut command = std::process::Command::new(program);
    command.creation_flags(CREATE_NO_WINDOW).stdin(std::process::Stdio::null());
    command
}

#[cfg(windows)]
fn system32(file: &str) -> PathBuf {
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    Path::new(&root).join("System32").join(file)
}

/// What the Windows ssh says about the person's config. `-G` reads it without connecting anywhere.
/// `-F` is left out on purpose: ssh skips the access check for a config named that way.
#[cfg(windows)]
pub fn access_problem(ssh_dir: &Path, alias: &str) -> Option<AccessProblem> {
    use std::process::Stdio;
    check_alias(alias).ok()?;
    let mut child = quiet(system32("OpenSSH\\ssh.exe"))
        .args(["-G", alias])
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .ok()?;
    // A `Match exec` in the person's config must not hang the card.
    let started = std::time::Instant::now();
    while child.try_wait().ok()?.is_none() {
        if started.elapsed() > std::time::Duration::from_secs(5) {
            let _ = child.kill();
            let _ = child.wait();
            return None;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    let out = child.wait_with_output().ok()?;
    parse_access_problem(ssh_dir, &String::from_utf8_lossy(&out.stderr))
}

#[cfg(not(windows))]
pub fn access_problem(_ssh_dir: &Path, _alias: &str) -> Option<AccessProblem> {
    None
}

/// Takes the account ssh names off the file, keeping everyone else's access. The Windows API is used because
/// `icacls` cannot remove an account that has no name (one left by a removed user or sandbox).
#[cfg(windows)]
fn remove_account(file: &Path, sid: &str) -> Result<(), String> {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Authorization::{
        ConvertStringSidToSidW, GetNamedSecurityInfoW, SetNamedSecurityInfoW, SE_FILE_OBJECT,
    };
    use windows_sys::Win32::Security::{
        DeleteAce, EqualSid, GetAce, ACCESS_ALLOWED_ACE, ACL, DACL_SECURITY_INFORMATION,
        PROTECTED_DACL_SECURITY_INFORMATION,
    };
    const ALLOWED: u8 = 0;
    const INHERITED: u8 = 0x10;

    let refused = || format!("Windows did not allow changing the permissions of {}.", file.display());
    let name: Vec<u16> = file.as_os_str().encode_wide().chain(Some(0)).collect();
    let text: Vec<u16> = sid.encode_utf16().chain(Some(0)).collect();
    let mut account: *mut c_void = std::ptr::null_mut();
    let mut descriptor: *mut c_void = std::ptr::null_mut();
    let mut list: *mut ACL = std::ptr::null_mut();
    // SAFETY: the strings are NUL-terminated; `list` points into `descriptor`, which is freed only after its last
    // use; entries are visited from the last one, so deleting does not move one still to be read.
    unsafe {
        if ConvertStringSidToSidW(text.as_ptr(), &mut account) == 0 {
            return Err(refused());
        }
        let read = GetNamedSecurityInfoW(
            name.as_ptr(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut list,
            std::ptr::null_mut(),
            &mut descriptor,
        );
        let mut removed = false;
        let mut written = false;
        if read == 0 && !list.is_null() {
            for index in (0..u32::from((*list).AceCount)).rev() {
                let mut entry: *mut c_void = std::ptr::null_mut();
                if GetAce(list, index, &mut entry) == 0 {
                    continue;
                }
                let entry = entry.cast::<ACCESS_ALLOWED_ACE>();
                let theirs = std::ptr::addr_of_mut!((*entry).SidStart).cast::<c_void>();
                if (*entry).Header.AceType == ALLOWED && EqualSid(theirs, account) != 0 {
                    removed |= DeleteAce(list, index) != 0;
                } else {
                    // The others become the file's own, so cutting inheritance keeps them.
                    (*entry).Header.AceFlags &= !INHERITED;
                }
            }
            written = removed
                && SetNamedSecurityInfoW(
                    name.as_ptr(),
                    SE_FILE_OBJECT,
                    DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    list,
                    std::ptr::null(),
                ) == 0;
        }
        LocalFree(account);
        if !descriptor.is_null() {
            LocalFree(descriptor);
        }
        if written {
            Ok(())
        } else {
            Err(refused())
        }
    }
}

#[cfg(not(windows))]
fn remove_account(_file: &Path, _sid: &str) -> Result<(), String> {
    Err("Notiq can only change permissions on Windows.".into())
}

/// Removes, one by one, the accounts `check` reports on `config` and `notiq_config`.
pub fn fix_access(check: impl Fn() -> Option<AccessProblem>) -> Result<(), String> {
    let _guard = lock();
    let mut done: Vec<(String, String)> = Vec::new();
    while let Some(problem) = check() {
        let step = (problem.file.clone(), problem.sid.clone());
        if !problem.fixable {
            return Err(format!(
                "{} can be changed by {}. Notiq does not change that file; remove that access yourself.",
                problem.file, problem.account
            ));
        }
        if done.contains(&step) || done.len() >= 16 {
            return Err(format!("{} still has access to {}.", problem.account, problem.file));
        }
        remove_account(Path::new(&problem.file), &problem.sid)?;
        done.push(step);
    }
    Ok(())
}

// ---- public operations ----------------------------------------------------

/// Whether ssh currently sees this exact block.
pub fn state(ssh_dir: &Path, block: &HostBlock) -> Result<ConfigState, String> {
    let wanted = render(block)?;
    let Some(text) = read_text(&ssh_dir.join(OWNED))? else {
        return Ok(ConfigState::Absent);
    };
    let owned = Owned::parse(&text)?;
    let mut found = owned
        .blocks
        .iter()
        .filter(|(alias, _)| *alias == block.alias);
    let Some((_, body)) = found.next() else {
        return Ok(ConfigState::Absent);
    };
    let current = *body == wanted && found.next().is_none();
    let config = read_text(&ssh_dir.join(CONFIG))?;
    let included = config.is_some_and(|c| includes_owned(&c, ssh_dir));
    Ok(if current && included {
        ConfigState::Added
    } else {
        ConfigState::Outdated
    })
}

/// The user of the block for `alias`, when there is one and it runs the program `exe` (another build's is left alone).
pub fn user_of(ssh_dir: &Path, alias: &str, exe: &Path) -> Option<String> {
    let owned = Owned::parse(&read_text(&ssh_dir.join(OWNED)).ok()??).ok()?;
    let body = &owned.blocks.iter().find(|(a, _)| a == alias)?.1;
    let exe = config_path(exe, "program").ok()?;
    if !body.contains(&format!("ProxyCommand \"{exe}\" ")) {
        return None;
    }
    body.lines().find_map(|l| l.trim().strip_prefix("User ")).map(str::to_string)
}

/// Adds the block, or replaces the one with the same alias.
pub fn add(ssh_dir: &Path, block: &HostBlock) -> Result<(), String> {
    let body = render(block)?;
    let _guard = lock();

    let mut dir = fs::DirBuilder::new();
    dir.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        dir.mode(0o700);
    }
    dir.create(ssh_dir)
        .map_err(|e| format!("Cannot create {}: {e}", ssh_dir.display()))?;

    let config_file = ssh_dir.join(CONFIG);
    let owned_file = ssh_dir.join(OWNED);
    let config = read_for_write(&config_file)?;
    let previous = read_for_write(&owned_file)?;
    check_conflict(ssh_dir, config.as_deref().unwrap_or(""), &block.alias)?;

    let mut owned = Owned::parse(previous.as_deref().unwrap_or(""))?;
    let position = owned.blocks.iter().position(|(a, _)| *a == block.alias);
    owned.blocks.retain(|(a, _)| *a != block.alias);
    let position = position.unwrap_or(owned.blocks.len());
    owned.blocks.insert(position, (block.alias.clone(), body));

    let needs_include = !config
        .as_deref()
        .is_some_and(|c| includes_owned(c, ssh_dir));
    if needs_include {
        owned.include_added = true;
        owned.config_created |= config.is_none();
    }

    if let (true, Some(original)) = (needs_include, &config) {
        back_up(ssh_dir, original)?;
    }
    write_atomic(&owned_file, owned.to_text().as_bytes(), &config_file)?;
    if needs_include {
        let updated = with_include(config.as_deref().unwrap_or(""));
        if let Err(error) = write_atomic(&config_file, updated.as_bytes(), &config_file) {
            // Put `notiq_config` back, so nothing looks half added.
            let _ = match &previous {
                Some(text) => write_atomic(&owned_file, text.as_bytes(), &config_file),
                None => remove_file(&owned_file),
            };
            return Err(error);
        }
    }
    Ok(())
}

/// Removes this alias's block. Removing something that is not there succeeds.
pub fn remove(ssh_dir: &Path, alias: &str) -> Result<(), String> {
    check_alias(alias)?;
    let _guard = lock();
    let owned_file = ssh_dir.join(OWNED);
    let Some(text) = read_text(&owned_file)? else {
        return Ok(());
    };
    let mut owned = Owned::parse(&text)?;
    if !owned.blocks.iter().any(|(a, _)| a == alias) {
        return Ok(());
    }
    owned.blocks.retain(|(a, _)| a != alias);
    if owned.blocks.is_empty() {
        return delete_all(ssh_dir, &owned);
    }
    let config_file = ssh_dir.join(CONFIG);
    read_for_write(&config_file)?;
    read_for_write(&owned_file)?;
    write_atomic(&owned_file, owned.to_text().as_bytes(), &config_file)
}

/// Removes every Notiq block, `notiq_config` and the `Include` line.
#[allow(dead_code)] // turning everything off removes by name, so another build's blocks stay
pub fn remove_all(ssh_dir: &Path) -> Result<(), String> {
    let _guard = lock();
    let Some(text) = read_text(&ssh_dir.join(OWNED))? else {
        return Ok(());
    };
    delete_all(ssh_dir, &Owned::parse(&text)?)
}

fn delete_all(ssh_dir: &Path, owned: &Owned) -> Result<(), String> {
    let config_file = ssh_dir.join(CONFIG);
    let owned_file = ssh_dir.join(OWNED);
    let config = read_for_write(&config_file)?;
    read_for_write(&owned_file)?;
    // The user's file first: an `Include` of a missing file is harmless to ssh.
    if let (true, Some(original)) = (owned.include_added, &config) {
        let updated = without_include(original);
        if updated != *original {
            if updated.is_empty() && owned.config_created {
                remove_file(&config_file)?;
            } else {
                back_up(ssh_dir, original)?;
                write_atomic(&config_file, updated.as_bytes(), &config_file)?;
            }
        }
    }
    remove_file(&owned_file)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A fresh folder under the system temp folder, deleted when dropped.
    struct Temp(PathBuf);

    impl Temp {
        fn new() -> Self {
            use std::sync::atomic::{AtomicU32, Ordering};
            static NEXT: AtomicU32 = AtomicU32::new(0);
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let n = NEXT.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir()
                .join(format!("notiq-sshcfg-{}-{nanos}-{n}", std::process::id()));
            fs::create_dir_all(&path).unwrap();
            Temp(path)
        }
        fn put(&self, name: &str, bytes: &[u8]) {
            fs::write(self.0.join(name), bytes).unwrap();
        }
        fn get(&self, name: &str) -> Vec<u8> {
            fs::read(self.0.join(name)).unwrap()
        }
        fn has(&self, name: &str) -> bool {
            self.0.join(name).exists()
        }
        fn names(&self) -> Vec<String> {
            let mut names: Vec<String> = fs::read_dir(&self.0)
                .unwrap()
                .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
                .collect();
            names.sort();
            names
        }
    }

    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn abs(rest: &str) -> PathBuf {
        if cfg!(windows) {
            PathBuf::from(format!(r"C:\{}", rest.replace('/', r"\")))
        } else {
            PathBuf::from(format!("/{rest}"))
        }
    }

    fn block(alias: &str) -> HostBlock {
        HostBlock {
            alias: alias.into(),
            user: "demo".into(),
            proxy_exe: abs("Example Apps/Notiq/notiq.exe"),
            known_hosts: abs("Users/Zoë Example/data/known_hosts"),
        }
    }

    fn set_readonly(path: &Path, readonly: bool) {
        let mut permissions = fs::metadata(path).unwrap().permissions();
        #[allow(clippy::permissions_set_readonly_false)]
        permissions.set_readonly(readonly);
        fs::set_permissions(path, permissions).unwrap();
    }

    #[test]
    fn alias_rules() {
        for good in ["a", "0", "web-1", "db.example_x", &"a".repeat(63)] {
            assert!(valid_alias(good), "{good}");
        }
        for bad in [
            "",
            "-a",
            ".a",
            "_a",
            "A",
            "a b",
            "a*",
            "a?",
            "!a",
            "a\nb",
            "é",
            "a\"",
            &"a".repeat(64),
        ] {
            assert!(!valid_alias(bad), "{bad:?}");
        }
    }

    #[test]
    fn renders_the_block() {
        let text = render(&block("web")).unwrap();
        let root = if cfg!(windows) { "C:/" } else { "/" };
        assert_eq!(
            text,
            format!(
                "Host web\n    User demo\n    ProxyCommand \"{root}Example Apps/Notiq/notiq.exe\" ssh-proxy web\n    \
                 HostKeyAlias notiq-local\n    UserKnownHostsFile \"{root}Users/Zoë Example/data/known_hosts\"\n    \
                 StrictHostKeyChecking yes\n    PubkeyAuthentication no\n    PasswordAuthentication no\n    \
                 KbdInteractiveAuthentication no\n"
            )
        );
    }

    #[test]
    fn rejects_unsafe_values() {
        for user in [
            "",
            "-oProxyCommand",
            "a b",
            "a\nHost x",
            "a\"",
            "a%h",
            "a$b",
            "é",
            &"a".repeat(65),
        ] {
            let mut b = block("web");
            b.user = user.into();
            assert!(render(&b).is_err(), "{user:?}");
        }
        let mut ok = block("web");
        ok.user = "first.last@corp_x-1".into();
        assert!(render(&ok).is_ok());

        for path in [
            "a\"b",
            "a\nb",
            "a\rb",
            "a\tb",
            "a\0b",
            "${HOME}/x",
            "a$b",
            "a\u{2028}b",
        ] {
            let mut b = block("web");
            b.proxy_exe = abs(path);
            assert!(render(&b).is_err(), "{path:?}");
            let mut b = block("web");
            b.known_hosts = abs(path);
            assert!(render(&b).is_err(), "{path:?}");
        }
        let mut relative = block("web");
        relative.proxy_exe = "notiq.exe".into();
        assert!(render(&relative).is_err());
        let mut home = block("web");
        home.known_hosts = "~/known_hosts".into();
        assert!(render(&home).is_err());
        assert!(render(&block("Bad Alias")).is_err());
    }

    #[test]
    fn escapes_percent() {
        let mut b = block("web");
        b.known_hosts = abs("100% %h/known_hosts");
        assert!(render(&b).unwrap().contains("100%% %%h/known_hosts\""));
    }

    #[cfg(windows)]
    #[test]
    fn strips_verbatim_prefix() {
        let mut b = block("web");
        b.proxy_exe = r"\\?\C:\Apps\notiq.exe".into();
        assert!(render(&b).unwrap().contains("\"C:/Apps/notiq.exe\""));
        b.proxy_exe = r"\\?\UNC\host.example\share\notiq.exe".into();
        assert!(render(&b).is_err());
    }

    #[test]
    fn round_trip_restores_original_bytes() {
        let originals: &[&[u8]] = &[
            b"",
            b"Port 22",
            b"Port 22\n",
            b"ServerAliveInterval 30\r\n\r\nHost *\r\n    User someone\r\n",
            b"\xef\xbb\xbfHost old.example\r\n  User x",
            b"\xef\xbb\xbf",
            b"\n\n# comment only\n",
        ];
        for original in originals {
            let dir = Temp::new();
            dir.put(CONFIG, original);
            let b = block("web");
            add(&dir.0, &b).unwrap();
            assert_eq!(state(&dir.0, &b).unwrap(), ConfigState::Added);

            let changed = dir.get(CONFIG);
            let bom = if original.starts_with(b"\xef\xbb\xbf") {
                3
            } else {
                0
            };
            let eol: &[u8] = if original.windows(2).any(|w| w == b"\r\n") {
                b"\r\n"
            } else {
                b"\n"
            };
            let expected = [
                &original[..bom],
                INCLUDE_LINE.as_bytes(),
                eol,
                &original[bom..],
            ]
            .concat();
            assert_eq!(changed, expected);
            assert_eq!(dir.get(BACKUP), *original);

            remove(&dir.0, "web").unwrap();
            assert_eq!(dir.get(CONFIG), *original);
            assert_eq!(dir.names(), [CONFIG, BACKUP]);
            assert_eq!(state(&dir.0, &b).unwrap(), ConfigState::Absent);
        }
    }

    #[test]
    fn creates_folder_and_config_then_cleans_up() {
        let root = Temp::new();
        let ssh = root.0.join("home").join(".ssh");
        let b = block("web");
        assert_eq!(state(&ssh, &b).unwrap(), ConfigState::Absent);
        remove(&ssh, "web").unwrap();
        remove_all(&ssh).unwrap();
        assert!(!ssh.exists());

        add(&ssh, &b).unwrap();
        add(&ssh, &block("db")).unwrap();
        assert_eq!(
            fs::read_to_string(ssh.join(CONFIG)).unwrap(),
            "Include notiq_config\n"
        );
        assert!(!ssh.join(BACKUP).exists());
        remove_all(&ssh).unwrap();
        assert!(!ssh.join(CONFIG).exists());
        assert!(!ssh.join(OWNED).exists());
    }

    #[test]
    fn several_blocks_replace_and_remove() {
        let dir = Temp::new();
        dir.put(CONFIG, b"Port 22\n");
        let (web, db) = (block("web"), block("db"));
        add(&dir.0, &web).unwrap();
        add(&dir.0, &db).unwrap();
        add(&dir.0, &web).unwrap();
        let owned = String::from_utf8(dir.get(OWNED)).unwrap();
        assert_eq!(owned.matches("Host web\n").count(), 1);
        assert!(owned.find("Host web").unwrap() < owned.find("Host db").unwrap());
        assert!(owned.contains("# >>> notiq web\n") && owned.contains("# <<< notiq web\n"));
        assert_eq!(dir.get(CONFIG), b"Include notiq_config\nPort 22\n");

        let mut changed = block("web");
        changed.user = "other".into();
        assert_eq!(state(&dir.0, &changed).unwrap(), ConfigState::Outdated);
        add(&dir.0, &changed).unwrap();
        assert_eq!(state(&dir.0, &changed).unwrap(), ConfigState::Added);
        assert_eq!(state(&dir.0, &web).unwrap(), ConfigState::Outdated);

        remove(&dir.0, "web").unwrap();
        remove(&dir.0, "web").unwrap();
        remove(&dir.0, "never-there").unwrap();
        assert_eq!(state(&dir.0, &changed).unwrap(), ConfigState::Absent);
        assert_eq!(state(&dir.0, &db).unwrap(), ConfigState::Added);
        assert_eq!(dir.get(CONFIG), b"Include notiq_config\nPort 22\n");
        remove(&dir.0, "db").unwrap();
        assert_eq!(dir.get(CONFIG), b"Port 22\n");
        assert!(!dir.has(OWNED));
    }

    #[test]
    fn backup_is_never_overwritten() {
        let dir = Temp::new();
        dir.put(CONFIG, b"Port 22\n");
        dir.put(BACKUP, b"older backup\n");
        add(&dir.0, &block("web")).unwrap();
        remove_all(&dir.0).unwrap();
        assert_eq!(dir.get(BACKUP), b"older backup\n");
    }

    #[test]
    fn missing_or_misplaced_include_is_outdated() {
        let dir = Temp::new();
        let b = block("web");
        add(&dir.0, &b).unwrap();
        for config in [
            "",
            "Host x.example\n    Include notiq_config\n",
            "Match all\nInclude notiq_config\n",
            "# Include notiq_config\n",
        ] {
            dir.put(CONFIG, config.as_bytes());
            assert_eq!(
                state(&dir.0, &b).unwrap(),
                ConfigState::Outdated,
                "{config:?}"
            );
        }
        fs::remove_file(dir.0.join(CONFIG)).unwrap();
        assert_eq!(state(&dir.0, &b).unwrap(), ConfigState::Outdated);
        dir.put(CONFIG, b"Port 22\ninclude=\"notiq_config\"\nHost *\n");
        assert_eq!(state(&dir.0, &b).unwrap(), ConfigState::Added);

        dir.put(CONFIG, b"Host x.example\n  Port 1\n");
        add(&dir.0, &b).unwrap();
        assert_eq!(
            dir.get(CONFIG),
            b"Include notiq_config\nHost x.example\n  Port 1\n"
        );
        assert_eq!(state(&dir.0, &b).unwrap(), ConfigState::Added);
    }

    #[test]
    fn keeps_an_include_the_user_wrote() {
        let dir = Temp::new();
        let original = b"Include notiq_config\nPort 22\n";
        dir.put(CONFIG, original);
        add(&dir.0, &block("web")).unwrap();
        assert_eq!(dir.get(CONFIG), original);
        remove(&dir.0, "web").unwrap();
        assert_eq!(dir.get(CONFIG), original);
        assert!(!dir.has(BACKUP));
    }

    #[test]
    fn refuses_a_taken_alias() {
        for config in [
            "Host web\n",
            "host web\n",
            "  HOST=web\n",
            "Host = web\n",
            "Host other web\n",
            "Host \"web\" # note\n",
            "Host\tweb\r\n",
            "\u{feff}Host web\n",
            "\"Host\" web\n",
        ] {
            let dir = Temp::new();
            dir.put(CONFIG, config.as_bytes());
            let error = add(&dir.0, &block("web")).unwrap_err();
            assert!(error.contains("Pick another name"), "{config:?}: {error}");
            assert_eq!(dir.get(CONFIG), config.as_bytes());
            assert_eq!(dir.names(), [CONFIG]);
        }
        for config in [
            "Host *\n",
            "Host w*\n",
            "Host we?\n",
            "Host !web *\n",
            "Host web2\n",
            "# Host web\n",
            "Host x # web\n",
            "HostName web\n",
        ] {
            let dir = Temp::new();
            dir.put(CONFIG, config.as_bytes());
            add(&dir.0, &block("web")).unwrap_or_else(|e| panic!("{config:?}: {e}"));
        }
    }

    #[test]
    fn refuses_an_alias_taken_in_an_included_file() {
        for include in [
            "other.conf",
            "~/.ssh/other.conf",
            "*.conf",
            "\"other.conf\"",
        ] {
            let dir = Temp::new();
            dir.put(CONFIG, format!("Include {include}\n").as_bytes());
            dir.put("other.conf", b"Host web\n");
            assert!(add(&dir.0, &block("web")).is_err(), "{include}");
            assert!(!dir.has(OWNED));
            add(&dir.0, &block("db")).unwrap();
        }
    }

    #[test]
    fn refuses_unusable_files() {
        let too_big = vec![b'#'; MAX_LEN as usize + 1];
        let utf16: &[u8] = b"\xff\xfeP\0o\0r\0t\0";
        let utf16_no_bom: &[u8] = b"P\0o\0r\0t\0";
        for target in [CONFIG, OWNED] {
            for bytes in [&too_big[..], utf16, utf16_no_bom, b"\xff\xff"] {
                let dir = Temp::new();
                dir.put(target, bytes);
                assert!(add(&dir.0, &block("web")).is_err());
                assert_eq!(dir.get(target), bytes);
                assert_eq!(dir.names(), [target]);
            }
            let dir = Temp::new();
            fs::create_dir(dir.0.join(target)).unwrap();
            assert!(add(&dir.0, &block("web")).is_err());
            assert_eq!(dir.names(), [target]);
        }
    }

    #[test]
    fn refuses_read_only_files() {
        for target in [CONFIG, OWNED] {
            let dir = Temp::new();
            dir.put(CONFIG, b"Port 22\n");
            add(&dir.0, &block("web")).unwrap();
            add(&dir.0, &block("db")).unwrap();
            let before = (dir.get(CONFIG), dir.get(OWNED));
            set_readonly(&dir.0.join(target), true);
            assert!(add(&dir.0, &block("new"))
                .unwrap_err()
                .contains("read-only"));
            assert!(remove(&dir.0, "web").unwrap_err().contains("read-only"));
            assert!(remove_all(&dir.0).unwrap_err().contains("read-only"));
            assert_eq!(state(&dir.0, &block("web")).unwrap(), ConfigState::Added);
            assert_eq!((dir.get(CONFIG), dir.get(OWNED)), before);
            set_readonly(&dir.0.join(target), false);
        }
    }

    #[test]
    fn refuses_links() {
        let dir = Temp::new();
        dir.put("real", b"Port 22\n");
        let (real, link) = (dir.0.join("real"), dir.0.join(CONFIG));
        #[cfg(unix)]
        let made = std::os::unix::fs::symlink(&real, &link);
        #[cfg(windows)]
        let made = std::os::windows::fs::symlink_file(&real, &link);
        if made.is_err() {
            eprintln!("skipped: this account cannot create symbolic links");
            return;
        }
        assert!(add(&dir.0, &block("web")).unwrap_err().contains("link"));
        assert_eq!(dir.get("real"), b"Port 22\n");
        assert!(!dir.has(OWNED));
    }

    #[cfg(windows)]
    #[test]
    fn refuses_a_junction() {
        let dir = Temp::new();
        fs::create_dir(dir.0.join("real")).unwrap();
        let made = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(dir.0.join(CONFIG))
            .arg(dir.0.join("real"))
            .output()
            .unwrap();
        assert!(made.status.success());
        assert!(add(&dir.0, &block("web")).unwrap_err().contains("link"));
        assert!(!dir.has(OWNED));
    }

    #[cfg(windows)]
    #[test]
    fn failed_include_leaves_no_block() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = Temp::new();
        dir.put(CONFIG, b"Port 22\n");
        // Others may read the file but not replace or delete it.
        let held = OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(dir.0.join(CONFIG))
            .unwrap();
        let b = block("web");
        assert!(add(&dir.0, &b).is_err());
        assert_eq!(state(&dir.0, &b).unwrap(), ConfigState::Absent);
        assert_eq!(dir.get(CONFIG), b"Port 22\n");
        assert_eq!(dir.names(), [CONFIG, BACKUP]); // no temporary files either
        drop(held);
        add(&dir.0, &b).unwrap();
        assert_eq!(state(&dir.0, &b).unwrap(), ConfigState::Added);
    }

    #[test]
    fn leaves_a_foreign_notiq_config_alone() {
        for foreign in [
            "Host mine\n",
            &format!("{HEADER}\nHost mine\n"),
            &format!("{HEADER}\n{BEGIN}web\nHost web\n"),
        ] {
            let dir = Temp::new();
            dir.put(OWNED, foreign.as_bytes());
            assert!(add(&dir.0, &block("web")).is_err());
            assert!(remove_all(&dir.0).is_err());
            assert_eq!(dir.get(OWNED), foreign.as_bytes());
        }
    }

    #[test]
    fn reads_crlf_notiq_config() {
        let dir = Temp::new();
        let b = block("web");
        add(&dir.0, &b).unwrap();
        let text = String::from_utf8(dir.get(OWNED))
            .unwrap()
            .replace('\n', "\r\n");
        dir.put(OWNED, text.as_bytes());
        assert_eq!(state(&dir.0, &b).unwrap(), ConfigState::Added);
    }

    #[test]
    fn reads_the_complaint_about_access() {
        let dir = Temp::new();
        let shown = dir.0.join(CONFIG).to_string_lossy().replace('\\', "/");
        let stderr = format!(
            "Bad permissions. Try removing permissions for user: PC\\\\Group (S-1-5-21-1-2-3-1003) on file {shown}.\r\n\
             Bad owner or permissions on {shown}\r\n"
        );
        let found = parse_access_problem(&dir.0, &stderr).unwrap();
        assert_eq!(found.account, "PC\\Group");
        assert_eq!(found.sid, "S-1-5-21-1-2-3-1003");
        assert!(found.fixable);
        let elsewhere = stderr.replace(&shown, "C:/other/file");
        assert!(!parse_access_problem(&dir.0, &elsewhere).unwrap().fixable);
        assert_eq!(parse_access_problem(&dir.0, "Port 22\n"), None);
    }

    #[cfg(windows)]
    #[test]
    fn fix_removes_only_the_named_account() {
        let dir = Temp::new();
        dir.put(CONFIG, b"Port 22\n");
        let config = dir.0.join(CONFIG);
        // "Users" stands for the account ssh complains about.
        let sid = "S-1-5-32-545";
        let out = std::process::Command::new("icacls")
            .arg(&config)
            .args(["/grant", &format!("*{sid}:M")])
            .output()
            .unwrap();
        assert!(out.status.success());
        let before = access_list(&config);
        let has_users = || access_list(&config).contains("BUILTIN\\Users");
        assert!(has_users(), "{before}");
        fix_access(|| {
            has_users().then(|| AccessProblem {
                file: config.display().to_string(),
                account: "BUILTIN\\Users".into(),
                fixable: true,
                sid: sid.into(),
            })
        })
        .unwrap();
        assert!(!has_users());
        assert!(access_list(&config).contains(&std::env::var("USERNAME").unwrap()));
        assert_eq!(dir.get(CONFIG), b"Port 22\n");
    }

    #[cfg(windows)]
    #[test]
    fn removes_an_account_that_has_no_name() {
        let dir = Temp::new();
        dir.put(CONFIG, b"Port 22\n");
        let config = dir.0.join(CONFIG);
        let sid = "S-1-5-21-1111111111-2222222222-3333333333-4444";
        // `icacls` can't even add such an account; PowerShell can.
        let add = format!(
            "$a = Get-Acl -LiteralPath $env:NOTIQ_FILE; $a.AddAccessRule((New-Object \
             System.Security.AccessControl.FileSystemAccessRule((New-Object \
             System.Security.Principal.SecurityIdentifier '{sid}'), 'Modify', 'Allow'))); \
             Set-Acl -LiteralPath $env:NOTIQ_FILE $a"
        );
        let out = std::process::Command::new("powershell")
            .args(["-NoProfile", "-Command", &add])
            .env("NOTIQ_FILE", &config)
            .env_remove("PSModulePath")
            .output()
            .unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert!(access_list(&config).contains(sid));
        remove_account(&config, sid).unwrap();
        let after = access_list(&config);
        assert!(!after.contains(sid), "{after}");
        assert!(after.contains(&std::env::var("USERNAME").unwrap()), "{after}");
        assert!(!after.contains("(I)"), "kept entries are the file's own: {after}");
    }

    /// Leaves only the current user on a file or folder.
    #[cfg(windows)]
    fn make_private(path: &Path, rights: &str) {
        let grant = format!(
            "{}\\{}:{rights}",
            std::env::var("USERDOMAIN").unwrap(),
            std::env::var("USERNAME").unwrap()
        );
        let out = std::process::Command::new("icacls")
            .arg(path)
            .args(["/inheritance:r", "/grant:r", &grant])
            .output()
            .unwrap();
        assert!(out.status.success());
    }

    /// The access entries `icacls` shows for a file, without its path.
    #[cfg(windows)]
    fn access_list(path: &Path) -> String {
        let out = std::process::Command::new("icacls")
            .arg(path)
            .output()
            .unwrap();
        let text = String::from_utf8_lossy(&out.stdout).replace(path.to_str().unwrap(), "");
        let entries = text.split("\r\n\r\n").next().unwrap();
        entries.split_whitespace().collect::<Vec<_>>().join(" ")
    }

    #[cfg(windows)]
    #[test]
    fn new_files_are_as_private_as_the_config() {
        let dir = Temp::new();
        dir.put(CONFIG, b"Port 22\n");
        let config = dir.0.join(CONFIG);
        make_private(&config, "F");
        let wanted = access_list(&config);
        println!("config access: {wanted}");
        add(&dir.0, &block("web")).unwrap();
        for name in [CONFIG, OWNED, BACKUP] {
            assert_eq!(access_list(&dir.0.join(name)), wanted, "{name}");
        }
        add(&dir.0, &block("db")).unwrap();
        assert_eq!(access_list(&dir.0.join(OWNED)), wanted);
    }

    /// Asks the real Windows ssh how it reads what we write. `-F` keeps it away
    /// from the user's own `~/.ssh`; a relative `Include` would resolve there,
    /// so a copy of the config with a full `Include` path is checked.
    #[cfg(windows)]
    #[test]
    fn windows_ssh_accepts_the_files() {
        let ssh = Path::new(r"C:\Windows\System32\OpenSSH\ssh.exe");
        if !ssh.exists() {
            eprintln!("skipped: no Windows OpenSSH");
            return;
        }
        let root = Temp::new();
        let dir = root.0.join("Zoë Example (test) 100% #1");
        fs::create_dir(&dir).unwrap();
        // Like a normal `~/.ssh`: ssh rejects files that others may change.
        make_private(&dir, "(OI)(CI)F");
        fs::write(
            dir.join(CONFIG),
            "\u{feff}Port 2200\r\nHost *\r\n    User fallback\r\n",
        )
        .unwrap();
        let b = HostBlock {
            alias: "web.demo_1".into(),
            user: "demo@corp".into(),
            proxy_exe: dir.join("Notiq App").join("notiq.exe"),
            known_hosts: dir.join("known hosts %h"),
        };
        add(&dir, &b).unwrap();

        let owned = dir.join(OWNED).to_string_lossy().replace('\\', "/");
        let copy = fs::read_to_string(dir.join(CONFIG))
            .unwrap()
            .replace(INCLUDE_LINE, &format!("Include \"{owned}\""));
        let check = root.0.join("check_config");
        fs::write(&check, copy).unwrap();
        let ask = |host: &str| {
            let out = std::process::Command::new(ssh)
                .arg("-G")
                .arg("-F")
                .arg(&check)
                .arg(host)
                .output()
                .unwrap();
            assert!(
                out.status.success(),
                "{}",
                String::from_utf8_lossy(&out.stderr)
            );
            String::from_utf8_lossy(&out.stdout).into_owned()
        };

        let ours = ask("web.demo_1");
        println!("{ours}");
        let has = |text: &str, line: &str| text.lines().any(|l| l == line);
        assert!(has(&ours, "user demo@corp"));
        assert!(has(&ours, "hostkeyalias notiq-local"));
        assert!(has(&ours, "stricthostkeychecking true"));
        assert!(
            has(&ours, "port 2200"),
            "the user's global lines must still apply"
        );
        assert!(ours.contains("ssh-proxy web.demo_1"));
        assert!(ours.contains("known hosts"));

        let other = ask("other.example");
        assert!(has(&other, "user fallback"));
        assert!(has(&other, "port 2200"));
        assert!(!other.contains("notiq"));
    }
}
