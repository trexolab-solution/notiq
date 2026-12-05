//! `notiq ssh-proxy <name>`: what ssh.exe starts as its `ProxyCommand`. No window, no vault, no secrets: it joins
//! ssh's stdin/stdout to the running Notiq app and copies bytes.

use std::io::{Read, Write};
use std::net::{Shutdown, TcpStream};
use std::time::Duration;

/// `<exe> ssh-proxy <name>`
pub fn wanted(args: &[String]) -> Option<&str> {
    match args {
        [_, mode, name] if mode == super::PROXY_ARG => Some(name),
        _ => None,
    }
}

/// Runs until either side closes. Returns the process exit code; what went wrong is written to stderr, which ssh shows.
pub fn run(name: &str) -> i32 {
    match connect(name) {
        Ok(stream) => pipe(stream),
        Err(e) => {
            eprintln!("Notiq: {e}");
            1
        }
    }
}

fn connect(name: &str) -> Result<TcpStream, String> {
    const NOT_RUNNING: &str = "Open Notiq first (and turn on terminal access for this server).";
    if !crate::ssh_config_file::valid_alias(name) {
        return Err("That terminal name isn't valid.".into());
    }
    let dir = crate::autofill::data_dir_plain().ok_or(NOT_RUNNING)?;
    let doc = std::fs::read_to_string(dir.join(super::IPC_FILE)).map_err(|_| NOT_RUNNING)?;
    let ipc: super::Ipc = serde_json::from_str(&doc).map_err(|_| NOT_RUNNING)?;
    let mut stream = TcpStream::connect(("127.0.0.1", ipc.port)).map_err(|_| NOT_RUNNING)?;
    let _ = stream.set_nodelay(true);
    let hello = serde_json::json!({ "token": ipc.token, "alias": name });
    writeln!(stream, "{hello}").map_err(|_| NOT_RUNNING)?;

    // One line back, read a byte at a time so nothing of the SSH stream after it is taken.
    stream.set_read_timeout(Some(Duration::from_secs(10))).ok();
    let (mut line, mut byte) = (Vec::new(), [0u8; 1]);
    while line.len() < 64 {
        stream.read_exact(&mut byte).map_err(|_| NOT_RUNNING)?;
        if byte[0] == b'\n' {
            break;
        }
        line.push(byte[0]);
    }
    stream.set_read_timeout(None).ok();
    if line != super::HELLO_OK.as_bytes() {
        return Err(NOT_RUNNING.into());
    }
    Ok(stream)
}

fn pipe(stream: TcpStream) -> i32 {
    let Ok(mut up) = stream.try_clone() else { return 1 };
    std::thread::spawn(move || {
        let mut stdin = std::io::stdin().lock();
        copy(&mut stdin, &mut up);
        let _ = up.shutdown(Shutdown::Write);
    });
    let mut down = stream;
    let mut stdout = std::io::stdout().lock();
    copy(&mut down, &mut stdout);
    0
}

/// Like `io::copy`, but flushes every piece: ssh waits for each one.
fn copy(from: &mut impl Read, to: &mut impl Write) {
    let mut buf = [0u8; 32 * 1024];
    loop {
        match from.read(&mut buf) {
            Ok(0) => return,
            Ok(n) => {
                if to.write_all(&buf[..n]).and_then(|()| to.flush()).is_err() {
                    return;
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            Err(_) => return,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_exact_form_is_the_proxy() {
        let args = |a: &[&str]| a.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(wanted(&args(&["notiq", "ssh-proxy", "web-1"])), Some("web-1"));
        assert_eq!(wanted(&args(&["notiq", "ssh-proxy"])), None);
        assert_eq!(wanted(&args(&["notiq", "ssh-proxy", "a", "b"])), None);
        assert_eq!(wanted(&args(&["notiq", "C:\\notes\\ssh-proxy.md"])), None);
    }
}
