//! `notiq-run --reason "why" [--socket PATH] -- command args…`: ask for a command to be run as root, and wait.
//!
//! Exits with the command's code; 126 when it was refused, 125 when the helper couldn't be talked to.

#[cfg(target_os = "linux")]
fn main() {
    let code = linux::run().unwrap_or_else(|why| {
        eprintln!("notiq-run: {why}");
        125
    });
    std::process::exit(code);
}

#[cfg(not(target_os = "linux"))]
fn main() {
    eprintln!("notiq-run runs on Linux only");
    std::process::exit(125);
}

#[cfg(target_os = "linux")]
mod linux {
    use std::io::{BufRead, BufReader, Write};
    use std::os::unix::net::UnixStream;

    use notiq_sudo::linux::SOCKET;
    use notiq_sudo::protocol::{FromClient, ToClient};

    pub fn run() -> Result<i32, String> {
        let mut argv = std::env::args_os()
            .skip(1)
            .map(|a| {
                a.into_string()
                    .map_err(|_| "an argument isn't text".to_string())
            })
            .collect::<Result<Vec<_>, _>>()?;
        let mut socket = SOCKET.to_string();
        let mut reason = String::new();
        while argv.len() > 1 && matches!(argv[0].as_str(), "--socket" | "--reason") {
            let mut option = argv.drain(..2);
            let (name, value) = (option.next(), option.next().unwrap_or_default());
            if name.as_deref() == Some("--socket") {
                socket = value;
            } else {
                reason = value;
            }
        }
        if argv.first().is_some_and(|a| a == "--") {
            argv.remove(0);
        }
        if argv.is_empty() || reason.trim().is_empty() {
            return Err("say why: notiq-run --reason \"what this is for\" -- command [arguments]".into());
        }
        let cwd = std::env::current_dir().map_err(|e| e.to_string())?;
        let cwd = cwd.to_str().ok_or("this folder's name isn't text")?.into();

        let mut there = match UnixStream::connect(&socket) {
            Ok(there) => there,
            Err(e) => {
                if e.kind() == std::io::ErrorKind::PermissionDenied {
                    again_with_the_group()?;
                }
                return Err(format!("{socket}: {e}"));
            }
        };
        let mut ask =
            serde_json::to_vec(&FromClient::Run { cwd, argv, reason }).map_err(|e| e.to_string())?;
        ask.push(b'\n');
        there.write_all(&ask).map_err(|e| e.to_string())?;
        eprintln!("notiq-run: waiting for approval in Notiq…");

        for line in BufReader::new(there).lines() {
            let line = line.map_err(|e| e.to_string())?;
            match serde_json::from_str(&line).map_err(|e| e.to_string())? {
                ToClient::Out { data } => {
                    let mut out = std::io::stdout().lock();
                    let _ = out.write_all(&data).and_then(|()| out.flush());
                }
                ToClient::Err { data } => {
                    let _ = std::io::stderr().write_all(&data);
                }
                ToClient::Exit { code } => return Ok(code),
                ToClient::Refused { why } => {
                    eprintln!("notiq-run: {why}");
                    return Ok(126);
                }
                _ => {}
            }
        }
        Err("the helper closed the connection".into())
    }

    /// Set on the second try, so there is never a third.
    const AGAIN: &str = "NOTIQ_RUN_AGAIN";

    /// Linux gives a new group to new logins only: a shell from before the install, such as one under a tmux that
    /// was already running, is refused. `sg` adds the group to this one command. Returns only if it couldn't.
    fn again_with_the_group() -> Result<(), String> {
        use std::os::unix::process::CommandExt;

        // Only for a member: `sg` would ask anyone else for a password.
        if std::env::var_os(AGAIN).is_some() || !member() {
            return Ok(());
        }
        let program = std::env::current_exe().map_err(|e| e.to_string())?;
        let mut line = format!("exec {}", quoted(program.to_str().ok_or("this program's path isn't text")?));
        for arg in std::env::args().skip(1) {
            line.push(' ');
            line.push_str(&quoted(&arg));
        }
        let why = std::process::Command::new("/usr/bin/sg").args(["notiq", "-c", &line]).env(AGAIN, "1").exec();
        Err(format!("this login is older than the helper, and sg didn't start ({why}). Log in again (under tmux: tmux kill-server)."))
    }

    /// One word for `sh`, whatever it holds.
    fn quoted(word: &str) -> String {
        format!("'{}'", word.replace('\'', r"'\''"))
    }

    /// Whether the user database lists this user in the helper's group, whatever this process was started with.
    fn member() -> bool {
        // SAFETY: one thread; what these return is read before anything else asks the user database.
        unsafe {
            let group = libc::getgrnam(c"notiq".as_ptr());
            if group.is_null() {
                return false;
            }
            let mut names = Vec::new();
            let mut at = (*group).gr_mem;
            while !(*at).is_null() {
                names.push(std::ffi::CStr::from_ptr(*at).to_owned());
                at = at.add(1);
            }
            let user = libc::getpwuid(libc::getuid());
            !user.is_null() && names.iter().any(|n| n.as_c_str() == std::ffi::CStr::from_ptr((*user).pw_name))
        }
    }
}
