//! The root helper.
//!
//!  notiq-sudod [--socket PATH] [--config DIR]   serve; without --socket the socket comes from systemd
//!  notiq-sudod bridge [--socket PATH]           join the socket to stdin and stdout, for Notiq over SSH
//!  notiq-sudod approvers add KEY [NAME]         let another computer approve (run as root, through an approval)
//!  notiq-sudod approvers remove KEY

#[cfg(target_os = "linux")]
fn main() {
    if let Err(why) = linux::main() {
        eprintln!("notiq-sudod: {why}");
        std::process::exit(1);
    }
}

#[cfg(not(target_os = "linux"))]
fn main() {
    eprintln!("notiq-sudod runs on Linux only");
    std::process::exit(1);
}

#[cfg(target_os = "linux")]
mod linux {
    use std::collections::HashMap;
    use std::io::{BufRead, BufReader, Cursor, Read, Write};
    use std::net::Shutdown;
    use std::os::fd::FromRawFd;
    use std::os::unix::fs::PermissionsExt;
    use std::os::unix::net::{UnixListener, UnixStream};
    use std::path::Path;
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    use notiq_sudo::daemon::Daemon;
    use notiq_sudo::linux::{change_approvers, load_config, peer_uid, Machine, CONFIG, SOCKET};
    use notiq_sudo::protocol::{FromClient, MAX_LINE};

    const CONNECTIONS: usize = 32;
    const PER_USER: usize = 8;
    /// Socket activation starts it again when needed.
    const IDLE: Duration = Duration::from_secs(300);

    pub fn main() -> Result<(), String> {
        let mut args: Vec<String> = std::env::args().skip(1).collect();
        if args.first().is_some_and(|a| a == "approvers") {
            let add = match args.get(1).map(String::as_str) {
                Some("add") => true,
                Some("remove") => false,
                _ => return Err("approvers add KEY [NAME] | approvers remove KEY".into()),
            };
            if args.len() > if add { 4 } else { 3 } {
                return Err("too many words".into());
            }
            let key = args.get(2).ok_or("no key")?;
            return change_approvers(Path::new(CONFIG), add, key, args.get(3).map_or("", String::as_str));
        }
        let bridge = args.first().is_some_and(|a| a == "bridge");
        if bridge {
            args.remove(0);
        }
        let (mut socket, mut config) = (None, CONFIG.to_string());
        let mut args = args.into_iter();
        while let Some(arg) = args.next() {
            let value = args.next().ok_or("an option without a value")?;
            match arg.as_str() {
                "--socket" => socket = Some(value),
                "--config" if !bridge => config = value,
                _ => return Err(format!("unknown option {arg}")),
            }
        }
        if bridge {
            return join(socket.as_deref().unwrap_or(SOCKET));
        }
        serve(socket.as_deref(), Path::new(&config))
    }

    fn join(socket: &str) -> Result<(), String> {
        let mut there = UnixStream::connect(socket).map_err(|e| format!("{socket}: {e}"))?;
        let mut hello = serde_json::to_vec(&FromClient::Watch).map_err(|e| e.to_string())?;
        hello.push(b'\n');
        there.write_all(&hello).map_err(|e| e.to_string())?;
        let mut to = there.try_clone().map_err(|e| e.to_string())?;
        std::thread::spawn(move || {
            let _ = std::io::copy(&mut std::io::stdin().lock(), &mut to);
            let _ = to.shutdown(Shutdown::Write);
        });
        let mut out = std::io::stdout().lock();
        let mut buffer = [0; 4096];
        while let Ok(n @ 1..) = there.read(&mut buffer) {
            out.write_all(&buffer[..n])
                .and_then(|()| out.flush())
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    /// The first line, all of it within ten seconds: trickling it doesn't keep the place.
    fn first_line(stream: &UnixStream, input: &mut impl BufRead) -> Option<Vec<u8>> {
        let until = Instant::now() + Duration::from_secs(10);
        let mut line = Vec::new();
        while line.last() != Some(&b'\n') {
            let left = until.checked_duration_since(Instant::now()).filter(|l| !l.is_zero())?;
            stream.set_read_timeout(Some(left)).ok()?;
            let more = input.fill_buf().ok()?;
            let take = more.iter().position(|b| *b == b'\n').map_or(more.len(), |at| at + 1);
            if take == 0 || line.len() + take > MAX_LINE as usize {
                return None;
            }
            line.extend_from_slice(&more[..take]);
            input.consume(take);
        }
        Some(line)
    }

    fn replaced() -> bool {
        std::fs::read_link("/proc/self/exe").is_ok_and(|p| p.to_string_lossy().ends_with(" (deleted)"))
    }

    /// The socket systemd hands over, when it did.
    fn activated() -> Option<UnixListener> {
        let ours = std::env::var("LISTEN_PID").ok()?.parse() == Ok(std::process::id());
        let count: u32 = std::env::var("LISTEN_FDS").ok()?.parse().ok()?;
        // SAFETY: systemd's protocol: with our pid named, descriptor 3 is the socket and nobody else holds it.
        (ours && count == 1).then(|| unsafe {
            // Not handed on to the commands that get approved.
            libc::fcntl(3, libc::F_SETFD, libc::FD_CLOEXEC);
            UnixListener::from_raw_fd(3)
        })
    }

    fn serve(socket: Option<&str>, config: &Path) -> Result<(), String> {
        let (server_id, approvers, watchers) = load_config(config)?;
        let daemon = Arc::new(Daemon::new(Machine { watchers, config: config.to_path_buf() }, server_id, approvers));
        let (listener, leaves_when_idle) = match socket {
            Some(path) => {
                let _ = std::fs::remove_file(path);
                let listener = UnixListener::bind(path).map_err(|e| format!("{path}: {e}"))?;
                std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o660))
                    .map_err(|e| e.to_string())?;
                (listener, false)
            }
            None => (activated().ok_or("no socket: give --socket")?, true),
        };
        listener.set_nonblocking(true).map_err(|e| e.to_string())?;

        let open: Arc<Mutex<HashMap<u32, usize>>> = Arc::default();
        let mut quiet_since = Instant::now();
        loop {
            // An update put a new program in our place: leave when nothing is under way, the socket starts it.
            if leaves_when_idle && replaced() {
                // Nothing new is taken on, so a queue of requests can't keep the old program here.
                daemon.close();
                if !daemon.busy() {
                    return Ok(());
                }
            }
            let stream = match listener.accept() {
                Ok((stream, _)) => stream,
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    if !open.lock().unwrap_or_else(|e| e.into_inner()).is_empty() {
                        quiet_since = Instant::now();
                    } else if leaves_when_idle && quiet_since.elapsed() > IDLE {
                        return Ok(());
                    }
                    std::thread::sleep(Duration::from_millis(100));
                    continue;
                }
                Err(e) => return Err(e.to_string()),
            };
            let Ok(uid) = peer_uid(&stream) else { continue };
            {
                let mut open = open.lock().unwrap_or_else(|e| e.into_inner());
                let all: usize = open.values().sum();
                let mine = open.entry(uid).or_insert(0);
                if all >= CONNECTIONS || *mine >= PER_USER {
                    continue;
                }
                *mine += 1;
            }
            let (daemon, open) = (daemon.clone(), open.clone());
            std::thread::spawn(move || {
                // Someone who stops reading must not hold a thread for good.
                let _ = stream.set_nonblocking(false);
                let _ = stream.set_write_timeout(Some(Duration::from_secs(30)));
                if let Ok(input) = stream.try_clone() {
                    // A connection that says nothing doesn't keep its place.
                    let mut input = BufReader::new(input);
                    if let Some(first) = first_line(&stream, &mut input) {
                        let _ = stream.set_read_timeout(None);
                        daemon.serve(uid, Cursor::new(first).chain(input), &stream);
                    }
                }
                let _ = stream.shutdown(Shutdown::Both);
                let mut open = open.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(n) = open.get_mut(&uid) {
                    *n -= 1;
                    if *n == 0 {
                        open.remove(&uid);
                    }
                }
            });
        }
    }
}
