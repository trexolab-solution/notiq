//! Which program started a connection, for the question Notiq asks. Information only, not a security control:
//! a program can start another one, and names can be copied. It is found here, from the connection itself,
//! never from anything the program says.
#![cfg_attr(not(windows), allow(dead_code))]

use std::collections::HashSet;

/// How far up the chain of parents to look.
const MAX_LEVELS: usize = 16;
const LABEL_MAX: usize = 60;
const PATH_MAX: usize = 260;

/// One process on the way up from the connection.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Proc {
    pub pid: u32,
    pub parent: u32,
    /// When it started (Windows file time); 0 when unknown.
    pub created: u64,
    /// File name, e.g. `powershell.exe`.
    pub name: String,
    /// Full path; empty when unknown.
    pub path: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Program {
    pub label: String,
    pub path: String,
}

/// `start` and the parents above it. Stops at a parent that can't be read, one that is later than its child
/// (a number that was handed to another program since), a loop, or `MAX_LEVELS`.
pub fn ancestors(start: u32, get: impl Fn(u32) -> Option<Proc>) -> Vec<Proc> {
    let mut chain: Vec<Proc> = Vec::new();
    let mut seen = HashSet::new();
    let mut next = start;
    while chain.len() < MAX_LEVELS && next != 0 && seen.insert(next) {
        let Some(p) = get(next) else { break };
        if let Some(child) = chain.last() {
            if child.created != 0 && p.created != 0 && p.created > child.created { break; }
        }
        next = p.parent;
        chain.push(p);
    }
    chain
}

fn stem(name: &str) -> String {
    let lower = name.to_ascii_lowercase();
    lower.strip_suffix(".exe").unwrap_or(&lower).to_string()
}

/// Programs that only carry the connection: never named.
fn plumbing(stem: &str) -> bool {
    matches!(stem, "notiq" | "ssh" | "scp" | "sftp" | "ssh-add" | "ssh-agent" | "conhost" | "openconsole")
}

fn friendly(stem: &str) -> Option<&'static str> {
    Some(match stem {
        "powershell" => "Windows PowerShell",
        "pwsh" => "PowerShell",
        "cmd" => "Command Prompt",
        "windowsterminal" | "wt" => "Windows Terminal",
        "code" | "code - insiders" => "Visual Studio Code",
        "cursor" => "Cursor",
        "git" => "git",
        "mintty" => "Git Bash",
        _ => return None,
    })
}

/// No control or direction-changing characters (names reach the screen), and not long.
fn clean(text: &str, cap: usize) -> String {
    let bad = |c: char| c.is_control() || matches!(c, '\u{061C}' | '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}' | '\u{FEFF}');
    text.chars().filter(|c| !bad(*c)).take(cap).collect::<String>().trim().to_string()
}

fn label_of(p: &Proc) -> String {
    let s = stem(&p.name);
    match friendly(&s) {
        Some(f) => f.to_string(),
        None => {
            let cut = if p.name.to_ascii_lowercase().ends_with(".exe") { p.name.len() - 4 } else { p.name.len() };
            clean(p.name.get(..cut).unwrap_or(&p.name), LABEL_MAX)
        }
    }
}

/// "Program (Where it runs)", from the chain that `ancestors` gave. The first program that isn't plumbing is
/// the one named; the next one up is added when it is one we know (a shell, a terminal, an editor).
pub fn describe(chain: &[Proc]) -> Option<Program> {
    let mut named: Vec<&Proc> = Vec::new();
    let mut after_notiq = true;
    for p in chain {
        let s = stem(&p.name);
        // The command prompt right above Notiq is what ssh used to start the proxy command: carrying, not a person.
        // One above ssh is the person's own.
        let carrier = plumbing(&s) || (s == "cmd" && after_notiq);
        if !carrier { named.push(p); }
        after_notiq = s == "notiq";
    }
    let first = *named.first()?;
    let mut label = label_of(first);
    if label.is_empty() { return None; }
    if let Some(next) = named.get(1) {
        if friendly(&stem(&next.name)).is_some() {
            let host = label_of(next);
            if host != label { label = format!("{label} ({host})"); }
        }
    }
    Some(Program { label, path: clean(&first.path, PATH_MAX) })
}

/// The program behind the local connection that came from `client_port` to our `server_port`.
#[cfg(windows)]
pub fn caller(client_port: u16, server_port: u16) -> Option<Program> {
    let owner = sys::owner_of(client_port, server_port)?;
    let table = sys::snapshot()?;
    describe(&ancestors(owner, |pid| sys::process(&table, pid)))
}

#[cfg(not(windows))]
pub fn caller(_client_port: u16, _server_port: u16) -> Option<Program> {
    None
}

#[cfg(windows)]
mod sys {
    use super::Proc;
    use std::collections::HashMap;
    use windows_sys::Win32::Foundation::{CloseHandle, FILETIME, HANDLE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::NetworkManagement::IpHelper::{GetExtendedTcpTable, TCP_TABLE_OWNER_PID_ALL};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};
    use windows_sys::Win32::System::Threading::{GetProcessTimes, OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION};

    const AF_INET: u32 = 2;
    const ERROR_INSUFFICIENT_BUFFER: u32 = 122;
    /// state, local address, local port, remote address, remote port, owning process.
    const ROW: usize = 24;

    /// Closes the handle however the function ends.
    struct Handle(HANDLE);
    impl Drop for Handle {
        fn drop(&mut self) {
            unsafe { CloseHandle(self.0) };
        }
    }

    fn word(buf: &[u8], at: usize) -> Option<u32> {
        Some(u32::from_ne_bytes(buf.get(at..at + 4)?.try_into().ok()?))
    }

    /// The process that has the connection from `local_port` to `remote_port` on this PC.
    pub fn owner_of(local_port: u16, remote_port: u16) -> Option<u32> {
        let mut buf: Vec<u8> = Vec::new();
        let mut size: u32 = 0;
        for _ in 0..4 {
            let ptr = if buf.is_empty() { std::ptr::null_mut() } else { buf.as_mut_ptr().cast() };
            let rc = unsafe { GetExtendedTcpTable(ptr, &mut size, 0, AF_INET, TCP_TABLE_OWNER_PID_ALL, 0) };
            match rc {
                0 => break,
                ERROR_INSUFFICIENT_BUFFER => buf = vec![0u8; size as usize + 1024],
                _ => return None,
            }
            if rc == 0 { break; }
        }
        let rows = word(&buf, 0)? as usize;
        let port = |v: u32| u16::from_be((v & 0xFFFF) as u16);
        for i in 0..rows.min(buf.len() / ROW) {
            let at = 4 + i * ROW;
            let (local, lport, remote, rport, pid) = (word(&buf, at + 4)?, word(&buf, at + 8)?, word(&buf, at + 12)?, word(&buf, at + 16)?, word(&buf, at + 20)?);
            let loopback = u32::from_ne_bytes([127, 0, 0, 1]);
            if local == loopback && remote == loopback && port(lport) == local_port && port(rport) == remote_port {
                return Some(pid);
            }
        }
        None
    }

    /// Every process: number, parent number, file name.
    pub fn snapshot() -> Option<HashMap<u32, (u32, String)>> {
        let snap = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
        if snap == INVALID_HANDLE_VALUE { return None; }
        let _close = Handle(snap);
        let mut entry: PROCESSENTRY32W = unsafe { std::mem::zeroed() };
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut all = HashMap::new();
        let mut more = unsafe { Process32FirstW(snap, &mut entry) } != 0;
        while more {
            let len = entry.szExeFile.iter().position(|c| *c == 0).unwrap_or(entry.szExeFile.len());
            all.insert(entry.th32ProcessID, (entry.th32ParentProcessID, String::from_utf16_lossy(&entry.szExeFile[..len])));
            more = unsafe { Process32NextW(snap, &mut entry) } != 0;
        }
        Some(all)
    }

    /// One process of the snapshot, with its start time and path where Windows lets us read them.
    pub fn process(table: &HashMap<u32, (u32, String)>, pid: u32) -> Option<Proc> {
        let (parent, name) = table.get(&pid)?.clone();
        let (mut created, mut path) = (0u64, String::new());
        let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if !handle.is_null() {
            let _close = Handle(handle);
            let zero = FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 };
            let (mut c, mut e, mut k, mut u) = (zero, zero, zero, zero);
            if unsafe { GetProcessTimes(handle, &mut c, &mut e, &mut k, &mut u) } != 0 {
                created = (u64::from(c.dwHighDateTime) << 32) | u64::from(c.dwLowDateTime);
            }
            let mut text = [0u16; 1024];
            let mut len = text.len() as u32;
            if unsafe { QueryFullProcessImageNameW(handle, 0, text.as_mut_ptr(), &mut len) } != 0 {
                path = String::from_utf16_lossy(&text[..len as usize]);
            }
        }
        Some(Proc { pid, parent, created, name, path })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(pid: u32, parent: u32, created: u64, name: &str) -> Proc {
        Proc { pid, parent, created, name: name.into(), path: format!("C:\\Demo\\{name}") }
    }
    fn label(chain: &[Proc]) -> Option<String> {
        describe(chain).map(|d| d.label)
    }

    #[test]
    fn a_shell_is_named_with_where_it_runs() {
        let chain = [p(1, 2, 50, "notiq.exe"), p(2, 3, 40, "ssh.exe"), p(3, 4, 30, "pwsh.exe"), p(4, 5, 20, "WindowsTerminal.exe")];
        assert_eq!(label(&chain).as_deref(), Some("PowerShell (Windows Terminal)"));
        assert_eq!(describe(&chain).unwrap().path, "C:\\Demo\\pwsh.exe");
    }

    #[test]
    fn an_editor_is_named_alone_and_a_shell_inside_it_with_it() {
        let editor = [p(1, 2, 50, "notiq.exe"), p(2, 3, 40, "ssh.exe"), p(3, 4, 30, "Code.exe"), p(4, 0, 20, "explorer.exe")];
        assert_eq!(label(&editor).as_deref(), Some("Visual Studio Code"));
        let inside = [p(1, 2, 50, "notiq.exe"), p(2, 3, 40, "ssh.exe"), p(3, 4, 30, "powershell.exe"), p(4, 5, 20, "Code.exe")];
        assert_eq!(label(&inside).as_deref(), Some("Windows PowerShell (Visual Studio Code)"));
        // Code starting itself again is not "Visual Studio Code (Visual Studio Code)".
        let twice = [p(1, 2, 50, "notiq.exe"), p(2, 3, 40, "ssh.exe"), p(3, 4, 30, "Code.exe"), p(4, 5, 20, "Code.exe")];
        assert_eq!(label(&twice).as_deref(), Some("Visual Studio Code"));
    }

    #[test]
    fn git_is_named_with_its_shell() {
        let chain = [p(1, 2, 50, "notiq.exe"), p(2, 3, 40, "ssh.exe"), p(3, 4, 30, "git.exe"), p(4, 5, 20, "pwsh.exe"), p(5, 0, 10, "WindowsTerminal.exe")];
        assert_eq!(label(&chain).as_deref(), Some("git (PowerShell)"));
    }

    #[test]
    fn the_command_prompt_that_starts_the_proxy_is_skipped_but_one_the_person_uses_is_named() {
        let carried = [p(1, 2, 50, "notiq.exe"), p(2, 3, 45, "cmd.exe"), p(3, 4, 40, "ssh.exe"), p(4, 5, 30, "pwsh.exe")];
        assert_eq!(label(&carried).as_deref(), Some("PowerShell"));
        let typed = [p(1, 2, 50, "notiq.exe"), p(2, 3, 40, "ssh.exe"), p(3, 4, 30, "cmd.exe"), p(4, 5, 20, "WindowsTerminal.exe")];
        assert_eq!(label(&typed).as_deref(), Some("Command Prompt (Windows Terminal)"));
    }

    #[test]
    fn an_unknown_program_shows_its_file_name_and_nothing_known_shows_nothing() {
        let chain = [p(1, 2, 50, "notiq.exe"), p(2, 3, 40, "ssh.exe"), p(3, 0, 30, "backup-tool.exe")];
        assert_eq!(label(&chain).as_deref(), Some("backup-tool"));
        assert_eq!(label(&[p(1, 2, 50, "notiq.exe"), p(2, 0, 40, "ssh.exe")]), None);
        assert_eq!(label(&[]), None);
    }

    #[test]
    fn names_have_no_control_or_direction_characters_and_are_short() {
        let sneaky = p(3, 0, 30, "a\u{202E}b\u{0007}c\r\nd.exe");
        let chain = [p(1, 2, 50, "notiq.exe"), p(2, 3, 40, "ssh.exe"), sneaky];
        assert_eq!(label(&chain).as_deref(), Some("abcd"));
        let long = p(3, 0, 30, &format!("{}.exe", "x".repeat(500)));
        assert_eq!(describe(&[long]).unwrap().label.chars().count(), LABEL_MAX);
    }

    #[test]
    fn walking_up_stops_at_a_reused_number_a_loop_and_the_limit() {
        let table = vec![p(1, 2, 50, "notiq.exe"), p(2, 3, 40, "ssh.exe"), p(3, 4, 99, "late.exe"), p(4, 0, 10, "old.exe")];
        let get = |pid: u32| table.iter().find(|x| x.pid == pid).cloned();
        // 3 is later than its child 2: that number now belongs to someone else.
        assert_eq!(ancestors(1, get).iter().map(|x| x.pid).collect::<Vec<_>>(), vec![1, 2]);

        let ring = vec![p(1, 2, 0, "a.exe"), p(2, 1, 0, "b.exe")];
        let get = |pid: u32| ring.iter().find(|x| x.pid == pid).cloned();
        assert_eq!(ancestors(1, get).len(), 2);

        let get = |pid: u32| Some(p(pid, pid + 1, 0, "deep.exe"));
        assert_eq!(ancestors(1, get).len(), MAX_LEVELS);

        assert!(ancestors(0, |_| None).is_empty());
        assert!(ancestors(9, |_| None).is_empty());
    }

    #[cfg(windows)]
    #[test]
    fn the_owner_of_a_local_connection_is_found_and_walked_up() {
        use std::net::{TcpListener, TcpStream};
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let server = listener.local_addr().unwrap().port();
        let client = TcpStream::connect(("127.0.0.1", server)).unwrap();
        let (_accepted, _) = listener.accept().unwrap();
        let mine = client.local_addr().unwrap().port();
        assert_eq!(sys::owner_of(mine, server), Some(std::process::id()));
        assert_eq!(sys::owner_of(mine, server.wrapping_add(1)), None);
        let table = sys::snapshot().unwrap();
        let chain = ancestors(std::process::id(), |pid| sys::process(&table, pid));
        assert!(!chain.is_empty());
        assert_eq!(chain[0].pid, std::process::id());
        assert!(!chain[0].path.is_empty());
    }
}
