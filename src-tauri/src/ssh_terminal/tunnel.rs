//! Tunnels from a saved SSH entry: ports on this PC (127.0.0.1 only) that lead to a host and port as the server
//! sees them, for example a database that listens on the server's localhost. One entry can have several, all on one
//! server connection (like `ssh -L a:h:p -L b:h:q`).
//!
//!  a program here ⇄ 127.0.0.1:<local port> ⇄ this app ⇄ the server ⇄ <host>:<port>
//!
//! The person starts it here, in Notiq, so there is no question to answer except a server not trusted yet. Keys and
//! passwords stay in this process. When it is started the person chooses whether it keeps running after the vault locks (the
//! default) or closes with the lock. It also ends when the person stops it, when Notiq quits, or when the server goes away. It never starts by itself, and "remote" forwarding (the other way round) does not exist.

use std::sync::atomic::{AtomicU64, Ordering as AtomicOrdering};

use tokio::net::TcpListener;
use tokio::sync::Semaphore;

use super::*;

const FILE: &str = "ssh-tunnels.json";
pub(super) const CHANGED: &str = "ssh-tunnel:changed";
/// Connections through one tunnel at a time.
const MAX_STREAMS: usize = 64;
/// Entries with tunnels running at a time.
const MAX_TUNNELS: usize = 16;
/// Ports forwarded by one entry.
pub(super) const MAX_FORWARDS: usize = 32;
const OPEN_FOR: Duration = Duration::from_secs(20);

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Cfg {
    /// The port on this PC.
    pub local_port: u16,
    /// Where the server connects to: `localhost` means the server itself.
    pub host: String,
    pub port: u16,
}

/// What is kept on this PC for each entry: its tunnels' settings. Never part of the synced vault.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(from = "SavedRaw")]
struct Saved {
    forwards: Vec<Cfg>,
    last_connected: Option<u64>,
    /// Whether the tunnels go on running after the vault locks (the person's choice; yes unless said otherwise).
    keep_on_lock: bool,
}

/// As found in the file: an older Notiq kept one tunnel's `localPort`, `host` and `port` right in the entry.
#[derive(Deserialize)]
struct SavedRaw {
    #[serde(default)]
    forwards: Vec<Cfg>,
    #[serde(default, rename = "localPort")]
    local_port: Option<u16>,
    #[serde(default)]
    host: Option<String>,
    #[serde(default)]
    port: Option<u16>,
    #[serde(default)]
    last_connected: Option<u64>,
    #[serde(default = "yes")]
    keep_on_lock: bool,
}

fn yes() -> bool { true }

impl From<SavedRaw> for Saved {
    fn from(r: SavedRaw) -> Saved {
        let mut forwards = r.forwards;
        if forwards.is_empty() {
            if let (Some(local_port), Some(host), Some(port)) = (r.local_port, r.host, r.port) {
                forwards.push(Cfg { local_port, host, port });
            }
        }
        Saved { forwards, last_connected: r.last_connected, keep_on_lock: r.keep_on_lock }
    }
}

#[derive(Serialize, Deserialize, Default, Clone, Debug)]
struct File {
    #[serde(default)]
    vault_id: String,
    #[serde(default)]
    entries: BTreeMap<String, Saved>,
}

impl File {
    fn load(dir: &Path, vault: &str) -> File {
        let file: File = std::fs::read(dir.join(FILE)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        // Nothing carries over from another vault.
        if file.vault_id == vault { file } else { File { vault_id: vault.to_string(), ..Default::default() } }
    }

    fn save(&self, dir: &Path) -> Result<(), String> {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        let bytes = serde_json::to_vec_pretty(self).map_err(|e| e.to_string())?;
        crate::vault_fs::atomic_write(&dir.join(FILE), &bytes)
    }
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Connecting,
    On,
    Error,
}

struct Live {
    gen: u64,
    phase: Phase,
    forwards: Vec<Cfg>,
    error: Option<String>,
    stop: Option<watch::Sender<bool>>,
    /// New listeners join this connection without restarting its existing streams.
    upstream: Option<Arc<relay::Upstream>>,
    /// For each forward: the last thing worth saying about a connection through it (the server refused one).
    notes: Vec<Arc<Mutex<Option<String>>>>,
    /// For each forward: closes just that one (the others keep running).
    shut: Vec<watch::Sender<bool>>,
    /// The person's choice when starting it: go on running after the vault locks (true), or close with the lock.
    keep_on_lock: bool,
}

#[derive(Default)]
pub struct Tunnels {
    live: Mutex<HashMap<String, Live>>,
    next: AtomicU64,
}

impl Tunnels {
    fn map(&self) -> MutexGuard<'_, HashMap<String, Live>> {
        self.live.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Never replace a running connection, even if another start raced this one.
    fn begin(&self, id: &str, forwards: Vec<Cfg>, keep_on_lock: bool) -> Result<(u64, bool), String> {
        let mut live = self.map();
        if live.get(id).is_some_and(|l| l.phase == Phase::On) {
            return Err("The tunnels changed. Try again.".into());
        }
        let mut replaced = false;
        if let Some(old) = live.remove(id) {
            replaced = true;
            if let Some(stop) = old.stop { let _ = stop.send(true); }
        }
        if live.len() >= MAX_TUNNELS {
            return Err("Too many tunnels are open. Stop one first.".into());
        }
        let gen = self.next.fetch_add(1, AtomicOrdering::SeqCst) + 1;
        let notes = forwards.iter().map(|_| Arc::<Mutex<Option<String>>>::default()).collect();
        let shut = forwards.iter().map(|_| watch::channel(false).0).collect();
        live.insert(id.to_string(), Live { gen, phase: Phase::Connecting, forwards, error: None, stop: None, upstream: None, notes, shut, keep_on_lock });
        Ok((gen, replaced))
    }

    /// Still the attempt that is wanted (not stopped, not replaced)?
    fn current(&self, id: &str, gen: u64) -> bool {
        self.map().get(id).is_some_and(|l| l.gen == gen)
    }

    fn go_live(&self, id: &str, gen: u64, stop: watch::Sender<bool>, up: Arc<relay::Upstream>) -> Option<(Vec<Arc<Mutex<Option<String>>>>, Vec<watch::Receiver<bool>>)> {
        let mut live = self.map();
        let l = live.get_mut(id).filter(|l| l.gen == gen)?;
        l.phase = Phase::On;
        l.stop = Some(stop);
        l.upstream = Some(up);
        Some((l.notes.clone(), l.shut.iter().map(|t| t.subscribe()).collect()))
    }

    fn failed(&self, id: &str, gen: u64, error: &str) {
        if let Some(l) = self.map().get_mut(id).filter(|l| l.gen == gen) {
            l.phase = Phase::Error;
            l.error = Some(error.to_string());
            l.stop = None;
            l.upstream = None;
        }
    }

    /// The tunnel ended by itself: kept as an error when the server went away, forgotten when it was stopped.
    fn finished(&self, id: &str, gen: u64, error: Option<String>) {
        match error {
            Some(e) => self.failed(id, gen, &e),
            None => {
                let mut live = self.map();
                if live.get(id).is_some_and(|l| l.gen == gen) { live.remove(id); }
            }
        }
    }

    /// Closes one of an entry's tunnels (by its port on this PC); the others go on. The last one closing ends the run.
    pub(super) fn close_one(&self, id: &str, local_port: u16) {
        let mut live = self.map();
        let empty = {
            let Some(l) = live.get_mut(id) else { return };
            let Some(i) = l.forwards.iter().position(|f| f.local_port == local_port) else { return };
            let _ = l.shut[i].send(true);
            l.forwards.remove(i);
            l.shut.remove(i);
            l.notes.remove(i);
            l.forwards.is_empty()
        };
        if empty {
            if let Some(old) = live.remove(id) {
                if let Some(stop) = old.stop { let _ = stop.send(true); }
            }
        }
    }

    pub(super) fn stop_one(&self, id: &str) {
        if let Some(old) = self.map().remove(id) {
            if let Some(stop) = old.stop { let _ = stop.send(true); }
        }
    }

    /// The vault locked: closes the tunnels whose owner asked for that; the rest go on.
    pub(super) fn stop_on_lock(&self) {
        let mut live = self.map();
        let closing: Vec<String> = live.iter().filter(|(_, l)| !l.keep_on_lock).map(|(id, _)| id.clone()).collect();
        for id in closing {
            if let Some(old) = live.remove(&id) {
                if let Some(stop) = old.stop { let _ = stop.send(true); }
            }
        }
    }

    /// Quitting or a replaced vault: nothing stays open.
    pub(super) fn stop_all(&self) {
        for (_, old) in self.map().drain() {
            if let Some(stop) = old.stop { let _ = stop.send(true); }
        }
    }

    fn view(&self, id: &str) -> Option<(Phase, Vec<Cfg>, Option<String>, Vec<Option<String>>)> {
        let live = self.map();
        let l = live.get(id)?;
        let notes = l.notes.iter().map(|n| n.lock().unwrap_or_else(|e| e.into_inner()).clone()).collect();
        Some((l.phase, l.forwards.clone(), l.error.clone(), notes))
    }
}

/// The settings checked and tidied, or what is wrong with them in words.
fn clean(cfg: Cfg) -> Result<Cfg, String> {
    let host = cfg.host.trim().trim_matches(['[', ']']).to_string();
    if cfg.local_port == 0 { return Err("Enter a port for this PC, from 1 to 65535.".into()); }
    if cfg.port == 0 { return Err("Enter the server's port, from 1 to 65535.".into()); }
    if host.is_empty() { return Err("Enter the host the server should connect to, for example localhost.".into()); }
    if host.len() > 255 || !host.chars().all(|c| c.is_ascii_alphanumeric() || "._-:".contains(c)) {
        return Err("The host can only have letters, digits, dots, dashes and colons.".into());
    }
    Ok(Cfg { host, ..cfg })
}

/// All the tunnels of one entry checked: at least one, not too many, each tidy, no port on this PC twice.
fn clean_all(forwards: Vec<Cfg>) -> Result<Vec<Cfg>, String> {
    if forwards.is_empty() { return Err("Add at least one tunnel.".into()); }
    if forwards.len() > MAX_FORWARDS { return Err(format!("A server can have up to {MAX_FORWARDS} tunnels.")); }
    let forwards = forwards.into_iter().map(clean).collect::<Result<Vec<_>, _>>()?;
    for (i, f) in forwards.iter().enumerate() {
        if forwards[..i].iter().any(|o| o.local_port == f.local_port) {
            return Err(format!("Port {} on this PC is used by two tunnels. Give each its own.", f.local_port));
        }
    }
    Ok(forwards)
}

/// Like `bind`, but when our own earlier run is still closing (the person changed the settings of a running
/// tunnel) a busy port is tried again for a few seconds before it is reported.
async fn bind_after(port: u16, closing: bool) -> Result<TcpListener, String> {
    let until = tokio::time::Instant::now() + Duration::from_secs(5);
    loop {
        match bind(port).await {
            Err(e) if closing && e.starts_with("Port ") && e.contains("already in use") && tokio::time::Instant::now() < until => {
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            other => return other,
        }
    }
}

async fn bind(port: u16) -> Result<TcpListener, String> {
    TcpListener::bind(("127.0.0.1", port)).await.map_err(|e| match e.kind() {
        std::io::ErrorKind::AddrInUse => format!("Port {port} on this PC is already in use. Choose another one."),
        std::io::ErrorKind::PermissionDenied => format!("Windows doesn't let Notiq use port {port}. Choose another one."),
        _ => format!("Couldn't open port {port}: {e}"),
    })
}

/// One tunnel: carries connections to `cfg.host:cfg.port` over the signed-in server connection until it is stopped,
/// then the server connection is closed. (`serve_many` with one forward.)
#[cfg(test)]
pub(super) async fn serve_local(
    listener: TcpListener, up: Arc<relay::Upstream>, cfg: Cfg, stop: watch::Receiver<bool>,
    note: Arc<Mutex<Option<String>>>, changed: Arc<dyn Fn() + Send + Sync>,
) -> Option<String> {
    serve_many(vec![(listener, cfg, note, watch::channel(false).1)], up, stop, changed).await
}

/// Carries connections of every listener to its host and port over the one signed-in server connection until `stop`
/// is set or the server goes away (then the reason comes back). The server connection is closed on the way out, with
/// every connection on it.
pub(super) async fn serve_many(
    forwards: Vec<(TcpListener, Cfg, Arc<Mutex<Option<String>>>, watch::Receiver<bool>)>, up: Arc<relay::Upstream>, mut stop: watch::Receiver<bool>,
    changed: Arc<dyn Fn() + Send + Sync>,
) -> Option<String> {
    let (inner_tx, inner_rx) = watch::channel(false);
    let tasks: Vec<_> = forwards
        .into_iter()
        .map(|(listener, cfg, note, shut)| tokio::spawn(accept_loop(listener, up.clone(), cfg, note, changed.clone(), inner_rx.clone(), shut)))
        .collect();
    let mut tick = tokio::time::interval(Duration::from_secs(3));
    let mut error = None;
    loop {
        tokio::select! {
            _ = stop.changed() => break,
            _ = tick.tick() => {
                if up.conn.is_closed() {
                    error = Some("The server closed the connection.".to_string());
                    break;
                }
            }
        }
    }
    let _ = inner_tx.send(true);
    for t in tasks { let _ = t.await; }
    relay::disconnect(&up).await;
    error
}

/// The connections coming in to one local port, each carried to the server's host and port.
async fn accept_loop(
    listener: TcpListener, up: Arc<relay::Upstream>, cfg: Cfg, note: Arc<Mutex<Option<String>>>,
    changed: Arc<dyn Fn() + Send + Sync>, mut stop: watch::Receiver<bool>, mut shut: watch::Receiver<bool>,
) {
    let streams = Arc::new(Semaphore::new(MAX_STREAMS));
    // `shut` closes only this one; if nobody can close it any more, it simply runs until `stop`.
    let mut closable = true;
    loop {
        tokio::select! {
            _ = stop.changed() => break,
            closed = shut.changed(), if closable => {
                if closed.is_ok() { break }
                closable = false;
            }
            accepted = listener.accept() => {
                let Ok((mut local, peer)) = accepted else {
                    tokio::time::sleep(Duration::from_millis(100)).await;
                    continue;
                };
                // More than that at once: the extra ones are let go, not queued.
                let Ok(permit) = streams.clone().try_acquire_owned() else { continue };
                let (up, note, changed, cfg) = (up.clone(), note.clone(), changed.clone(), cfg.clone());
                tokio::spawn(async move {
                    let _permit = permit;
                    let open = up.conn.channel_open_direct_tcpip(cfg.host.clone(), u32::from(cfg.port), "127.0.0.1", u32::from(peer.port()));
                    let said = match tokio::time::timeout(OPEN_FOR, open).await {
                        Ok(Ok(channel)) => {
                            let mut remote = channel.into_stream();
                            let _ = tokio::io::copy_bidirectional(&mut local, &mut remote).await;
                            None
                        }
                        Ok(Err(_)) => Some(format!("The server didn't open {}:{}. It may not be listening, or forwarding may be off on that server.", cfg.host, cfg.port)),
                        Err(_) => Some(format!("The server didn't answer for {}:{}.", cfg.host, cfg.port)),
                    };
                    if let Some(text) = said {
                        *note.lock().unwrap_or_else(|e| e.into_inner()) = Some(text);
                        changed();
                    }
                });
            }
        }
    }
}

fn changed_event(app: &AppHandle) {
    let _ = app.emit_to("main", CHANGED, ());
}

fn saved_of(app: &AppHandle, vault: &VaultState, id: &str) -> Result<Option<Saved>, String> {
    let (_, vid) = vault.key_copy().ok_or(ERR_LOCKED)?;
    Ok(File::load(&data_dir(app)?, &hex(&vid)).entries.get(id).cloned())
}

/// Keeps the settings (and when they last worked) for next time.
fn remember(app: &AppHandle, vault: &VaultState, id: &str, forwards: &[Cfg], keep_on_lock: bool, connected: bool) -> Result<(), String> {
    let (_, vid) = vault.key_copy().ok_or(ERR_LOCKED)?;
    let dir = data_dir(app)?;
    let state = app.state::<SshTerminalState>();
    let _files = state.files();
    let mut file = File::load(&dir, &hex(&vid));
    let last_connected = if connected { Some(now_ms()) } else { file.entries.get(id).and_then(|s| s.last_connected) };
    file.entries.insert(id.to_string(), Saved { forwards: forwards.to_vec(), last_connected, keep_on_lock });
    file.save(&dir)
}

fn forget_saved(app: &AppHandle, vault: &VaultState, id: &str) -> Result<(), String> {
    let (_, vid) = vault.key_copy().ok_or(ERR_LOCKED)?;
    let dir = data_dir(app)?;
    let state = app.state::<SshTerminalState>();
    let _files = state.files();
    let mut file = File::load(&dir, &hex(&vid));
    if file.entries.remove(id).is_some() { file.save(&dir)?; }
    Ok(())
}

/// Bind the whole selection before changing any live state. A busy port drops only the staged listeners.
async fn additions(forwards: Vec<Cfg>, running: &[Cfg]) -> Result<Vec<(TcpListener, Cfg)>, String> {
    let mut extra = Vec::new();
    for cfg in forwards {
        if let Some(old) = running.iter().find(|c| c.local_port == cfg.local_port) {
            if old != &cfg { return Err(format!("Close port {} before changing its destination.", cfg.local_port)); }
            continue;
        }
        if running.len() + extra.len() >= MAX_FORWARDS { return Err("Close a tunnel before opening another.".into()); }
        extra.push((bind(cfg.local_port).await?, cfg));
    }
    Ok(extra)
}

impl Live {
    fn attach(&mut self, extra: Vec<(TcpListener, Cfg)>, changed: Arc<dyn Fn() + Send + Sync>) {
        let up = self.upstream.as_ref().expect("live SSH connection");
        let stop = self.stop.as_ref().expect("live stop signal");
        for (listener, cfg) in extra {
            let (tx, rx) = watch::channel(false);
            let note = Arc::new(Mutex::new(None));
            self.shut.push(tx);
            self.notes.push(note.clone());
            self.forwards.push(cfg.clone());
            tokio::spawn(accept_loop(listener, up.clone(), cfg, note, changed.clone(), stop.subscribe(), rx));
        }
    }
}

/// Runs `forwards`. `all` is what is kept for next time: every tunnel set up for this entry, also those not run now.
async fn start(app: &AppHandle, vault: &VaultState, id: String, forwards: Vec<Cfg>, all: &[Cfg], keep_on_lock: bool) -> Result<(), String> {
    let state = app.state::<SshTerminalState>();
    let tunnels = &state.tunnels;
    let active = tunnels.map().get(&id).filter(|l| l.phase == Phase::On).map(|l| (l.gen, l.forwards.clone()));
    if let Some((gen, running)) = active {
        let extra = additions(forwards, &running).await?;
        let mut live = tunnels.map();
        let current = live.get_mut(&id).filter(|l| l.gen == gen && l.phase == Phase::On && l.forwards == running)
            .ok_or("The tunnels changed. Try again.")?;
        remember(app, vault, &id, all, keep_on_lock, !extra.is_empty())?;
        current.keep_on_lock = keep_on_lock;
        let handle = app.clone();
        current.attach(extra, Arc::new(move || changed_event(&handle)));
        drop(live);
        changed_event(app);
        return Ok(());
    }
    let (gen, replaced) = tunnels.begin(&id, forwards.clone(), keep_on_lock)?;
    changed_event(app);

    let result = connect(app, vault, &id, gen, &forwards, replaced).await;
    match result {
        Ok((listeners, up)) => {
            let (stop_tx, stop_rx) = watch::channel(false);
            let up = Arc::new(up);
            let Some((notes, shuts)) = tunnels.go_live(&id, gen, stop_tx, up.clone()) else {
                // Stopped while it was connecting.
                relay::disconnect(&up).await;
                changed_event(app);
                return Err("Stopped.".into());
            };
            if let Err(e) = remember(app, vault, &id, all, keep_on_lock, true) {
                tunnels.failed(&id, gen, &e);
                relay::disconnect(&up).await;
                changed_event(app);
                return Err(e);
            }
            let (handle, id2) = (app.clone(), id.clone());
            let announce: Arc<dyn Fn() + Send + Sync> = { let h = app.clone(); Arc::new(move || changed_event(&h)) };
            let each = listeners.into_iter().zip(forwards).zip(notes).zip(shuts).map(|(((l, c), n), s)| (l, c, n, s)).collect();
            tauri::async_runtime::spawn(async move {
                let ended = serve_many(each, up, stop_rx, announce).await;
                handle.state::<SshTerminalState>().tunnels.finished(&id2, gen, ended);
                changed_event(&handle);
            });
            changed_event(app);
            Ok(())
        }
        Err(e) => {
            tunnels.failed(&id, gen, &e);
            changed_event(app);
            Err(e)
        }
    }
}

async fn connect(app: &AppHandle, vault: &VaultState, id: &str, gen: u64, forwards: &[Cfg], replaced: bool) -> Result<(Vec<TcpListener>, relay::Upstream), String> {
    // The ports first: a busy port is known at once, before the server is bothered.
    let mut listeners = Vec::with_capacity(forwards.len());
    for f in forwards { listeners.push(bind_after(f.local_port, replaced).await?); }
    let known = KnownHosts::new(data_dir(app)?.join("ssh_known_hosts.json"));
    let state = app.state::<SshTerminalState>();
    let on = || state.tunnels.current(id, gen);
    let program = who::Program { label: "Notiq (tunnel)".into(), path: String::new() };
    let up = sign_in(
        || Connect::from_session(crate::ssh_connect::load_session_by_id(vault, id)?),
        &known,
        |host| {
            let (on, program) = (&on, program.clone());
            async move { ask(app, Kind::Trust, "tunnel", id, Some(host), None, Some(program), on).await.map(|_| ()) }
        },
    )
    .await?;
    if !on() {
        relay::disconnect(&up).await;
        return Err("Stopped.".into());
    }
    Ok((listeners, up))
}

// ── commands ─────────────────────────────────────────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TunnelStatus {
    /// Saved settings, including tunnels that have never connected.
    saved: Vec<Cfg>,
    last_connected: Option<u64>,
    /// Whether the tunnels go on running after the vault locks.
    keep_on_lock: bool,
    /// null: not running.
    phase: Option<Phase>,
    /// What runs (or was tried) now.
    running: Vec<Cfg>,
    error: Option<String>,
    /// For each of `running`: something worth knowing about a connection through it.
    notes: Vec<Option<String>>,
}

fn status_of(app: &AppHandle, vault: &VaultState, id: &str) -> Result<TunnelStatus, String> {
    let saved = saved_of(app, vault, id)?;
    let state = app.state::<SshTerminalState>();
    let (phase, running, error, notes) = match state.tunnels.view(id) {
        Some((p, c, e, n)) => (Some(p), c, e, n),
        None => (None, Vec::new(), None, Vec::new()),
    };
    Ok(TunnelStatus { keep_on_lock: saved.as_ref().map_or(true, |s| s.keep_on_lock), last_connected: saved.as_ref().and_then(|s| s.last_connected), saved: saved.map(|s| s.forwards).unwrap_or_default(), phase, running, error, notes })
}

#[tauri::command(async)]
pub fn ssh_tunnel_status(path: String, window: WebviewWindow, app: AppHandle, vault: State<'_, VaultState>) -> Result<TunnelStatus, String> {
    from_main(&window)?;
    let id = crate::ssh_connect::entry_id(&vault, &path)?;
    status_of(&app, &vault, &id)
}

/// Save settings without binding ports, authenticating, or changing existing listeners.
#[tauri::command(async)]
pub fn ssh_tunnel_save(path: String, config: Vec<Cfg>, keep_on_lock: bool, window: WebviewWindow, app: AppHandle, vault: State<'_, VaultState>) -> Result<TunnelStatus, String> {
    from_main(&window)?;
    let id = crate::ssh_connect::entry_id(&vault, &path)?;
    let all = clean_all(config)?;
    let state = app.state::<SshTerminalState>();
    {
        let mut live = state.tunnels.map();
        remember(&app, &vault, &id, &all, keep_on_lock, false)?;
        if let Some(l) = live.get_mut(&id) { l.keep_on_lock = keep_on_lock; }
    }
    changed_event(&app);
    status_of(&app, &vault, &id)
}

/// Starts the tunnels with these settings, or with the saved ones when none are given. They are kept only once it works.
/// `only`: local ports to open now. Existing listeners stay open. Omit to open all configured ports.
/// `keep_on_lock`: whether they go on running after the vault locks; when not given, the last choice (first time: yes).
#[tauri::command]
pub async fn ssh_tunnel_start(path: String, config: Option<Vec<Cfg>>, keep_on_lock: Option<bool>, only: Option<Vec<u16>>, window: WebviewWindow, app: AppHandle, vault: State<'_, VaultState>) -> Result<TunnelStatus, String> {
    from_main(&window)?;
    let id = crate::ssh_connect::entry_id(&vault, &path)?;
    let all = match config {
        Some(c) => clean_all(c)?,
        None => saved_of(&app, &vault, &id)?.map(|s| s.forwards).filter(|f| !f.is_empty()).ok_or("There are no saved tunnel settings yet.")?,
    };
    let forwards: Vec<Cfg> = match &only {
        Some(ports) => all.iter().filter(|f| ports.contains(&f.local_port)).cloned().collect(),
        None => all.clone(),
    };
    if forwards.is_empty() { return Err("Choose at least one tunnel to connect.".into()); }
    // Not said: as chosen last time (yes for a first run).
    let keep = match keep_on_lock {
        Some(k) => k,
        None => saved_of(&app, &vault, &id)?.map_or(true, |s| s.keep_on_lock),
    };
    start(&app, &vault, id.clone(), forwards, &all, keep).await?;
    status_of(&app, &vault, &id)
}

#[tauri::command(async)]
pub fn ssh_tunnel_stop(path: String, window: WebviewWindow, app: AppHandle, vault: State<'_, VaultState>) -> Result<TunnelStatus, String> {
    from_main(&window)?;
    let id = crate::ssh_connect::entry_id(&vault, &path)?;
    app.state::<SshTerminalState>().tunnels.stop_one(&id);
    changed_event(&app);
    status_of(&app, &vault, &id)
}

/// Closes one of the running tunnels (the others go on); its settings stay saved.
#[tauri::command(async)]
pub fn ssh_tunnel_close_one(path: String, local_port: u16, window: WebviewWindow, app: AppHandle, vault: State<'_, VaultState>) -> Result<TunnelStatus, String> {
    from_main(&window)?;
    let id = crate::ssh_connect::entry_id(&vault, &path)?;
    app.state::<SshTerminalState>().tunnels.close_one(&id, local_port);
    changed_event(&app);
    status_of(&app, &vault, &id)
}

/// Stops it and forgets its settings.
#[tauri::command(async)]
pub fn ssh_tunnel_remove(path: String, window: WebviewWindow, app: AppHandle, vault: State<'_, VaultState>) -> Result<TunnelStatus, String> {
    from_main(&window)?;
    let id = crate::ssh_connect::entry_id(&vault, &path)?;
    app.state::<SshTerminalState>().tunnels.stop_one(&id);
    forget_saved(&app, &vault, &id)?;
    changed_event(&app);
    status_of(&app, &vault, &id)
}

#[cfg(test)]
pub(super) async fn bind_for_test(port: u16) -> Result<TcpListener, String> {
    bind(port).await
}

#[cfg(test)]
pub(super) async fn bind_after_for_test(port: u16, closing: bool) -> Result<TcpListener, String> {
    bind_after(port, closing).await
}

#[cfg(test)]
pub(super) fn clean_for_test(cfg: Cfg) -> Result<Cfg, String> {
    clean(cfg)
}

#[cfg(test)]
pub(super) fn clean_all_for_test(forwards: Vec<Cfg>) -> Result<Vec<Cfg>, String> {
    clean_all(forwards)
}

#[cfg(test)]
pub(super) fn saved_from_json_for_test(json: &str) -> Vec<Cfg> {
    serde_json::from_str::<Saved>(json).map(|s| s.forwards).unwrap_or_default()
}

#[cfg(test)]
impl Tunnels {
    pub(super) async fn attach_for_test(&self, id: &str, up: Arc<relay::Upstream>, cfg: Cfg) -> Result<u16, String> {
        if !self.map().contains_key(id) {
            let (gen, _) = self.begin(id, vec![], false)?;
            let (stop, rx) = watch::channel(false);
            self.go_live(id, gen, stop, up.clone()).unwrap();
            tokio::spawn(serve_many(vec![], up, rx, Arc::new(|| {})));
        }
        let running = self.view(id).unwrap().1;
        let mut extra = additions(vec![cfg], &running).await?;
        let port = extra[0].0.local_addr().unwrap().port();
        extra[0].1.local_port = port;
        self.map().get_mut(id).unwrap().attach(extra, Arc::new(|| {}));
        Ok(port)
    }

    pub(super) fn begin_for_test(&self, id: &str, cfg: Cfg) -> Result<u64, String> {
        self.begin(id, vec![cfg], true).map(|(gen, _)| gen)
    }

    pub(super) fn begin_closing_on_lock_for_test(&self, id: &str, cfg: Cfg) -> Result<u64, String> {
        self.begin(id, vec![cfg], false).map(|(gen, _)| gen)
    }

    pub(super) fn begin_many_for_test(&self, id: &str, forwards: Vec<Cfg>) -> Result<u64, String> {
        self.begin(id, forwards, true).map(|(gen, _)| gen)
    }

    pub(super) fn close_one_for_test(&self, id: &str, local_port: u16) {
        self.close_one(id, local_port)
    }

    pub(super) fn ports_for_test(&self, id: &str) -> Option<Vec<u16>> {
        self.view(id).map(|(_, f, _, _)| f.iter().map(|c| c.local_port).collect())
    }

    pub(super) fn current_for_test(&self, id: &str, gen: u64) -> bool {
        self.current(id, gen)
    }
}
