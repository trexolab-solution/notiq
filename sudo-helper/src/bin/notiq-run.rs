//! `notiq-run [--socket PATH] -- command args…`: ask for a command to be run as root, and wait.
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
        if argv.first().is_some_and(|a| a == "--socket") && argv.len() > 1 {
            socket = argv.drain(..2).nth(1).unwrap_or(socket);
        }
        if argv.first().is_some_and(|a| a == "--") {
            argv.remove(0);
        }
        if argv.is_empty() {
            return Err("usage: notiq-run -- command [arguments]".into());
        }
        let cwd = std::env::current_dir().map_err(|e| e.to_string())?;
        let cwd = cwd.to_str().ok_or("this folder's name isn't text")?.into();

        let mut there = UnixStream::connect(&socket).map_err(|e| format!("{socket}: {e}"))?;
        let mut ask =
            serde_json::to_vec(&FromClient::Run { cwd, argv }).map_err(|e| e.to_string())?;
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
}
