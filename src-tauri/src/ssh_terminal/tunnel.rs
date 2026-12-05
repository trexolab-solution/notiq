//! A tunnel from a saved SSH entry: a port on this PC (127.0.0.1 only) that leads to a host and port as the server
//! sees them, for example a database that listens on the server's localhost.
//!
//!  a program here ⇄ 127.0.0.1:<local port> ⇄ this app ⇄ the server ⇄ <host>:<port>
//!
//! The person starts it here, in Notiq, so there is no question to answer except a server not trusted yet. Keys and
//! passwords stay in this process. It ends when the vault locks or is replaced, when the person stops it, or when the
//! server goes away. It never starts by itself, and "remote" forwarding (the other way round) does not exist.

use std::sync::atomic::{AtomicU64, Ordering as AtomicOrdering};

use tokio::net::TcpListener;
use tokio::sync::Semaphore;

use super::*;

const FILE: &str = "ssh-tunnels.json";
pub(super) const CHANGED: &str = "ssh-tunnel:changed";
/// Connections through one tunnel at a time.
const MAX_STREAMS: usize = 64;
/// Tunnels running at a time.
const MAX_TUNNELS: usize = 16;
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

/// What is kept on this PC for each entry: the tunnel's settings. Never part of the synced vault.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
struct Saved {
    #[serde(flatten)]
    cfg: Cfg,
    #[serde(default)]
    last_connected: Option<u64>,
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
    cfg: Cfg,
    error: Option<String>,
    stop: Option<watch::Sender<bool>>,
    /// The last thing worth saying about a connection through it (the server refused one).
    note: Arc<Mutex<Option<String>>>,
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

    /// Ends what runs for this entry and notes a new attempt. Returns its number.
    fn begin(&self, id: &str, cfg: Cfg) -> Result<u64, String> {
        let mut live = self.map();
        if let Some(old) = live.remove(id) {
            if let Some(stop) = old.stop { let _ = stop.send(true); }
        }
        if live.len() >= MAX_TUNNELS {
            return Err("Too many tunnels are open. Stop one first.".into());
        }
        let gen = self.next.fetch_add(1, AtomicOrdering::SeqCst) + 1;
        live.insert(id.to_string(), Live { gen, phase: Phase::Connecting, cfg, error: None, stop: None, note: Arc::default() });
        Ok(gen)
    }

    /// Still the attempt that is wanted (not stopped, not replaced)?
    fn current(&self, id: &str, gen: u64) -> bool {
        self.map().get(id).is_some_and(|l| l.gen == gen)
    }

    fn go_live(&self, id: &str, gen: u64, stop: watch::Sender<bool>) -> Option<Arc<Mutex<Option<String>>>> {
        let mut live = self.map();
        let l = live.get_mut(id).filter(|l| l.gen == gen)?;
        l.phase = Phase::On;
        l.stop = Some(stop);
        Some(l.note.clone())
    }

    fn failed(&self, id: &str, gen: u64, error: &str) {
        if let Some(l) = self.map().get_mut(id).filter(|l| l.gen == gen) {
            l.phase = Phase::Error;
            l.error = Some(error.to_string());
            l.stop = None;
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

    pub(super) fn stop_one(&self, id: &str) {
        if let Some(old) = self.map().remove(id) {
            if let Some(stop) = old.stop { let _ = stop.send(true); }
        }
    }

    /// The vault locked or was replaced: nothing stays open that it opened.
    pub(super) fn stop_all(&self) {
        for (_, old) in self.map().drain() {
            if let Some(stop) = old.stop { let _ = stop.send(true); }
        }
    }

    fn view(&self, id: &str) -> Option<(Phase, Cfg, Option<String>, Option<String>)> {
        let live = self.map();
        let l = live.get(id)?;
        let note = l.note.lock().unwrap_or_else(|e| e.into_inner()).clone();
        Some((l.phase, l.cfg.clone(), l.error.clone(), note))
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

async fn bind(port: u16) -> Result<TcpListener, String> {
    TcpListener::bind(("127.0.0.1", port)).await.map_err(|e| match e.kind() {
        std::io::ErrorKind::AddrInUse => format!("Port {port} on this PC is already in use. Choose another one."),
        std::io::ErrorKind::PermissionDenied => format!("Windows doesn't let Notiq use port {port}. Choose another one."),
        _ => format!("Couldn't open port {port}: {e}"),
    })
}

/// Carries connections to `cfg.host:cfg.port` over the signed-in server connection until `stop` is set or the server
/// goes away (then the reason comes back). The server connection is closed on the way out, with every connection on it.
pub(super) async fn serve_local(
    listener: TcpListener, up: Arc<relay::Upstream>, cfg: Cfg, mut stop: watch::Receiver<bool>,
    note: Arc<Mutex<Option<String>>>, changed: Arc<dyn Fn() + Send + Sync>,
) -> Option<String> {
    let streams = Arc::new(Semaphore::new(MAX_STREAMS));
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
    drop(listener);
    relay::disconnect(&up).await;
    error
}

fn changed_event(app: &AppHandle) {
    let _ = app.emit_to("main", CHANGED, ());
}

fn saved_of(app: &AppHandle, vault: &VaultState, id: &str) -> Result<Option<Saved>, String> {
    let (_, vid) = vault.key_copy().ok_or(ERR_LOCKED)?;
    Ok(File::load(&data_dir(app)?, &hex(&vid)).entries.get(id).cloned())
}

/// Keeps the settings (and when they last worked) for next time.
fn remember(app: &AppHandle, vault: &VaultState, id: &str, cfg: &Cfg) -> Result<(), String> {
    let (_, vid) = vault.key_copy().ok_or(ERR_LOCKED)?;
    let dir = data_dir(app)?;
    let state = app.state::<SshTerminalState>();
    let _files = state.files();
    let mut file = File::load(&dir, &hex(&vid));
    file.entries.insert(id.to_string(), Saved { cfg: cfg.clone(), last_connected: Some(now_ms()) });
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

async fn start(app: &AppHandle, vault: &VaultState, id: String, cfg: Cfg) -> Result<(), String> {
    let state = app.state::<SshTerminalState>();
    let tunnels = &state.tunnels;
    let gen = tunnels.begin(&id, cfg.clone())?;
    changed_event(app);

    let result = connect(app, vault, &id, gen, &cfg).await;
    match result {
        Ok((listener, up)) => {
            let (stop_tx, stop_rx) = watch::channel(false);
            let Some(note) = tunnels.go_live(&id, gen, stop_tx) else {
                // Stopped while it was connecting.
                relay::disconnect(&up).await;
                changed_event(app);
                return Err("Stopped.".into());
            };
            let _ = remember(app, vault, &id, &cfg);
            let (handle, id2) = (app.clone(), id.clone());
            let announce: Arc<dyn Fn() + Send + Sync> = { let h = app.clone(); Arc::new(move || changed_event(&h)) };
            tauri::async_runtime::spawn(async move {
                let ended = serve_local(listener, Arc::new(up), cfg, stop_rx, note, announce).await;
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

async fn connect(app: &AppHandle, vault: &VaultState, id: &str, gen: u64, cfg: &Cfg) -> Result<(TcpListener, relay::Upstream), String> {
    // The port first: a busy port is known at once, before the server is bothered.
    let listener = bind(cfg.local_port).await?;
    let known = KnownHosts::new(data_dir(app)?.join("ssh_known_hosts.json"));
    let state = app.state::<SshTerminalState>();
    let on = || state.tunnels.current(id, gen);
    let program = who::Program { label: "Notiq (tunnel)".into(), path: String::new() };
    let up = sign_in(
        || Connect::from_session(crate::ssh_connect::load_session_by_id(vault, id)?),
        &known,
        |host| {
            let (on, program) = (&on, program.clone());
            async move { ask(app, Kind::Trust, "tunnel", id, Some(host), Some(program), on).await.map(|_| ()) }
        },
    )
    .await?;
    if !on() {
        relay::disconnect(&up).await;
        return Err("Stopped.".into());
    }
    Ok((listener, up))
}

// ── commands ─────────────────────────────────────────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TunnelStatus {
    /// What is kept for next time; null until it has worked once.
    saved: Option<Cfg>,
    last_connected: Option<u64>,
    /// null: not running.
    phase: Option<Phase>,
    /// What runs (or was tried) now.
    running: Option<Cfg>,
    error: Option<String>,
    /// Something worth knowing about a connection through it.
    note: Option<String>,
}

fn status_of(app: &AppHandle, vault: &VaultState, id: &str) -> Result<TunnelStatus, String> {
    let saved = saved_of(app, vault, id)?;
    let state = app.state::<SshTerminalState>();
    let (phase, running, error, note) = match state.tunnels.view(id) {
        Some((p, c, e, n)) => (Some(p), Some(c), e, n),
        None => (None, None, None, None),
    };
    Ok(TunnelStatus { last_connected: saved.as_ref().and_then(|s| s.last_connected), saved: saved.map(|s| s.cfg), phase, running, error, note })
}

#[tauri::command(async)]
pub fn ssh_tunnel_status(path: String, window: WebviewWindow, app: AppHandle, vault: State<'_, VaultState>) -> Result<TunnelStatus, String> {
    from_main(&window)?;
    let id = crate::ssh_connect::entry_id(&vault, &path)?;
    status_of(&app, &vault, &id)
}

/// Starts the tunnel with these settings, or with the saved ones when none are given. They are kept only once it works.
#[tauri::command]
pub async fn ssh_tunnel_start(path: String, config: Option<Cfg>, window: WebviewWindow, app: AppHandle, vault: State<'_, VaultState>) -> Result<TunnelStatus, String> {
    from_main(&window)?;
    let id = crate::ssh_connect::entry_id(&vault, &path)?;
    let cfg = match config {
        Some(c) => clean(c)?,
        None => saved_of(&app, &vault, &id)?.map(|s| s.cfg).ok_or("There are no saved tunnel settings yet.")?,
    };
    start(&app, &vault, id.clone(), cfg).await?;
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
pub(super) fn clean_for_test(cfg: Cfg) -> Result<Cfg, String> {
    clean(cfg)
}

#[cfg(test)]
impl Tunnels {
    pub(super) fn begin_for_test(&self, id: &str, cfg: Cfg) -> Result<u64, String> {
        self.begin(id, cfg)
    }

    pub(super) fn current_for_test(&self, id: &str, gen: u64) -> bool {
        self.current(id, gen)
    }
}
