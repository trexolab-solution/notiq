use super::*;
use russh::client;
use russh::keys::{HashAlg, PublicKeyOrCertificate};
use russh::server::{self, Msg, Session};
use russh::{Channel, ChannelId, ChannelMsg};
use std::sync::atomic::AtomicUsize;

// ── the "real server" ───────────────────────────────────────────────────

#[derive(Clone, Default)]
struct Seen {
    logins: Arc<AtomicUsize>,
    ended: Arc<AtomicUsize>,
    execs: Arc<Mutex<Vec<String>>>,
}

#[derive(Clone)]
struct Server {
    seen: Seen,
}

impl server::Handler for Server {
    type Error = russh::Error;

    async fn auth_password(&mut self, user: &str, password: &str) -> Result<server::Auth, Self::Error> {
        self.seen.logins.fetch_add(1, Ordering::SeqCst);
        Ok(if user == "alice" && password == "test-only" { server::Auth::Accept } else { server::Auth::reject() })
    }

    async fn channel_open_session(&mut self, _c: Channel<Msg>, reply: server::ChannelOpenHandle, _s: &mut Session) -> Result<(), Self::Error> {
        reply.accept().await;
        Ok(())
    }

    async fn exec_request(&mut self, id: ChannelId, data: &[u8], session: &mut Session) -> Result<(), Self::Error> {
        self.seen.execs.lock().unwrap().push(String::from_utf8_lossy(data).into_owned());
        session.channel_success(id)?;
        if data == b"wait" { return Ok(()); }
        session.data(id, b"from the server\n".to_vec())?;
        session.exit_status_request(id, 3)?;
        session.eof(id)?;
        session.close(id)?;
        Ok(())
    }

    async fn channel_open_direct_tcpip(&mut self, channel: Channel<Msg>, _h: &str, _p: u32, _oa: &str, _op: u32,
                                       reply: server::ChannelOpenHandle, _s: &mut Session) -> Result<(), Self::Error> {
        reply.accept().await;
        tokio::spawn(async move {
            let mut stream = channel.into_stream();
            let mut buf = [0u8; 4];
            if stream.read_exact(&mut buf).await.is_ok() {
                buf.reverse();
                let _ = stream.write_all(&buf).await;
            }
        });
        Ok(())
    }
}

async fn start_server() -> (u16, String, Seen) {
    let made = crate::ssh_keygen::generate(crate::ssh_keygen::Kind::Ed25519, None, "").unwrap();
    let key = PrivateKey::from_openssh(&made.private_key).unwrap();
    let fp = key.public_key().fingerprint(HashAlg::Sha256).to_string();
    let config = Arc::new(server::Config { keys: vec![key], auth_rejection_time: Duration::from_millis(1), ..Default::default() });
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let seen = Seen::default();
    let handler = Server { seen: seen.clone() };
    tokio::spawn(async move {
        loop {
            let Ok((stream, _)) = listener.accept().await else { return };
            let (config, handler) = (config.clone(), handler.clone());
            tokio::spawn(async move {
                let ended = handler.seen.ended.clone();
                if let Ok(running) = server::run_stream(config, stream, handler).await { let _ = running.await; }
                ended.fetch_add(1, Ordering::SeqCst);
            });
        }
    });
    (port, fp, seen)
}

// ── the relay's gate, and the part ssh.exe plays ────────────────────────

fn connect_to(port: u16, pinned: Option<String>) -> Connect {
    Connect {
        title: "test".into(), host: "127.0.0.1".into(), port, user: "alice".into(), jump: None, pinned_fp: pinned,
        auth: crate::ssh_connect::Auth::Password, key: None, passphrase: None, password: Some(Zeroizing::new("test-only".into())),
    }
}

fn temp_known() -> (KnownHosts, PathBuf) {
    let dir = std::env::temp_dir().join(format!("notiq-term-{:x}", rand::random::<u64>()));
    (KnownHosts::new(dir.join("hosts.json")), dir)
}

struct TestGate {
    allow: Option<(u16, String)>,
    on: Arc<AtomicBool>,
}

impl relay::Gate for TestGate {
    async fn open(&self) -> Result<relay::Upstream, String> {
        let Some((port, fp)) = self.allow.clone() else { return Err("Not allowed in Notiq.\x1b[31m".into()) };
        let (known, _dir) = temp_known();
        sign_in(|| Ok(connect_to(port, Some(fp.clone()))), &known, |_| async { Err("asked".to_string()) }).await
    }

    fn still_on(&self) -> bool {
        self.on.load(Ordering::SeqCst)
    }
}

#[derive(Clone, Default)]
struct Ssh {
    banner: Arc<Mutex<String>>,
}

impl client::Handler for Ssh {
    type Error = russh::Error;

    async fn check_server_key(&mut self, _key: &PublicKeyOrCertificate) -> Result<bool, Self::Error> {
        Ok(true)
    }

    async fn auth_banner(&mut self, banner: &str, _s: &mut client::Session) -> Result<(), Self::Error> {
        self.banner.lock().unwrap().push_str(banner);
        Ok(())
    }
}

async fn through_relay(allow: Option<(u16, String)>) -> (client::Handle<Ssh>, Ssh, Arc<AtomicBool>, watch::Sender<u64>) {
    let made = crate::ssh_keygen::generate(crate::ssh_keygen::Kind::Ed25519, None, "").unwrap();
    let key = PrivateKey::from_openssh(&made.private_key).unwrap();
    let (near, far) = tokio::io::duplex(1 << 20);
    let on = Arc::new(AtomicBool::new(true));
    let (end, ended) = watch::channel(0u64);
    tokio::spawn(relay::serve(far, key, TestGate { allow, on: on.clone() }, ended));
    let ssh = Ssh::default();
    let handle = client::connect_stream(Arc::new(client::Config::default()), near, ssh.clone()).await.unwrap();
    (handle, ssh, on, end)
}

#[tokio::test]
async fn allowed_commands_reach_the_server_and_answer() {
    let (port, fp, seen) = start_server().await;
    let (mut ssh, _, _, _end) = through_relay(Some((port, fp))).await;
    assert!(ssh.authenticate_none("whoever-ssh-says").await.unwrap().success(), "the entry's user is used, not ssh's");
    let mut ch = ssh.channel_open_session().await.unwrap();
    ch.exec(true, "uname -a").await.unwrap();
    let (mut out, mut code) = (Vec::new(), None);
    while let Some(m) = ch.wait().await {
        match m {
            ChannelMsg::Data { data } => out.extend_from_slice(&data),
            ChannelMsg::ExitStatus { exit_status } => code = Some(exit_status),
            ChannelMsg::Close => break,
            _ => {}
        }
    }
    assert_eq!((out.as_slice(), code), (&b"from the server\n"[..], Some(3)));
    assert_eq!(*seen.execs.lock().unwrap(), vec!["uname -a".to_string()]);

    // -L / -D
    let mut tunnel = ssh.channel_open_direct_tcpip("127.0.0.1", 80, "127.0.0.1", 0).await.unwrap().into_stream();
    tunnel.write_all(b"abcd").await.unwrap();
    let mut back = [0u8; 4];
    tunnel.read_exact(&mut back).await.unwrap();
    assert_eq!(&back, b"dcba");

    // -R is refused
    assert!(ssh.tcpip_forward("127.0.0.1", 12345).await.is_err());
}

#[tokio::test]
async fn a_refusal_reaches_ssh_and_nothing_else_works() {
    let (_, _, seen) = start_server().await;
    let (mut ssh, said, _, _end) = through_relay(None).await;
    assert!(!ssh.authenticate_none("x").await.unwrap().success());
    // No other way in either (the connection may already be closed, which is as good).
    assert!(!ssh.authenticate_password("x", "anything").await.is_ok_and(|r| r.success()));
    let banner = said.banner.lock().unwrap().clone();
    assert!(banner.contains("Not allowed in Notiq."), "{banner:?}");
    assert!(!banner.contains('\x1b'), "no control characters toward the terminal");
    assert!(ssh.channel_open_session().await.is_err());
    assert_eq!(seen.logins.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn turning_access_off_ends_the_connection() {
    let (port, fp, _) = start_server().await;
    let (mut ssh, _, _, end) = through_relay(Some((port, fp.clone()))).await;
    assert!(ssh.authenticate_none("x").await.unwrap().success());
    end.send_modify(|n| *n += 1);
    let gone = tokio::time::timeout(Duration::from_secs(10), async { while !ssh.is_closed() { tokio::time::sleep(Duration::from_millis(50)).await; } });
    assert!(gone.await.is_ok(), "everything ends");

    let (mut ssh, _, on, _end) = through_relay(Some((port, fp))).await;
    assert!(ssh.authenticate_none("x").await.unwrap().success());
    on.store(false, Ordering::SeqCst);
    let gone = tokio::time::timeout(Duration::from_secs(10), async { while !ssh.is_closed() { tokio::time::sleep(Duration::from_millis(50)).await; } });
    assert!(gone.await.is_ok(), "its entry was turned off");
}

#[tokio::test]
async fn the_server_connection_ends_when_ssh_leaves() {
    let (port, fp, seen) = start_server().await;
    let (mut ssh, _, _, _end) = through_relay(Some((port, fp))).await;
    assert!(ssh.authenticate_none("x").await.unwrap().success());
    // A command that never finishes, and ssh goes away without closing it.
    let ch = ssh.channel_open_session().await.unwrap();
    ch.exec(true, "wait").await.unwrap();
    let ran = tokio::time::timeout(Duration::from_secs(5), async { while seen.execs.lock().unwrap().is_empty() { tokio::time::sleep(Duration::from_millis(20)).await; } });
    assert!(ran.await.is_ok());
    ssh.disconnect(russh::Disconnect::ByApplication, "", "").await.unwrap();
    let gone = tokio::time::timeout(Duration::from_secs(10), async { while seen.ended.load(Ordering::SeqCst) == 0 { tokio::time::sleep(Duration::from_millis(50)).await; } });
    assert!(gone.await.is_ok(), "nothing stays signed in to the server");
}

#[test]
fn turning_off_holds_even_when_the_ssh_config_cannot_be_changed() {
    let root = std::env::temp_dir().join(format!("notiq-off-{:x}", rand::random::<u64>()));
    let (data, ssh) = (root.join("data"), root.join("ssh"));
    std::fs::create_dir_all(&ssh).unwrap();
    let mut s = Settings { vault_id: "aa".into(), enabled: true, ..Default::default() };
    s.entries.insert("e1".into(), Item { alias: "web".into(), last_connected: None });
    s.save(&data).unwrap();
    // Not Notiq's file: removing from it is refused.
    std::fs::write(ssh.join("notiq_config"), "edited by hand\n").unwrap();

    let mut ended = false;
    assert!(turn_off(&data, &ssh, || ended = true).unwrap_err().contains("is off"));
    let after = Settings::load(&data);
    assert!(ended && !after.enabled);
    assert_eq!(after.entries.len(), 1, "the name is kept to remove its lines later");

    assert!(turn_off_entry(&data, &ssh, s.clone(), "e1").is_err());
    assert!(Settings::load(&data).entries.is_empty());

    std::fs::remove_file(ssh.join("notiq_config")).unwrap();
    s.save(&data).unwrap();
    assert!(turn_off(&data, &ssh, || {}).is_ok());
    assert!(Settings::load(&data).entries.is_empty());
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn a_remembered_approval_is_for_one_target_only() {
    let mut c = connect_to(22, None);
    let before = target_text(&c);
    c.user = "root".into();
    assert_ne!(remember_key("e1", &before), remember_key("e1", &target_text(&c)));
}

#[tokio::test]
async fn a_new_server_is_asked_about_once_and_a_refusal_stops_before_signing_in() {
    let (port, fp, seen) = start_server().await;
    let (known, dir) = temp_known();
    let asked = Arc::new(Mutex::new(Vec::new()));
    let log = asked.clone();
    let refused = sign_in(|| Ok(connect_to(port, None)), &known, move |h| { log.lock().unwrap().push(h.fp); async { Err("no".to_string()) } }).await;
    assert_eq!(refused.err().as_deref(), Some("no"));
    assert_eq!(*asked.lock().unwrap(), vec![fp.clone()]);
    assert_eq!(seen.logins.load(Ordering::SeqCst), 0);

    assert!(sign_in(|| Ok(connect_to(port, None)), &known, |_| async { Ok(()) }).await.is_ok());
    // Trusted from then on: nobody is asked again.
    assert!(sign_in(|| Ok(connect_to(port, None)), &known, |_| async { Err("asked again".to_string()) }).await.is_ok());

    // A changed key is refused, not asked about.
    known.remember("127.0.0.1", port, "ssh-ed25519", "SHA256:another").unwrap();
    let changed = sign_in(|| Ok(connect_to(port, None)), &known, |_| async { Ok(()) }).await.err().unwrap();
    assert!(changed.contains("CHANGED"), "{changed}");
    let _ = std::fs::remove_dir_all(dir);
}

// ── with the real ssh.exe, the built program and a real server ──────────

struct KeyGate {
    port: u16,
    key: String,
    fp: String,
}

impl relay::Gate for KeyGate {
    async fn open(&self) -> Result<relay::Upstream, String> {
        let (known, dir) = temp_known();
        let connect = || {
            Ok(Connect {
                user: "root".into(), auth: crate::ssh_connect::Auth::Key, password: None,
                key: Some(Zeroizing::new(self.key.clone())), ..connect_to(self.port, Some(self.fp.clone()))
            })
        };
        let up = sign_in(connect, &known, |_| async { Err("asked".to_string()) }).await;
        let _ = std::fs::remove_dir_all(dir);
        up
    }

    fn still_on(&self) -> bool {
        true
    }
}

/// `NOTIQ_E2E_EXE` (a built notiq.exe), `NOTIQ_E2E_PORT` (sshd on this PC, user root), `NOTIQ_E2E_KEY` (key file it
/// accepts) and `NOTIQ_E2E_FP` (its host key). Run: `cargo test --lib real_ssh -- --ignored --nocapture`.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a real SSH server and the built program"]
async fn real_ssh_end_to_end() {
    let var = |n: &str| std::env::var(n).unwrap_or_else(|_| panic!("set {n}"));
    let exe = PathBuf::from(var("NOTIQ_E2E_EXE"));
    let (port, fp) = (var("NOTIQ_E2E_PORT").parse::<u16>().unwrap(), var("NOTIQ_E2E_FP"));
    let key = std::fs::read_to_string(var("NOTIQ_E2E_KEY")).unwrap();

    // The app's side, with the data folder a debug build of the program looks in, under a throwaway APPDATA.
    let root = std::env::temp_dir().join(format!("notiq e2e {:x}", rand::random::<u32>()));
    let data = root.join(crate::profile::identifier());
    let host = host_key(&data).unwrap();
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let ipc = Ipc { port: listener.local_addr().unwrap().port(), token: "e2e-token".into() };
    std::fs::write(data.join(IPC_FILE), serde_json::to_vec(&ipc).unwrap()).unwrap();
    let (_end, ended) = watch::channel(0u64);
    tokio::spawn(async move {
        loop {
            let (mut stream, _) = listener.accept().await.unwrap();
            let (host, ended, key, fp) = (host.clone(), ended.clone(), key.clone(), fp.clone());
            tokio::spawn(async move {
                if matches!(greet(&mut stream, "e2e-token").await, Some(Greeting::Ssh(alias)) if alias == "e2e") {
                    relay::serve(stream, host, KeyGate { port, key, fp }, ended).await;
                }
            });
        }
    });

    // The block exactly as the app writes it.
    let block = crate::ssh_config_file::HostBlock {
        alias: "e2e".into(), user: "root".into(), proxy_exe: exe, known_hosts: data.join(KNOWN_FILE),
    };
    let config = root.join("config");
    std::fs::write(&config, crate::ssh_config_file::render(&block).unwrap()).unwrap();

    let run = |program: &str, args: Vec<String>| {
        let mut c = std::process::Command::new(format!("C:\\Windows\\System32\\OpenSSH\\{program}.exe"));
        c.arg("-F").arg(&config).args(["-o", "BatchMode=yes"]).args(args).env("APPDATA", &root);
        let out = c.output().unwrap();
        (out.status.code(), String::from_utf8_lossy(&out.stdout).into_owned(), String::from_utf8_lossy(&out.stderr).into_owned())
    };
    let args = |a: &[&str]| a.iter().map(|s| s.to_string()).collect::<Vec<_>>();

    let (code, out, err) = run("ssh", args(&["e2e", "whoami"]));
    println!("whoami: {code:?} {out:?} {err:?}");
    assert_eq!((code, out.trim()), (Some(0), "root"));
    assert_eq!(run("ssh", args(&["e2e", "exit 7"])).0, Some(7));

    let big: Vec<u8> = (0..4 * 1024 * 1024).map(|i| (i % 251) as u8).collect();
    let (up, down) = (root.join("up.bin"), root.join("down.bin"));
    std::fs::write(&up, &big).unwrap();
    let (code, _, err) = run("scp", vec!["-q".into(), up.display().to_string(), "e2e:/root/e2e.bin".into()]);
    println!("scp up: {code:?} {err:?}");
    assert_eq!(code, Some(0));
    assert_eq!(run("scp", vec!["-q".into(), "e2e:/root/e2e.bin".into(), down.display().to_string()]).0, Some(0));
    assert_eq!(std::fs::read(&down).unwrap(), big);
    assert_eq!(run("ssh", args(&["e2e", "rm /root/e2e.bin"])).0, Some(0));

    // Six at once, and a name the app doesn't answer for.
    std::thread::scope(|s| {
        let all: Vec<_> = (0..6).map(|n| s.spawn(move || (n, run("ssh", args(&["e2e", &format!("sleep 1; echo n{n}")]))))).collect();
        for t in all {
            let (n, (code, out, _)) = t.join().unwrap();
            assert_eq!((code, out.trim().to_string()), (Some(0), format!("n{n}")));
        }
    });
    let _ = std::fs::remove_dir_all(&root);
}

/// The reason for a refusal has to show in the terminal.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs ssh.exe and the built program"]
async fn real_ssh_shows_why_it_was_refused() {
    let exe = PathBuf::from(std::env::var("NOTIQ_E2E_EXE").expect("set NOTIQ_E2E_EXE"));
    let root = std::env::temp_dir().join(format!("notiq e2e no {:x}", rand::random::<u32>()));
    let data = root.join(crate::profile::identifier());
    let host = host_key(&data).unwrap();
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let ipc = Ipc { port: listener.local_addr().unwrap().port(), token: "t".into() };
    std::fs::write(data.join(IPC_FILE), serde_json::to_vec(&ipc).unwrap()).unwrap();
    let (_end, ended) = watch::channel(0u64);
    tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        greet(&mut stream, "t").await.unwrap();
        relay::serve(stream, host, TestGate { allow: None, on: Arc::new(AtomicBool::new(true)) }, ended).await;
    });
    let block = crate::ssh_config_file::HostBlock {
        alias: "e2e".into(), user: "root".into(), proxy_exe: exe, known_hosts: data.join(KNOWN_FILE),
    };
    let config = root.join("config");
    std::fs::write(&config, crate::ssh_config_file::render(&block).unwrap()).unwrap();
    // Without BatchMode, as a person types it: ssh must give up by itself, with no password prompt.
    let mut child = std::process::Command::new("C:\\Windows\\System32\\OpenSSH\\ssh.exe")
        .arg("-F").arg(&config).args(["e2e", "whoami"]).env("APPDATA", &root)
        .stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped())
        .spawn().unwrap();
    let started = Instant::now();
    while child.try_wait().unwrap().is_none() {
        if started.elapsed() > Duration::from_secs(30) {
            let _ = child.kill();
            panic!("ssh is still waiting: it asked for something");
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    let out = child.wait_with_output().unwrap();
    let err = String::from_utf8_lossy(&out.stderr);
    println!("refused: {:?} {err:?}", out.status.code());
    assert_ne!(out.status.code(), Some(0));
    assert!(err.contains("Not allowed in Notiq."), "{err}");
    assert!(!err.to_lowercase().contains("password:"));
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn only_the_token_and_a_plain_name_get_in() {
    let line = |t: &str, a: &str| serde_json::json!({ "token": t, "alias": a }).to_string();
    assert_eq!(read_hello(line("secret", "web-1").as_bytes(), "secret").as_deref(), Some("web-1"));
    assert_eq!(read_hello(line("secreT", "web-1").as_bytes(), "secret"), None);
    assert_eq!(read_hello(line("", "web-1").as_bytes(), "secret"), None);
    assert_eq!(read_hello(line("secret", "../x").as_bytes(), "secret"), None);
    assert_eq!(read_hello(b"GET / HTTP/1.1", "secret"), None);
}

#[test]
fn names_stand_for_entries_only_while_on_and_only_for_this_vault() {
    let mut s = Settings { vault_id: "aa".into(), enabled: true, ..Default::default() };
    s.entries.insert("e1".into(), Item { alias: "web".into(), last_connected: None });
    assert_eq!(s.id_of("web"), Some("e1"));
    assert_eq!(s.id_of("other"), None);
    assert_eq!(s.clone().of("bb").id_of("web"), None, "another vault starts with it off");
    s.enabled = false;
    assert_eq!(s.id_of("web"), None);
    // What is saved can't carry more than this: nothing from a synced entry turns it on.
    let parsed: Settings = serde_json::from_str(r#"{"vault_id":"aa","entries":{"e1":{"alias":"web","user":"x"}},"host":"y"}"#).unwrap();
    assert!(!parsed.enabled);
}

#[test]
fn suggested_names_are_plain_and_not_taken() {
    let mut s = Settings { enabled: true, ..Default::default() };
    assert_eq!(suggest_alias("Demo VPS 2", &s, "me"), "demo-vps-2");
    assert_eq!(suggest_alias("  --- ", &s, "me"), "server");
    assert_eq!(suggest_alias("ü Prod/DB", &s, "me"), "prod-db");
    s.entries.insert("other".into(), Item { alias: "web".into(), last_connected: None });
    assert_eq!(suggest_alias("web", &s, "me"), "web-2");
    assert_eq!(suggest_alias("github.com", &s, "me"), "github-com", "never a real host's name");
    for name in ["Demo VPS 2", "_x", "a".repeat(200).as_str()] {
        assert!(crate::ssh_config_file::valid_alias(&suggest_alias(name, &s, "me")));
    }
}

#[test]
fn a_few_refusals_in_a_row_pause_the_questions() {
    let mut a = Asking::default();
    let now = Instant::now();
    for _ in 0..DENIALS {
        assert!(!a.cooling("web", now));
        a.note("web", false, now);
    }
    assert!(a.cooling("web", now));
    assert!(!a.cooling("db", now));
    assert!(!a.cooling("web", now + COOLDOWN));
    a.note("web", true, now);
    assert!(!a.cooling("web", now));
}

#[tokio::test]
async fn ssh_leaving_while_the_person_is_asked_is_noticed() {
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let ssh = tokio::net::TcpStream::connect(listener.local_addr().unwrap()).await.unwrap();
    let (_stream, watch) = twice(listener.accept().await.unwrap().0).unwrap();
    assert!(tokio::time::timeout(Duration::from_secs(1), left(&watch)).await.is_err(), "still there");
    drop(ssh);
    assert!(tokio::time::timeout(Duration::from_secs(5), left(&watch)).await.is_ok());
}

#[tokio::test]
async fn a_refused_connection_that_stays_is_let_go() {
    let (mut ssh, _, _, _end) = through_relay(None).await;
    assert!(!ssh.authenticate_none("x").await.unwrap().success());
    let gone = tokio::time::timeout(Duration::from_secs(15), async { while !ssh.is_closed() { tokio::time::sleep(Duration::from_millis(100)).await; } });
    assert!(gone.await.is_ok(), "it must not hold a slot");
}

// ── tunnels ─────────────────────────────────────────────────────────────

async fn signed_in(port: u16, fp: String) -> Arc<relay::Upstream> {
    let (known, _dir) = temp_known();
    let up = sign_in(|| Ok(connect_to(port, Some(fp.clone()))), &known, |_| async { Err("asked".to_string()) }).await.unwrap();
    Arc::new(up)
}

fn tunnel_to(host: &str, port: u16) -> tunnel::Cfg {
    tunnel::Cfg { local_port: 0, host: host.into(), port }
}

#[tokio::test]
async fn a_tunnel_carries_a_local_connection_to_the_server_and_ends_with_it() {
    let (port, fp, seen) = start_server().await;
    let up = signed_in(port, fp).await;
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let local = listener.local_addr().unwrap().port();
    assert!(local_only(&listener), "only this PC can reach it");
    let (stop, stopped) = watch::channel(false);
    let note = Arc::<Mutex<Option<String>>>::default();
    let ended = tokio::spawn(tunnel::serve_local(listener, up, tunnel_to("localhost", 5432), stopped, note.clone(), Arc::new(|| {})));

    let mut client = tokio::net::TcpStream::connect(("127.0.0.1", local)).await.unwrap();
    client.write_all(b"abcd").await.unwrap();
    let mut back = [0u8; 4];
    client.read_exact(&mut back).await.unwrap();
    assert_eq!(&back, b"dcba");
    assert!(note.lock().unwrap().is_none());

    stop.send(true).unwrap();
    assert_eq!(tokio::time::timeout(Duration::from_secs(5), ended).await.unwrap().unwrap(), None);
    // The server connection went with it, and the port is free again.
    let waited = tokio::time::Instant::now();
    while seen.ended.load(Ordering::SeqCst) == 0 && waited.elapsed() < Duration::from_secs(5) {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(seen.ended.load(Ordering::SeqCst), 1);
    assert!(tokio::net::TcpListener::bind(("127.0.0.1", local)).await.is_ok());
}

#[tokio::test]
async fn adding_a_tunnel_preserves_an_open_stream_even_when_a_port_is_busy() {
    let (port, fp, _seen) = start_server().await;
    let up = signed_in(port, fp).await;
    let t = tunnel::Tunnels::default();
    let first = t.attach_for_test("a", up.clone(), tunnel_to("localhost", 4630)).await.unwrap();
    let mut client = tokio::net::TcpStream::connect(("127.0.0.1", first)).await.unwrap();
    client.write_all(b"ab").await.unwrap();
    let busy = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let mut cfg = tunnel_to("localhost", 4631);
    cfg.local_port = busy.local_addr().unwrap().port();
    assert!(t.attach_for_test("a", up.clone(), cfg).await.is_err());
    let second = t.attach_for_test("a", up, tunnel_to("localhost", 4631)).await.unwrap();
    assert_eq!(t.ports_for_test("a").unwrap(), vec![first, second]);
    let mut other = tokio::net::TcpStream::connect(("127.0.0.1", second)).await.unwrap();
    other.write_all(b"abcd").await.unwrap();
    let mut back = [0; 4];
    other.read_exact(&mut back).await.unwrap();
    assert_eq!(&back, b"dcba");
    t.close_one("a", second);
    client.write_all(b"cd").await.unwrap();
    client.read_exact(&mut back).await.unwrap();
    assert_eq!(&back, b"dcba");
    t.stop_on_lock();
    assert!(t.ports_for_test("a").is_none());
}

#[tokio::test]
async fn several_tunnels_share_one_server_connection_and_end_together() {
    let (port, fp, seen) = start_server().await;
    let up = signed_in(port, fp).await;
    let mut forwards = Vec::new();
    let mut locals = Vec::new();
    for server_port in [4630u16, 4631] {
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        locals.push(listener.local_addr().unwrap().port());
        forwards.push((listener, tunnel_to("localhost", server_port), Arc::<Mutex<Option<String>>>::default(), watch::channel(false).1));
    }
    let (stop, stopped) = watch::channel(false);
    let ended = tokio::spawn(tunnel::serve_many(forwards, up, stopped, Arc::new(|| {})));

    for local in &locals {
        let mut client = tokio::net::TcpStream::connect(("127.0.0.1", *local)).await.unwrap();
        client.write_all(b"abcd").await.unwrap();
        let mut back = [0u8; 4];
        client.read_exact(&mut back).await.unwrap();
        assert_eq!(&back, b"dcba");
    }

    stop.send(true).unwrap();
    assert_eq!(tokio::time::timeout(Duration::from_secs(5), ended).await.unwrap().unwrap(), None);
    // One server connection carried both, it closed once, and both ports are free again.
    let waited = tokio::time::Instant::now();
    while seen.ended.load(Ordering::SeqCst) == 0 && waited.elapsed() < Duration::from_secs(5) {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(seen.ended.load(Ordering::SeqCst), 1);
    for local in locals { assert!(tokio::net::TcpListener::bind(("127.0.0.1", local)).await.is_ok()); }
}

#[tokio::test]
async fn a_port_still_closing_from_the_run_being_replaced_is_waited_for() {
    let held = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = held.local_addr().unwrap().port();
    // A new tunnel (not a replacement) is told at once; a replacement waits for the old one to let go.
    assert!(tunnel::bind_after_for_test(port, false).await.unwrap_err().contains("already in use"));
    let late = tokio::spawn(async move { tokio::time::sleep(Duration::from_millis(400)).await; drop(held); });
    assert!(tunnel::bind_after_for_test(port, true).await.is_ok());
    late.await.unwrap();
}

#[test]
fn one_of_several_tunnels_can_be_closed_and_the_last_one_ends_the_run() {
    let t = tunnel::Tunnels::default();
    let f = |l: u16| tunnel::Cfg { local_port: l, host: "localhost".into(), port: 80 };
    t.begin_many_for_test("e", vec![f(4630), f(4631), f(4632)]).unwrap();
    t.close_one_for_test("e", 4631);
    assert_eq!(t.ports_for_test("e"), Some(vec![4630, 4632]));
    t.close_one_for_test("e", 9999); // not one of them
    assert_eq!(t.ports_for_test("e"), Some(vec![4630, 4632]));
    t.close_one_for_test("e", 4630);
    t.close_one_for_test("e", 4632);
    assert_eq!(t.ports_for_test("e"), None);
}

#[tokio::test]
async fn closing_one_tunnel_frees_its_port_and_the_other_keeps_working() {
    let (port, fp, _seen) = start_server().await;
    let up = signed_in(port, fp).await;
    let mut forwards = Vec::new();
    let mut locals = Vec::new();
    let mut shuts = Vec::new();
    for server_port in [4630u16, 4631] {
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        locals.push(listener.local_addr().unwrap().port());
        let (shut, shut_rx) = watch::channel(false);
        shuts.push(shut);
        forwards.push((listener, tunnel_to("localhost", server_port), Arc::<Mutex<Option<String>>>::default(), shut_rx));
    }
    let (stop, stopped) = watch::channel(false);
    let ended = tokio::spawn(tunnel::serve_many(forwards, up, stopped, Arc::new(|| {})));

    shuts[0].send(true).unwrap();
    let waited = tokio::time::Instant::now();
    while tokio::net::TcpListener::bind(("127.0.0.1", locals[0])).await.is_err() && waited.elapsed() < Duration::from_secs(5) {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(tokio::net::TcpListener::bind(("127.0.0.1", locals[0])).await.is_ok(), "the closed one gave its port back");
    let mut client = tokio::net::TcpStream::connect(("127.0.0.1", locals[1])).await.unwrap();
    client.write_all(b"abcd").await.unwrap();
    let mut back = [0u8; 4];
    client.read_exact(&mut back).await.unwrap();
    assert_eq!(&back, b"dcba");

    stop.send(true).unwrap();
    assert_eq!(tokio::time::timeout(Duration::from_secs(5), ended).await.unwrap().unwrap(), None);
}

#[test]
fn a_set_of_tunnels_is_checked_as_a_whole_and_an_old_saved_one_is_kept() {
    let f = |l: u16, p: u16| tunnel::Cfg { local_port: l, host: "localhost".into(), port: p };
    assert_eq!(tunnel::clean_all_for_test(vec![f(4630, 4630), f(4631, 4631)]).unwrap().len(), 2);
    assert!(tunnel::clean_all_for_test(vec![]).unwrap_err().contains("at least one"));
    assert!(tunnel::clean_all_for_test(vec![f(8080, 1), f(8080, 2)]).unwrap_err().contains("used by two tunnels"));
    let many: Vec<_> = (1..=32).map(|i| f(9000 + i, 80)).collect();
    assert_eq!(tunnel::clean_all_for_test(many).unwrap().len(), 32);
    let too_many: Vec<_> = (1..=33).map(|i| f(9000 + i, 80)).collect();
    assert!(tunnel::clean_all_for_test(too_many).unwrap_err().contains("up to 32"));
    assert!(tunnel::clean_all_for_test(vec![f(8080, 1), tunnel::Cfg { local_port: 9, host: "a b".into(), port: 1 }]).is_err());

    // What an older Notiq saved (one tunnel, flat) becomes the first of the list; the new shape reads back as it is.
    let old = tunnel::saved_from_json_for_test(r#"{"localPort":8080,"host":"localhost","port":3000,"last_connected":5}"#);
    assert_eq!(old, vec![f(8080, 3000)]);
    let new = tunnel::saved_from_json_for_test(r#"{"forwards":[{"localPort":1,"host":"h","port":2},{"localPort":3,"host":"h","port":4}],"last_connected":null}"#);
    assert_eq!(new.len(), 2);
}

fn local_only(listener: &tokio::net::TcpListener) -> bool {
    listener.local_addr().is_ok_and(|a| a.ip().is_loopback())
}

#[tokio::test]
async fn a_tunnel_says_why_when_the_server_goes_away() {
    let (port, fp, _seen) = start_server().await;
    let up = signed_in(port, fp).await;
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let (_stop, stopped) = watch::channel(false);
    let ended = tokio::spawn(tunnel::serve_local(listener, up.clone(), tunnel_to("localhost", 1), stopped, Arc::default(), Arc::new(|| {})));
    relay::disconnect(&up).await;
    let why = tokio::time::timeout(Duration::from_secs(10), ended).await.unwrap().unwrap();
    assert_eq!(why.as_deref(), Some("The server closed the connection."));
}

#[tokio::test]
async fn a_busy_port_is_told_at_once() {
    let taken = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = taken.local_addr().unwrap().port();
    let err = tunnel::bind_for_test(port).await.unwrap_err();
    assert!(err.contains(&port.to_string()) && err.contains("already in use"), "{err}");
}

#[test]
fn tunnel_settings_are_checked_and_tidied() {
    let ok = tunnel::clean_for_test(tunnel::Cfg { local_port: 8080, host: "  localhost ".into(), port: 3000 }).unwrap();
    assert_eq!(ok, tunnel::Cfg { local_port: 8080, host: "localhost".into(), port: 3000 });
    assert_eq!(tunnel::clean_for_test(tunnel::Cfg { local_port: 1, host: "[::1]".into(), port: 80 }).unwrap().host, "::1");
    for bad in [
        tunnel::Cfg { local_port: 0, host: "localhost".into(), port: 80 },
        tunnel::Cfg { local_port: 80, host: "localhost".into(), port: 0 },
        tunnel::Cfg { local_port: 80, host: "   ".into(), port: 80 },
        tunnel::Cfg { local_port: 80, host: "a b".into(), port: 80 },
        tunnel::Cfg { local_port: 80, host: "x\r\ny".into(), port: 80 },
        tunnel::Cfg { local_port: 80, host: "a".repeat(300), port: 80 },
    ] {
        assert!(tunnel::clean_for_test(bad.clone()).is_err(), "{bad:?}");
    }
}

#[test]
fn a_new_attempt_replaces_the_old_and_a_stop_or_lock_ends_them() {
    let t = tunnel::Tunnels::default();
    let cfg = tunnel_to("localhost", 1);
    let first = t.begin_for_test("a", cfg.clone()).unwrap();
    let second = t.begin_for_test("a", cfg.clone()).unwrap();
    assert!(!t.current_for_test("a", first), "the older attempt is no longer wanted");
    assert!(t.current_for_test("a", second));
    t.begin_for_test("b", cfg).unwrap();
    t.stop_one("a");
    assert!(!t.current_for_test("a", second));
    assert!(t.current_for_test("b", 3));
    t.stop_all();
    assert!(!t.current_for_test("b", 3));
}

#[test]
fn a_lock_closes_only_the_tunnels_that_asked_for_it() {
    let t = tunnel::Tunnels::default();
    let cfg = tunnel_to("localhost", 1);
    let keeps = t.begin_for_test("keeps", cfg.clone()).unwrap();
    let closes = t.begin_closing_on_lock_for_test("closes", cfg).unwrap();
    t.stop_on_lock();
    assert!(t.current_for_test("keeps", keeps), "a tunnel started to survive the lock goes on");
    assert!(!t.current_for_test("closes", closes), "one started to close with the lock is gone");
}

#[test]
fn a_removed_entry_gives_up_its_terminal_name() {
    let dir = std::env::temp_dir().join(format!("notiq-gone-{:x}", rand::random::<u64>()));
    let item = |alias: &str| Item { alias: alias.into(), last_connected: None };
    let mut s = Settings { enabled: true, ..Default::default() };
    s.entries.insert("kept".into(), item("beta"));
    s.entries.insert("gone".into(), item("alpha"));
    assert!(drop_gone(&mut s, |id| id == "kept", &dir));
    assert_eq!(s.entries.keys().collect::<Vec<_>>(), ["kept"]);
    assert_eq!(suggest_alias("Alpha", &s, "new"), "alpha");
    assert!(!drop_gone(&mut s, |id| id == "kept", &dir));
    let _ = std::fs::remove_dir_all(dir);
}
