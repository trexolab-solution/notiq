//! The real programs on a real Linux, with this test standing in for Notiq. Needs root; says so and passes without.

#![cfg(target_os = "linux")]

use std::io::{BufRead, BufReader, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::time::Duration;

use ed25519_dalek::SigningKey;
use notiq_sudo::linux::change_approvers;
use notiq_sudo::protocol::{FromClient, ToClient};
use notiq_sudo::{sign, Request};

struct Helper {
    child: Child,
    dir: PathBuf,
    socket: PathBuf,
}

impl Drop for Helper {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn key() -> SigningKey {
    SigningKey::from_bytes(&[5; 32])
}

fn start() -> Helper {
    let dir = std::env::temp_dir().join(format!("notiq-sudo-test-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
    let hex: String = key()
        .verifying_key()
        .to_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    for (name, text) in [("approvers", hex.as_str()), ("server_id", "test-server")] {
        std::fs::write(dir.join(name), text).unwrap();
        std::fs::set_permissions(dir.join(name), std::fs::Permissions::from_mode(0o644)).unwrap();
    }
    let socket = dir.join("s");
    let child = Command::new(env!("CARGO_BIN_EXE_notiq-sudod"))
        .arg("--socket")
        .arg(&socket)
        .arg("--config")
        .arg(&dir)
        .spawn()
        .unwrap();
    for _ in 0..200 {
        if UnixStream::connect(&socket).is_ok() {
            return Helper { child, dir, socket };
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    panic!("the helper didn't start");
}

fn ask(helper: &Helper, cwd: &Path, argv: &[&str]) -> Child {
    Command::new(env!("CARGO_BIN_EXE_notiq-run"))
        .arg("--socket")
        .arg(&helper.socket)
        .args(["--reason", "a test", "--"])
        .args(argv)
        .current_dir(cwd)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap()
}

/// What Notiq does, through the bridge it would use.
fn answer(helper: &Helper, approve: bool) -> Request {
    answer_with(helper, approve, &key()).0
}

/// The request answered, and what the helper said about the answer.
fn answer_with(helper: &Helper, approve: bool, signer: &SigningKey) -> (Request, String) {
    let mut bridge = Command::new(env!("CARGO_BIN_EXE_notiq-sudod"))
        .args(["bridge", "--socket"])
        .arg(&helper.socket)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut said = BufReader::new(bridge.stdout.take().unwrap()).lines();
    let mut to = bridge.stdin.take().unwrap();
    let request = loop {
        let line = said.next().unwrap().unwrap();
        if let ToClient::Waiting { requests } = serde_json::from_str(&line).unwrap() {
            if let Some(first) = requests.into_iter().next() {
                break first;
            }
        }
    };
    let reply = if approve {
        let signature = sign(&request, signer).to_vec();
        FromClient::Approve {
            id: request.request_id,
            signature,
        }
    } else {
        FromClient::Deny {
            id: request.request_id,
        }
    };
    writeln!(to, "{}", serde_json::to_string(&reply).unwrap()).unwrap();
    let told = loop {
        let line = said.next().unwrap().unwrap();
        if line.contains("answered") {
            break line;
        }
    };
    drop(to);
    let _ = bridge.wait();
    (request, told)
}

fn text(output: &Output) -> (String, String) {
    (
        String::from_utf8_lossy(&output.stdout).into_owned(),
        String::from_utf8_lossy(&output.stderr).into_owned(),
    )
}

#[test]
fn asked_approved_and_run_as_root() {
    // SAFETY: only reads who we are.
    if unsafe { libc::geteuid() } != 0 {
        eprintln!("skipped: needs root");
        return;
    }
    let helper = start();
    let root = Path::new("/");

    let run = ask(&helper, root, &["id", "-u"]);
    let request = answer(&helper, true);
    assert_eq!(request.argv, ["/usr/bin/id", "-u"]);
    assert_eq!(request.requester_uid, 0);
    let done = run.wait_with_output().unwrap();
    assert_eq!(
        (done.status.code(), text(&done).0.trim()),
        (Some(0), "0"),
        "{}",
        text(&done).1
    );

    let run = ask(&helper, root, &["sh", "-c", "echo no >&2; exit 7"]);
    answer(&helper, true);
    let done = run.wait_with_output().unwrap();
    assert_eq!(done.status.code(), Some(7));
    assert!(text(&done).1.ends_with("no\n"));

    // Another computer's key approves only while it is in the file.
    let other = SigningKey::from_bytes(&[6; 32]);
    let other_hex: String = other.verifying_key().to_bytes().iter().map(|b| format!("{b:02x}")).collect();
    assert!(change_approvers(&helper.dir, true, &other_hex.to_uppercase(), "laptop").is_err());
    assert!(change_approvers(&helper.dir, true, &format!("+{}", &other_hex[1..]), "laptop").is_err());
    change_approvers(&helper.dir, true, &other_hex, "laptop").unwrap();
    let run = ask(&helper, root, &["id", "-u"]);
    answer_with(&helper, true, &other);
    assert_eq!(run.wait_with_output().unwrap().status.code(), Some(0));
    change_approvers(&helper.dir, false, &other_hex, "").unwrap();
    let mine: String = key().verifying_key().to_bytes().iter().map(|b| format!("{b:02x}")).collect();
    assert!(change_approvers(&helper.dir, false, &mine, "").is_err(), "the last one went");
    let run = ask(&helper, root, &["id", "-u"]);
    assert!(answer_with(&helper, true, &other).1.contains("does not fit"));
    answer(&helper, false);
    assert_eq!(run.wait_with_output().unwrap().status.code(), Some(126));

    // The shape of the line Notiq asks for to update the helper passes the checks.
    let line = "umask 022 && cd \"$(mktemp -d /root/notiq-test.XXXXXX)\" && rmdir \"$PWD\" && echo https://github.com/a/b/v1.0/h-$a.tar.gz | sha256sum >/dev/null";
    let run = ask(&helper, root, &["/bin/sh", "-c", line]);
    answer(&helper, true);
    let done = run.wait_with_output().unwrap();
    assert_eq!(done.status.code(), Some(0), "{}", text(&done).1);

    let run = ask(&helper, root, &["id"]);
    answer(&helper, false);
    let done = run.wait_with_output().unwrap();
    assert_eq!(done.status.code(), Some(126));
    assert!(text(&done).1.contains("denied"));

    // A script of the requester's own is shown, and the reading that was shown is what runs.
    let mine = helper.dir.join("mine.sh");
    let write = |text: &str, mode: u32| {
        std::fs::write(&mine, text).unwrap();
        std::fs::set_permissions(&mine, std::fs::Permissions::from_mode(mode)).unwrap();
    };
    for argv in [vec![mine.to_str().unwrap(), "a"], vec!["sh", mine.to_str().unwrap(), "a"]] {
        write("#!/bin/sh\necho shown $1\n", 0o777);
        let run = ask(&helper, root, &argv);
        std::thread::sleep(Duration::from_millis(500));
        write("#!/bin/sh\necho swapped\n", 0o777);
        let request = answer(&helper, true);
        assert_eq!(request.script.unwrap().text, "#!/bin/sh\necho shown $1\n");
        let done = run.wait_with_output().unwrap();
        assert_eq!((done.status.code(), text(&done).0.as_str()), (Some(0), "shown a\n"), "{argv:?} {}", text(&done).1);
    }

    // Text that would be read otherwise than shown, and #! lines that bring in a second file.
    for text in [
        "#!/bin/sh /tmp/other.sh\necho\n",
        "#!/usr/bin/env /tmp/other\necho\n",
        "#!/usr/bin/cat\necho\n",
        "#!/usr/bin/python3\n# coding: raw_unicode_escape\nprint()\n",
        "#!/bin/sh\necho a\recho b\n",
    ] {
        write(text, 0o777);
        let done = ask(&helper, root, &[mine.to_str().unwrap()]).wait_with_output().unwrap();
        assert_eq!(done.status.code(), Some(126), "{text:?}");
        assert!(!self::text(&done).1.contains("nobody answered"), "{text:?} was asked about");
    }

    // Handed to perl, which would follow these lines itself.
    for text in [
        "#!/bin/sh /tmp/other.sh\n",
        "#!/bin/sh\necho\n",
        "#!/usr/bin/perl -I/tmp -MEvil\n",
        "\u{feff}#!/bin/sh\necho\n",
        "  #!/bin/sh /tmp/other.sh\n",
        ":#!/bin/sh /tmp/other.sh\n",
        "#line 1\n#!/bin/sh /tmp/other.sh\n",
        "print 1;\n# line 1\n#!/bin/sh\n",
    ] {
        write(text, 0o777);
        let done = ask(&helper, root, &["perl", mine.to_str().unwrap()]).wait_with_output().unwrap();
        assert_eq!(done.status.code(), Some(126), "{text:?}");
        assert!(!self::text(&done).1.contains("nobody answered"), "{text:?} was asked about");
    }

    // A terminal is not a file to read commands from.
    let done = ask(&helper, root, &["sh", "/dev/tty"]).wait_with_output().unwrap();
    assert!(done.status.code() == Some(126) && !text(&done).1.contains("nobody answered"));

    // Someone else's script is never asked about, nor one that is only a link to it.
    let shadow = helper.dir.join("link.sh");
    std::os::unix::fs::symlink("/etc/shadow", &shadow).unwrap();
    std::os::unix::fs::lchown(&shadow, Some(65534), Some(65534)).unwrap();
    let script = helper.dir.join("deploy.sh");
    std::fs::write(&script, "#!/bin/sh\necho hi\n").unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o777)).unwrap();
    std::os::unix::fs::chown(&script, Some(65534), Some(65534)).unwrap();
    let path = script.to_str().unwrap();
    for argv in [
        vec![path],
        vec!["sh", path],
        vec!["sh", shadow.to_str().unwrap()],
        vec!["sh", "-x", path],
        vec!["sh", "/tmp/not-there-yet.sh"],
    ] {
        let done = ask(&helper, root, &argv).wait_with_output().unwrap();
        assert_eq!(done.status.code(), Some(126), "{argv:?} {}", text(&done).1);
        assert!(!text(&done).1.contains("nobody answered"), "{argv:?} was asked about");
    }

    // Ways around the check: each is refused without asking.
    let open = helper.dir.join("open");
    std::fs::create_dir_all(open.join("data")).unwrap();
    std::fs::set_permissions(&open, std::fs::Permissions::from_mode(0o777)).unwrap();
    std::os::unix::fs::chown(open.join("data"), Some(65534), Some(65534)).unwrap();
    let glued = format!("-f{path}");
    // A pipe, a folder named like an address, and a path glued on without its first slash.
    let pipe = open.join("pipe.sh");
    assert!(Command::new("mkfifo").arg(&pipe).status().unwrap().success());
    std::fs::create_dir_all(open.join("a:")).unwrap();
    std::fs::write(open.join("a:").join("x.sh"), "echo\n").unwrap();
    std::fs::set_permissions(open.join("a:").join("x.sh"), std::fs::Permissions::from_mode(0o777)).unwrap();
    let address = format!("{}/a://x.sh", open.display());
    let relative = format!("-f{}", &path[1..]);
    let inside = format!("sh {path}");
    let data = open.join("data");
    for (cwd, argv) in [
        (open.as_path(), vec!["id"]),
        (data.as_path(), vec!["id"]),
        (root, vec!["ls", data.to_str().unwrap()]),
        (root, vec!["make", &glued]),
        (root, vec!["make", &relative]),
        (root, vec!["sh", pipe.to_str().unwrap()]),
        (root, vec!["ls", &address]),
        (root, vec!["sh", "-c", &inside]),
    ] {
        let done = ask(&helper, cwd, &argv).wait_with_output().unwrap();
        assert_eq!(done.status.code(), Some(126), "{argv:?} in {cwd:?} {}", text(&done).1);
        // Refused at once, not merely left unanswered.
        assert!(!text(&done).1.contains("nobody answered"), "{argv:?} was asked about");
    }

    std::os::unix::fs::chown(&script, Some(0), Some(0)).unwrap();
    // The same script, made root's own, can be asked for; changed to shared while waiting, it does not run.
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    let run = ask(&helper, root, &["sh", path]);
    std::thread::sleep(Duration::from_millis(500));
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o777)).unwrap();
    answer(&helper, true);
    let done = run.wait_with_output().unwrap();
    assert_eq!(done.status.code(), Some(126));
    assert_eq!(text(&done).0, "");
}
