//! Use a saved SSH entry from your own terminal: `ssh <name>` (also scp, git, VS Code) with
//! `ProxyCommand notiq ssh-proxy <name>` signs in through this app.
//!
//!  ssh.exe ⇄ stdin/stdout ⇄ `notiq ssh-proxy` (a pipe, no secrets) ⇄ 127.0.0.1 + token ⇄ this app ⇄ the server
//!
//! What protects it: it is off until turned on, per entry, on this PC only; every new connection is allowed by the
//! person in Notiq. Any program of this Windows user can read the token, so the token alone opens nothing.
//! Keys and passwords stay in this process.

mod agent;
pub mod mcp;
pub mod proxy;
mod relay;
pub mod sudo;
mod sudo_log;
pub mod sudo_window;
pub mod tunnel;
mod who;
#[cfg(test)]
mod tests;

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use russh::keys::PrivateKey;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Listener, Manager, State, WebviewWindow};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::{oneshot, watch};
use zeroize::Zeroizing;

use crate::ssh_client::{Connect, KnownHosts, Sink, UnknownHost};
use crate::ssh_config_file::{self as config, ConfigState, HostBlock};
use crate::vault::{VaultState, ERR_LOCKED, STATE_EVENT};

pub const PROXY_ARG: &str = "ssh-proxy";
const HELLO_OK: &str = "ok";
const IPC_FILE: &str = "ssh-terminal-ipc.json";
pub(crate) const SETTINGS_FILE: &str = "ssh-terminal.json";
const HOST_KEY_FILE: &str = "ssh-terminal-host.key";
const KNOWN_FILE: &str = "ssh-terminal-known_hosts";
/// The `HostKeyAlias` every block uses, so one line in the known-hosts file serves them all.
const HOST_ALIAS: &str = "notiq-local";
const EVENT: &str = "ssh-terminal:changed";

const ASK_FOR: Duration = Duration::from_secs(120);
const REMEMBER_FOR: Duration = Duration::from_secs(600);
const COOLDOWN: Duration = Duration::from_secs(60);
const DENIALS: u32 = 3;
const MAX_CONNECTIONS: usize = 8;
const MAX_HELLO: usize = 1024;
/// An agent's request carries its command.
const MAX_REQUEST: usize = 32 * 1024;
const ENDED_BY_USER: &str = "Terminal access was turned off.";

#[derive(Serialize, Deserialize)]
struct Ipc {
    port: u16,
    token: String,
}

// ── what is kept on this PC ──────────────────────────────────────────────

#[derive(Serialize, Deserialize, Default, Clone, Debug, PartialEq)]
struct Item {
    alias: String,
    #[serde(default)]
    last_connected: Option<u64>,
}

#[derive(Serialize, Deserialize, Default, Clone, Debug, PartialEq)]
struct Settings {
    /// The vault this was turned on with: another vault starts with it off.
    #[serde(default)]
    vault_id: String,
    #[serde(default)]
    enabled: bool,
    /// AI agents may ask to run commands (`notiq mcp`).
    #[serde(default)]
    agents: bool,
    /// By entry id. Never part of the synced vault: an entry from elsewhere can't turn itself on.
    #[serde(default)]
    entries: BTreeMap<String, Item>,
    /// Entries the person turned off; every other SSH entry is on while the feature is.
    #[serde(default)]
    off: BTreeSet<String>,
    /// Entries that were on when Notiq last closed. Access doesn't last past that: they wait here, under their names,
    /// until switched on again. Each is also in `off`, so that it isn't taken in on its own.
    #[serde(default)]
    paused: BTreeMap<String, Item>,
    /// Those of `paused` that were on in the last session that had any on: what the main switch brings back.
    #[serde(default)]
    last: BTreeSet<String>,
    /// Lines taken out of the SSH config when Notiq quit (entry id to user), to be put back when it starts.
    #[serde(default)]
    relink: BTreeMap<String, String>,
}

impl Settings {
    fn load(dir: &Path) -> Settings {
        std::fs::read(dir.join(SETTINGS_FILE)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
    }

    fn save(&self, dir: &Path) -> Result<(), String> {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        let bytes = serde_json::to_vec_pretty(self).map_err(|e| e.to_string())?;
        crate::vault_fs::atomic_write(&dir.join(SETTINGS_FILE), &bytes)
    }

    /// Nothing carries over from another vault.
    fn of(self, vault: &str) -> Settings {
        if self.vault_id == vault { self } else { Settings { vault_id: vault.to_string(), ..Default::default() } }
    }

    fn id_of(&self, alias: &str) -> Option<&str> {
        if !self.enabled { return None; }
        self.entries.iter().find(|(_, i)| i.alias == alias).map(|(id, _)| id.as_str())
    }
}

/// Forgets the names of entries that are gone (deleted, or in the trash), and takes their lines out of the SSH
/// config, so a new entry can have the name. Returns whether anything changed; a name whose lines can't be removed
/// stays taken.
fn drop_gone(settings: &mut Settings, live: impl Fn(&str) -> bool, ssh: &Path) -> bool {
    let count = |s: &Settings| (s.entries.len(), s.paused.len(), s.relink.len(), s.last.len());
    let before = count(settings);
    settings.entries.retain(|id, item| live(id) || config::remove(ssh, &item.alias).is_err());
    // What waits to come back goes the same way, so that its name is free.
    settings.paused.retain(|id, item| live(id) || config::remove(ssh, &item.alias).is_err());
    settings.relink.retain(|id, _| live(id));
    settings.last.retain(|id| live(id));
    count(settings) != before
}

/// Takes this program's lines out of the SSH config and notes which, so `ssh <name>` isn't offered while Notiq
/// can't answer it.
fn unlink(settings: &mut Settings, ssh: &Path, exe: &Path) {
    for (id, item) in &settings.entries {
        let Some(user) = config::user_of(ssh, &item.alias, exe) else { continue };
        if config::remove(ssh, &item.alias).is_ok() {
            settings.relink.insert(id.clone(), user);
        }
    }
}

/// Access lasts while Notiq runs: at start everything is off again, as if never switched on since.
fn pause(settings: &mut Settings) {
    // AI agents are asked for again too: switching one server on must not let them in by itself.
    settings.agents = false;
    if settings.enabled { settings.last = settings.entries.keys().cloned().collect(); }
    for (id, item) in std::mem::take(&mut settings.entries) {
        if !settings.enabled { continue; }
        settings.off.insert(id.clone());
        settings.paused.insert(id, item);
    }
    settings.enabled = false;
}

/// The whole feature switched on again brings back what was on last time; what was left off then stays off.
fn resume(settings: &mut Settings) {
    for id in std::mem::take(&mut settings.last) {
        let Some(item) = settings.paused.remove(&id) else { continue };
        settings.off.remove(&id);
        settings.entries.insert(id, item);
    }
}

/// Puts back what [`unlink`] took out, for entries that are on. Another's waits; a line that can't be written stays out.
fn relink(settings: &mut Settings, ssh: &Path, dir: &Path, exe: &Path) {
    for (id, user) in std::mem::take(&mut settings.relink) {
        let Some(item) = settings.entries.get(&id).filter(|_| settings.enabled) else {
            settings.relink.insert(id, user);
            continue;
        };
        let block = HostBlock { alias: item.alias.clone(), user, proxy_exe: exe.to_path_buf(), known_hosts: dir.join(KNOWN_FILE) };
        if let Err(e) = config::add(ssh, &block) {
            eprintln!("ssh terminal: couldn't put {} back in the SSH config: {e}", item.alias);
        }
    }
}

/// Run `change` on the saved settings with the SSH folder and this program's path, and save what it changed.
fn on_config(app: &AppHandle, change: impl FnOnce(&mut Settings, &Path, &Path, &Path)) {
    let (Ok(dir), Ok(ssh), Ok(exe)) = (data_dir(app), ssh_dir(app), std::env::current_exe()) else { return };
    let state = app.state::<SshTerminalState>();
    let _files = state.files();
    let mut settings = Settings::load(&dir);
    let before = settings.clone();
    change(&mut settings, &ssh, &dir, &exe);
    if settings != before {
        if let Err(e) = settings.save(&dir) { eprintln!("ssh terminal: couldn't save the settings: {e}"); }
    }
}

/// Notiq is quitting.
pub fn quitting(app: &AppHandle) {
    on_config(app, |settings, ssh, _, exe| unlink(settings, ssh, exe));
}

/// Turns on the SSH entries (id, title) that are neither on nor turned off. Returns whether any were.
fn take_in(settings: &mut Settings, found: impl IntoIterator<Item = (String, String)>) -> bool {
    let mut changed = false;
    for (id, title) in found {
        if !settings.enabled || settings.entries.contains_key(&id) || settings.off.contains(&id) { continue; }
        let alias = suggest_alias(&title, settings, &id);
        settings.entries.insert(id, Item { alias, last_connected: None });
        changed = true;
    }
    changed
}

/// The vault's SSH entries that are not listed yet and can be connected to.
fn new_entries(vault: &VaultState, settings: &Settings) -> Result<Vec<(String, String)>, String> {
    if !settings.enabled { return Ok(Vec::new()); }
    let ids = vault.with_db(|db, _, _, _| {
        Ok((db.entries.iter().filter(|(_, e)| e.is_live() && e.ext == "ssh").map(|(id, _)| id.to_string()).collect::<Vec<_>>(), false))
    })?;
    Ok(ids.into_iter()
        .filter(|id| !settings.entries.contains_key(id) && !settings.off.contains(id))
        .filter_map(|id| {
            let session = crate::ssh_connect::load_session_by_id(vault, &id).ok()?;
            let title = session.title.clone();
            Connect::from_session(session).ok().map(|_| (id, title))
        })
        .collect())
}

/// A terminal name made from the entry's title, not used by another entry.
fn suggest_alias(title: &str, settings: &Settings, own: &str) -> String {
    let mut name = String::new();
    for c in title.to_ascii_lowercase().chars() {
        if c.is_ascii_alphanumeric() || c == '_' { name.push(c); } else if !name.ends_with('-') { name.push('-'); }
    }
    let name: String = name.trim_matches(['-', '_']).chars().take(40).collect();
    let name = if name.is_empty() { "server".to_string() } else if name == "localhost" { "localhost-server".to_string() } else { name };
    let taken = |n: &str| settings.entries.iter().chain(&settings.paused).any(|(id, i)| id != own && i.alias == n);
    std::iter::once(name.clone()).chain((2..).map(|n| format!("{name}-{n}"))).find(|n| !taken(n)).unwrap_or(name)
}

// ── asking the person ────────────────────────────────────────────────────

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Connect,
    Trust,
    /// One command an AI agent wants to run.
    Run,
}

struct Pending {
    /// The autofill prompt window asks this one (the main window stays as it is); false: the main window asks.
    via_prompt: bool,
    /// What the dialog showed as the target, once it has.
    shown: Option<String>,
    id: u64,
    kind: Kind,
    alias: String,
    entry: String,
    host_key: Option<UnknownHost>,
    /// For [`Kind::Run`]: what would run.
    command: Option<String>,
    /// The agent's own words about why. Shown as that: nothing checks it.
    reason: Option<String>,
    /// Which program started the connection, as far as it could be found out. Information only.
    program: Option<who::Program>,
    answer: oneshot::Sender<(bool, bool, Option<String>)>,
}

/// An approval is for the entry as it then was: change its user, server or jump host and it asks again.
fn remember_key(entry: &str, target: &str) -> String {
    format!("{entry}\n{target}")
}

fn target_text(c: &Connect) -> String {
    let mut target = format!("{}@{}:{}", c.user, c.host, c.port);
    if let Some(j) = &c.jump {
        target.push_str(&format!(" via {}@{}:{}", j.user, j.host, j.port));
    }
    target
}

fn target_of(vault: &VaultState, entry: &str) -> Option<String> {
    let session = crate::ssh_connect::load_session_by_id(vault, entry).ok()?;
    Connect::from_session(session).ok().map(|c| target_text(&c))
}

/// Takes the question off the screen however `ask` ends, also when ssh left and it is dropped half way.
struct Question<'a> {
    app: &'a AppHandle,
    id: u64,
    alias: &'a str,
    answered: bool,
    /// The question was handed to the prompt window, which has to be let go of when it ends.
    via_prompt: bool,
}

impl Drop for Question<'_> {
    fn drop(&mut self) {
        let state = self.app.state::<SshTerminalState>();
        {
            let mut a = state.asking();
            if a.pending.as_ref().is_some_and(|p| p.id == self.id) { a.pending = None; }
            // A program that connects and leaves again and again must not keep bringing the window forward.
            if !self.answered { a.note(self.alias, false, Instant::now()); }
        }
        if self.via_prompt { crate::autofill::ssh_question_ended(self.app); }
        changed(self.app);
    }
}

#[derive(Default)]
struct Asking {
    next: u64,
    pending: Option<Pending>,
    /// "Don't ask again for 10 minutes", by entry id and where it led. Emptied when the vault locks.
    remembered: HashMap<String, Instant>,
    /// Servers whose AI agent commands run without asking, by entry id and where it led; the value is the name.
    /// Only in memory: emptied when the vault locks, when access is turned off and when Notiq quits.
    auto: HashMap<String, String>,
    /// Refusals in a row, by name.
    denied: HashMap<String, (u32, Instant)>,
}

impl Asking {
    fn cooling(&self, alias: &str, now: Instant) -> bool {
        self.denied.get(alias).is_some_and(|(n, at)| *n >= DENIALS && now.duration_since(*at) < COOLDOWN)
    }

    fn auto_allowed(&self, kind: Kind, entry: &str, target: &str) -> bool {
        kind == Kind::Run && self.auto.contains_key(&remember_key(entry, target))
    }

    /// The box ticked in the question: for a connection ten minutes of not asking, for a command no more asking.
    fn keep(&mut self, kind: Kind, alias: &str, entry: &str, target: &str, now: Instant) {
        let key = remember_key(entry, target);
        match kind {
            Kind::Connect => { self.remembered.insert(key, now + REMEMBER_FOR); }
            Kind::Run => { self.auto.insert(key, alias.to_string()); }
            Kind::Trust => {}
        }
    }

    fn forget(&mut self) {
        self.remembered.clear();
        self.auto.clear();
    }

    fn note(&mut self, alias: &str, allowed: bool, now: Instant) {
        if allowed { self.denied.remove(alias); return; }
        let e = self.denied.entry(alias.to_string()).or_insert((0, now));
        if now.duration_since(e.1) >= COOLDOWN { e.0 = 0; }
        *e = (e.0 + 1, now);
    }
}

pub struct SshTerminalState {
    asking: Mutex<Asking>,
    /// One question on screen at a time.
    turn: tokio::sync::Mutex<()>,
    files: Mutex<()>,
    connections: AtomicUsize,
    listening: AtomicBool,
    /// Goes up to end every live connection.
    end: watch::Sender<u64>,
    tunnels: tunnel::Tunnels,
    /// Servers whose root requests are followed.
    sudo: sudo::Hub,
}

impl Default for SshTerminalState {
    fn default() -> Self {
        SshTerminalState {
            asking: Mutex::default(),
            turn: tokio::sync::Mutex::new(()),
            files: Mutex::default(),
            connections: AtomicUsize::new(0),
            listening: AtomicBool::new(false),
            end: watch::channel(0).0,
            tunnels: tunnel::Tunnels::default(),
            sudo: sudo::Hub::default(),
        }
    }
}

impl SshTerminalState {
    fn asking(&self) -> MutexGuard<'_, Asking> {
        self.asking.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn files(&self) -> MutexGuard<'_, ()> {
        self.files.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The vault locked: the next connection asks again. Connections already open stay.
    fn forget(&self) {
        self.asking().forget();
    }

    /// Ends every connection and answers an open question with no.
    pub fn end_all(&self) {
        {
            let mut a = self.asking();
            a.forget();
            a.pending = None;
        }
        self.tunnels.stop_all();
        self.sudo.stop_all();
        self.end.send_modify(|n| *n += 1);
    }
}

fn changed(app: &AppHandle) {
    let _ = app.emit_to("main", EVENT, ());
    // The prompt window asks the question when it can; it also hears when the question is gone.
    let _ = app.emit_to(crate::autofill::PROMPT_LABEL, EVENT, ());
}

fn bring_forward(app: &AppHandle) {
    let Some(w) = app.get_webview_window("main") else { return };
    let _ = w.show();
    let _ = w.unminimize();
    // Windows may refuse focus to a program in the background; being on top for a moment still shows the question.
    let pinned = w.is_always_on_top().unwrap_or(false);
    let _ = w.set_always_on_top(true);
    let _ = w.set_focus();
    let _ = w.set_always_on_top(pinned);
}

/// Asks in the main window and returns the target that was allowed. `Err` is what ssh shows.
async fn ask(app: &AppHandle, kind: Kind, alias: &str, entry: &str, host_key: Option<UnknownHost>, run: Option<(&str, &str)>, program: Option<who::Program>,
             on: &(dyn Fn() -> bool + Send + Sync)) -> Result<String, String> {
    let state = app.state::<SshTerminalState>();
    let vault = app.state::<VaultState>();
    // Read before waiting: what was turned off while this stood in line stays off.
    let mut ended = state.end.subscribe();
    let _turn = state.turn.lock().await;
    if ended.has_changed().unwrap_or(true) || !on() {
        return Err("Terminal access was turned off.".into());
    }
    let (answer, answered) = oneshot::channel();
    let id = {
        let current = target_of(&vault, entry);
        let mut a = state.asking();
        let now = Instant::now();
        if a.cooling(alias, now) {
            return Err("Refused or left unanswered a few times in a row. Try again in a minute.".into());
        }
        // A locked vault gives no target, so nothing runs unasked while it is locked.
        if let Some(target) = current {
            let remembered = kind == Kind::Connect && a.remembered.get(&remember_key(entry, &target)).is_some_and(|until| now < *until);
            if remembered || a.auto_allowed(kind, entry, &target) {
                return Ok(target);
            }
        }
        a.next += 1;
        a.pending = Some(Pending { via_prompt: false, id: a.next, kind, alias: alias.to_string(), entry: entry.to_string(), host_key, command: run.map(|r| r.0.to_string()), reason: run.map(|r| r.1.to_string()), program, shown: None, answer });
        a.next
    };
    let mut question = Question { app, id, alias, answered: false, via_prompt: false };
    // Asked in the autofill prompt window, like a browser request: it comes up on top, takes the unlock and the
    // answer, and hands the focus back to the terminal. The main window is only the way out when it can't be made.
    let via_prompt = {
        let app = app.clone();
        tokio::task::spawn_blocking(move || crate::autofill::prepare_prompt_for_ssh(&app)).await.unwrap_or(false)
    };
    question.via_prompt = via_prompt;
    if let Some(p) = state.asking().pending.as_mut().filter(|p| p.id == id) { p.via_prompt = via_prompt; }
    if !via_prompt { bring_forward(app); }
    changed(app);
    let reply = tokio::select! {
        r = tokio::time::timeout(ASK_FOR, answered) => r,
        _ = ended.changed() => Ok(Ok((false, false, None))),
    };
    let Ok(Ok((allow, remember, shown))) = reply else { return Err("Nobody answered in Notiq.".into()) };
    question.answered = true;
    let mut a = state.asking();
    a.note(alias, allow, Instant::now());
    let Some(target) = shown.filter(|_| allow) else { return Err("Not allowed in Notiq.".into()) };
    if remember {
        a.keep(kind, alias, entry, &target, Instant::now());
    }
    Ok(target)
}

// ── signing in to the real server ────────────────────────────────────────

/// Collects what the connector says (there is no terminal to say it in) and which server it didn't know.
#[derive(Default)]
struct Notes {
    approved: Vec<UnknownHost>,
    text: Mutex<String>,
    unknown: Mutex<Option<UnknownHost>>,
}

impl Sink for Notes {
    fn out(&self, data: &[u8]) {
        let mut text = self.text.lock().unwrap_or_else(|e| e.into_inner());
        if text.len() < 8192 { text.push_str(&String::from_utf8_lossy(data)); }
    }

    fn approve_host(&self, host: &UnknownHost) -> bool {
        // A changed key is never asked about for a program: it is replaced only from a screen in Notiq itself.
        if host.old.is_some() { return false; }
        let ok = self.approved.contains(host);
        if !ok { *self.unknown.lock().unwrap_or_else(|e| e.into_inner()) = Some(host.clone()); }
        ok
    }
}

/// Why signing in failed, in words for the terminal.
fn explain(notes: &str, error: String) -> String {
    if notes.contains("HOST KEY") && notes.contains("CHANGED") {
        "The server's key has CHANGED since it was trusted. Check it in Notiq's terminal before going on.".into()
    } else if notes.contains("DOES NOT MATCH") {
        "The server's key doesn't match the fingerprint saved with this entry.".into()
    } else if notes.contains("Enter passphrase") || notes.contains("didn't unlock this key") {
        "This key has a passphrase. Save it in the entry, then try again.".into()
    } else if error == "Cancelled." {
        "The server asks a question (such as a one-time code) that this way of connecting can't answer.".into()
    } else {
        error
    }
}

/// Connects and signs in, asking once about each server not trusted yet. `trust` returns `Ok` to go on.
async fn sign_in<F, Fut>(load: impl Fn() -> Result<Connect, String>, known: &KnownHosts, trust: F) -> Result<relay::Upstream, String>
where
    F: Fn(UnknownHost) -> Fut,
    Fut: std::future::Future<Output = Result<(), String>>,
{
    let mut approved: Vec<UnknownHost> = Vec::new();
    // The jump host and the server behind it can both be new.
    for _ in 0..3 {
        let notes = Arc::new(Notes { approved: approved.clone(), ..Default::default() });
        let sink: Arc<dyn Sink> = notes.clone();
        let prompter = crate::ssh_client::unattended(sink.clone());
        match crate::ssh_client::establish(&load()?, known, &prompter, &sink).await {
            Ok((conn, jump)) => return Ok(relay::Upstream { conn, _jump: jump }),
            Err(error) => {
                let unknown = notes.unknown.lock().unwrap_or_else(|e| e.into_inner()).take();
                match unknown {
                    Some(host) => {
                        trust(host.clone()).await?;
                        approved.push(host);
                    }
                    None => {
                        let text = notes.text.lock().unwrap_or_else(|e| e.into_inner()).clone();
                        return Err(explain(&text, error));
                    }
                }
            }
        }
    }
    Err("The server's identity couldn't be confirmed.".into())
}

fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}

fn hex(id: &[u8]) -> String {
    id.iter().map(|b| format!("{b:02x}")).collect()
}

fn now_ms() -> u64 {
    crate::vault_db::now_ms()
}

struct EntryGate {
    app: AppHandle,
    alias: String,
    /// Another view of ssh's socket, to notice that it left while the person is still being asked.
    ssh: std::net::TcpStream,
    /// Found out when the connection came in; shown in the question.
    program: Option<who::Program>,
}

/// Returns once the other end closed. ssh sends nothing while it waits for the login to be offered.
async fn left(socket: &std::net::TcpStream) {
    let mut byte = [0u8; 1];
    loop {
        match socket.peek(&mut byte) {
            Ok(0) => return,
            Err(e) if e.kind() != std::io::ErrorKind::WouldBlock => return,
            _ => tokio::time::sleep(Duration::from_millis(500)).await,
        }
    }
}

impl EntryGate {
    /// The entry this name stands for, if access is on. Checked against the open vault when there is one.
    fn entry(&self) -> Option<String> {
        let mut settings = Settings::load(&data_dir(&self.app).ok()?);
        if let Some((_, vault)) = self.app.state::<VaultState>().key_copy() {
            settings = settings.of(&hex(&vault));
        }
        settings.id_of(&self.alias).map(str::to_string)
    }
}

impl relay::Gate for EntryGate {
    fn still_on(&self) -> bool {
        self.entry().is_some()
    }

    async fn open(&self) -> Result<relay::Upstream, String> {
        tokio::select! {
            r = self.connect() => r,
            _ = left(&self.ssh) => Err("The program that asked has gone.".into()),
        }
    }
}

impl EntryGate {
    async fn connect(&self) -> Result<relay::Upstream, String> {
        let none = || format!("No terminal access for \"{}\". Turn it on in the entry in Notiq.", self.alias);
        let id = self.entry().ok_or_else(none)?;
        let (app, alias) = (&self.app, self.alias.as_str());
        let on = || self.entry().as_deref() == Some(id.as_str());
        let upstream = allow_and_sign_in(app, Kind::Connect, alias, &id, None, self.program.clone(), &on).await?;
        let state = app.state::<SshTerminalState>();
        if let Ok(dir) = data_dir(app) {
            let _files = state.files();
            let mut settings = Settings::load(&dir);
            if let Some(item) = settings.entries.get_mut(&id) {
                item.last_connected = Some(now_ms());
                let _ = settings.save(&dir);
                changed(app);
            }
        }
        Ok(upstream)
    }
}

/// Asks the person, then signs in to the server they allowed (asking again about a server not trusted yet).
async fn allow_and_sign_in(app: &AppHandle, kind: Kind, alias: &str, id: &str, run: Option<(&str, &str)>, program: Option<who::Program>,
                           on: &(dyn Fn() -> bool + Send + Sync)) -> Result<relay::Upstream, String> {
    let allowed = ask(app, kind, alias, id, None, run, program.clone(), on).await?;
    // Still on, and the same entry, now that the vault is open.
    if !on() {
        return Err(ENDED_BY_USER.into());
    }
    let vault = app.state::<VaultState>();
    let known = KnownHosts::new(data_dir(app)?.join("ssh_known_hosts.json"));
    sign_in(
        || {
            let connect = Connect::from_session(crate::ssh_connect::load_session_by_id(&vault, id)?)?;
            if app.state::<SshTerminalState>().sudo.installing(&sudo::server_of(&connect)) {
                return Err("The root helper is being installed on this server. Try again in a minute.".into());
            }
            if target_text(&connect) != allowed {
                return Err("The entry changed after you allowed it. Try again.".into());
            }
            Ok(connect)
        },
        &known,
        |host| {
            let program = program.clone();
            async move { ask(app, Kind::Trust, alias, id, Some(host), None, program, on).await.map(|_| ()) }
        },
    )
    .await
}

// ── the local listener ───────────────────────────────────────────────────

/// Notiq's key toward ssh.exe, made once. It only lets ssh tell that it reached this app: it signs in to nothing.
fn host_key(dir: &Path) -> Result<PrivateKey, String> {
    let path = dir.join(HOST_KEY_FILE);
    let stored = std::fs::read_to_string(&path).ok().map(Zeroizing::new).and_then(|t| PrivateKey::from_openssh(t.as_str()).ok());
    let key = match stored {
        Some(k) => k,
        None => {
            let made = crate::ssh_keygen::generate(crate::ssh_keygen::Kind::Ed25519, None, "notiq")?;
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
            crate::vault_fs::atomic_write(&path, made.private_key.as_bytes())?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).map_err(|e| e.to_string())?;
            }
            PrivateKey::from_openssh(&made.private_key).map_err(|e| e.to_string())?
        }
    };
    let public = key.public_key().to_openssh().map_err(|e| e.to_string())?;
    let line = format!("{HOST_ALIAS} {}\n", public.split_whitespace().take(2).collect::<Vec<_>>().join(" "));
    crate::vault_fs::atomic_write(&dir.join(KNOWN_FILE), line.as_bytes())?;
    Ok(key)
}

fn token_matches(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// The name asked for, when the first line carries the token.
fn read_hello(line: &[u8], token: &str) -> Option<String> {
    #[derive(Deserialize)]
    struct Hello {
        token: String,
        alias: String,
    }
    let hello: Hello = serde_json::from_slice(line).ok()?;
    (token_matches(&hello.token, token) && config::valid_alias(&hello.alias)).then_some(hello.alias)
}

/// The request of `notiq mcp`, when the first line carries the token.
fn read_request(line: &[u8], token: &str) -> Option<mcp::Op> {
    #[derive(Deserialize)]
    struct Hello {
        token: String,
        agent: mcp::Op,
    }
    let hello: Hello = serde_json::from_slice(line).ok()?;
    token_matches(&hello.token, token).then_some(hello.agent)
}

/// What came in: ssh wanting a server by name, or an agent asking for something.
enum Greeting {
    Ssh(String),
    Agent(mcp::Op),
}

async fn greet(stream: &mut tokio::net::TcpStream, token: &str) -> Option<Greeting> {
    let mut line = Vec::new();
    let mut byte = [0u8; 1];
    let read = async {
        while line.len() <= MAX_REQUEST {
            stream.read_exact(&mut byte).await.ok()?;
            if byte[0] == b'\n' {
                let ssh = if line.len() <= MAX_HELLO { read_hello(&line, token) } else { None };
                return ssh.map(Greeting::Ssh).or_else(|| read_request(&line, token).map(Greeting::Agent));
            }
            line.push(byte[0]);
        }
        None
    };
    let greeting = tokio::time::timeout(Duration::from_secs(5), read).await.ok()??;
    if matches!(greeting, Greeting::Ssh(_)) {
        stream.write_all(format!("{HELLO_OK}\n").as_bytes()).await.ok()?;
    }
    Some(greeting)
}

/// The stream, and a second handle on the same socket.
fn twice(stream: tokio::net::TcpStream) -> std::io::Result<(tokio::net::TcpStream, std::net::TcpStream)> {
    let std = stream.into_std()?;
    let other = std.try_clone()?;
    Ok((tokio::net::TcpStream::from_std(std)?, other))
}

/// Starts listening (once per run) and publishes where.
fn listen(app: &AppHandle) -> Result<(), String> {
    let dir = data_dir(app)?;
    let key = host_key(&dir)?;
    let state = app.state::<SshTerminalState>();
    if state.listening.load(Ordering::SeqCst) {
        return Ok(());
    }
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).map_err(|e| e.to_string())?;
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let token: String = rand::random::<[u8; 32]>().iter().map(|b| format!("{b:02x}")).collect();
    let doc = serde_json::to_vec(&Ipc { port, token: token.clone() }).map_err(|e| e.to_string())?;
    crate::vault_fs::atomic_write(&dir.join(IPC_FILE), &doc)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir.join(IPC_FILE), std::fs::Permissions::from_mode(0o600)).map_err(|e| e.to_string())?;
    }
    state.listening.store(true, Ordering::SeqCst);

    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let Ok(listener) = tokio::net::TcpListener::from_std(listener) else { return };
        loop {
            let Ok((mut stream, peer)) = listener.accept().await else {
                tokio::time::sleep(Duration::from_millis(200)).await;
                continue;
            };
            let (app, token, key) = (app.clone(), token.clone(), key.clone());
            tauri::async_runtime::spawn(async move {
                let _ = stream.set_nodelay(true);
                let state = app.state::<SshTerminalState>();
                if state.connections.fetch_add(1, Ordering::SeqCst) < MAX_CONNECTIONS {
                    let enabled = data_dir(&app).is_ok_and(|d| Settings::load(&d).enabled);
                    if enabled {
                        if let Some(greeting) = greet(&mut stream, &token).await {
                            let end = state.end.subscribe();
                            // Found while the proxy is still connected; never allowed to hold the connection up.
                            let program = tokio::time::timeout(
                                Duration::from_secs(2),
                                tokio::task::spawn_blocking(move || who::caller(peer.port(), port)),
                            ).await.ok().and_then(|r| r.ok()).flatten();
                            if let Ok((mut stream, peer_side)) = twice(stream) {
                                match greeting {
                                    Greeting::Ssh(alias) => relay::serve(stream, key, EntryGate { app: app.clone(), alias, ssh: peer_side, program }, end).await,
                                    Greeting::Agent(op) => {
                                        // An agent that gave up takes its question, or its command, with it.
                                        let answer = tokio::select! {
                                            a = agent::serve(&app, op, program) => Some(a),
                                            _ = left(&peer_side) => None,
                                        };
                                        if let Some(line) = answer.and_then(|a| serde_json::to_string(&a).ok()) {
                                            let _ = stream.write_all(format!("{line}\n").as_bytes()).await;
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                state.connections.fetch_sub(1, Ordering::SeqCst);
            });
        }
    });
    Ok(())
}

/// At app start.
pub fn start(app: &AppHandle) {
    let handle = app.clone();
    app.listen_any(STATE_EVENT, move |event| {
        if event.payload().contains("\"unlocked\":false") {
            let state = handle.state::<SshTerminalState>();
            state.forget();
            state.sudo.stop_all();
            let _ = handle.emit_to("main", sudo::CHANGED, ());
            // Terminal connections stay. A tunnel stays too unless it was started with "close when the vault locks".
            state.tunnels.stop_on_lock();
            let _ = handle.emit_to("main", tunnel::CHANGED, ());
        } else if event.payload().contains("\"unlocked\":true") {
            sudo::resume(&handle);
        }
        // A question waiting for the vault shows its details once it is open.
        changed(&handle);
    });
    sudo::resume(app);
    // Also the SSH config lines a crash left behind.
    on_config(app, |settings, ssh, _, exe| {
        unlink(settings, ssh, exe);
        pause(settings);
    });
    // Still answered, so that a program is told access is off rather than to open Notiq.
    if cfg!(windows) && data_dir(app).is_ok_and(|d| !Settings::load(&d).paused.is_empty()) {
        let _ = listen(app);
    }
}

// ── commands ─────────────────────────────────────────────────────────────

fn from_main(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == "main" { Ok(()) } else { Err("Not available here.".into()) }
}

/// The window that answers questions: the autofill prompt window (`true`), or the main window (`false`) when the
/// prompt couldn't be made.
fn question_window(window: &WebviewWindow) -> Result<bool, String> {
    match window.label() {
        "main" => Ok(false),
        l if l == crate::autofill::PROMPT_LABEL => Ok(true),
        _ => Err("Not available here.".into()),
    }
}

fn usable() -> Result<(), String> {
    if cfg!(windows) { Ok(()) } else { Err("This is only available on Windows for now.".into()) }
}

fn ssh_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().home_dir().map_err(|e| e.to_string())?.join(".ssh"))
}

/// The settings of the open vault.
fn open_settings(app: &AppHandle, vault: &VaultState) -> Result<(PathBuf, Settings), String> {
    let (_, id) = vault.key_copy().ok_or(ERR_LOCKED)?;
    let dir = data_dir(app)?;
    let mut settings = Settings::load(&dir).of(&hex(&id));
    let live = vault.with_db(|db, _, _, _| {
        Ok((db.entries.iter().filter(|(_, e)| e.is_live()).map(|(id, _)| id.to_string()).collect::<std::collections::HashSet<_>>(), false))
    })?;
    let dropped = drop_gone(&mut settings, |id| live.contains(id), &ssh_dir(app)?);
    let found = new_entries(vault, &settings)?;
    if take_in(&mut settings, found) || dropped {
        settings.save(&dir)?;
    }
    Ok((dir, settings))
}

fn block_for(vault: &VaultState, dir: &Path, id: &str, alias: &str) -> Result<HostBlock, String> {
    let session = crate::ssh_connect::load_session_by_id(vault, id)?;
    let user = session.user.ok_or("This entry has no user name")?;
    Ok(HostBlock {
        alias: alias.to_string(),
        user,
        proxy_exe: std::env::current_exe().map_err(|e| e.to_string())?,
        known_hosts: dir.join(KNOWN_FILE),
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    available: bool,
    enabled: bool,
    alias: String,
    config_block: String,
    config_path: String,
    config_state: &'static str,
    last_connected: Option<u64>,
    problem: Option<String>,
    /// ssh refuses the config because another account can change it.
    access: Option<config::AccessProblem>,
}

fn status_of(app: &AppHandle, vault: &VaultState, id: &str) -> Result<Status, String> {
    let (dir, settings) = open_settings(app, vault)?;
    let item = settings.entries.get(id).filter(|_| settings.enabled);
    let ssh = ssh_dir(app)?;
    let mut status = Status {
        available: cfg!(windows),
        enabled: item.is_some(),
        alias: match item.or_else(|| settings.paused.get(id)) {
            Some(i) => i.alias.clone(),
            None => suggest_alias(&crate::ssh_connect::title_by_id(vault, id)?, &settings, id),
        },
        config_block: String::new(),
        config_path: ssh.join("config").display().to_string(),
        config_state: "absent",
        last_connected: item.and_then(|i| i.last_connected),
        problem: None,
        access: None,
    };
    match block_for(vault, &dir, id, &status.alias).and_then(|b| Ok((config::render(&b)?, b))) {
        Ok((text, block)) => {
            if status.enabled {
                status.config_block = text;
                match config::state(&ssh, &block) {
                    Ok(ConfigState::Added) => status.config_state = "added",
                    Ok(ConfigState::Outdated) => status.config_state = "outdated",
                    Ok(ConfigState::Absent) => {}
                    Err(e) => status.problem = Some(e),
                }
                if status.config_state != "absent" {
                    status.access = config::access_problem(&ssh, &block.alias);
                }
            }
        }
        Err(e) => status.problem = Some(e),
    }
    Ok(status)
}

#[tauri::command(async)]
pub fn ssh_terminal_status(path: String, window: WebviewWindow, app: AppHandle, vault: State<'_, VaultState>) -> Result<Status, String> {
    from_main(&window)?;
    let id = crate::ssh_connect::entry_id(&vault, &path)?;
    status_of(&app, &vault, &id)
}

/// With access off as a whole, nothing kept from before may come back with it. Returns what couldn't be taken out
/// of the SSH config; those names are kept, so a later try can still find them.
fn clear_out(settings: &mut Settings, ssh: &Path) -> Option<String> {
    let mut failed = None;
    settings.entries.retain(|_, item| match config::remove(ssh, &item.alias) {
        Ok(_) => false,
        Err(e) => {
            failed = Some(e);
            true
        }
    });
    failed
}

fn left_in_config(why: String) -> String {
    format!("Terminal access is off, but Notiq's lines couldn't be removed from your SSH config: {why}")
}

/// Off first and saved; the SSH config comes after, and failing there changes nothing about access.
fn turn_off(dir: &Path, ssh: &Path, end: impl FnOnce()) -> Result<(), String> {
    let mut settings = Settings::load(dir);
    settings.enabled = false;
    settings.agents = false;
    settings.paused.clear();
    settings.last.clear();
    settings.relink.clear();
    settings.save(dir)?;
    end();
    let failed = clear_out(&mut settings, ssh);
    settings.save(dir)?;
    failed.map_or(Ok(()), |e| Err(left_in_config(e)))
}

fn turn_off_entry(dir: &Path, ssh: &Path, mut settings: Settings, id: &str) -> Result<(), String> {
    settings.off.insert(id.to_string());
    let item = settings.entries.remove(id);
    let Some(item) = item else { return settings.save(dir) };
    settings.save(dir)?;
    config::remove(ssh, &item.alias).map(|_| ()).map_err(left_in_config)
}

#[tauri::command(async)]
pub fn ssh_terminal_enable(path: String, alias: String, window: WebviewWindow, app: AppHandle, vault: State<'_, VaultState>) -> Result<Status, String> {
    from_main(&window)?;
    usable()?;
    // No dots: a name like a real host's would send that host's commands here instead.
    if !config::valid_alias(&alias) || alias.contains('.') || alias == "localhost" {
        return Err("Use small letters, numbers, dash or underscore, starting with a letter or number.".into());
    }
    let id = crate::ssh_connect::entry_id(&vault, &path)?;
    {
        let state = app.state::<SshTerminalState>();
        let _files = state.files();
        let (dir, mut settings) = open_settings(&app, &vault)?;
        // A name waiting for its entry to come back is taken too.
        if settings.entries.iter().chain(&settings.paused).any(|(other, i)| *other != id && i.alias == alias) {
            return Err("Another entry already uses this terminal name.".into());
        }
        // An entry that can't connect this way isn't turned on.
        let block = block_for(&vault, &dir, &id, &alias)?;
        config::render(&block)?;
        let old = settings.entries.get(&id).or_else(|| settings.paused.get(&id)).cloned();
        // A renamed entry that was in the SSH config moves with its new name.
        if let Some(old) = old.as_ref().filter(|o| o.alias != alias) {
            let ssh = ssh_dir(&app)?;
            let was = block_for(&vault, &dir, &id, &old.alias)?;
            if config::state(&ssh, &was)? != ConfigState::Absent {
                config::add(&ssh, &block)?;
                config::remove(&ssh, &old.alias)?;
            }
        }
        if !settings.enabled {
            clear_out(&mut settings, &ssh_dir(&app)?);
            settings.entries.clear();
        }
        settings.enabled = true;
        settings.off.remove(&id);
        settings.paused.remove(&id);
        settings.entries.insert(id.clone(), Item { alias, last_connected: old.and_then(|o| o.last_connected) });
        relink(&mut settings, &ssh_dir(&app)?, &dir, &std::env::current_exe().map_err(|e| e.to_string())?);
        settings.save(&dir)?;
    }
    listen(&app)?;
    status_of(&app, &vault, &id)
}

#[tauri::command(async)]
pub fn ssh_terminal_disable(path: String, window: WebviewWindow, app: AppHandle, vault: State<'_, VaultState>) -> Result<Status, String> {
    from_main(&window)?;
    let id = crate::ssh_connect::entry_id(&vault, &path)?;
    {
        let state = app.state::<SshTerminalState>();
        let _files = state.files();
        let (dir, mut settings) = open_settings(&app, &vault)?;
        state.forget();
        // Its open connections end by themselves within a few seconds (`still_on`).
        turn_off_entry(&dir, &ssh_dir(&app)?, std::mem::take(&mut settings), &id)?;
    }
    status_of(&app, &vault, &id)
}

#[tauri::command(async)]
pub fn ssh_terminal_config_add(path: String, window: WebviewWindow, app: AppHandle, vault: State<'_, VaultState>) -> Result<Status, String> {
    from_main(&window)?;
    usable()?;
    let id = crate::ssh_connect::entry_id(&vault, &path)?;
    {
        let state = app.state::<SshTerminalState>();
        let _files = state.files();
        let (dir, settings) = open_settings(&app, &vault)?;
        let item = settings.entries.get(&id).filter(|_| settings.enabled).ok_or("Turn terminal access on first.")?;
        config::add(&ssh_dir(&app)?, &block_for(&vault, &dir, &id, &item.alias)?)?;
    }
    status_of(&app, &vault, &id)
}

#[tauri::command(async)]
pub fn ssh_terminal_config_remove(path: String, window: WebviewWindow, app: AppHandle, vault: State<'_, VaultState>) -> Result<Status, String> {
    from_main(&window)?;
    let id = crate::ssh_connect::entry_id(&vault, &path)?;
    {
        let state = app.state::<SshTerminalState>();
        let _files = state.files();
        let (_, settings) = open_settings(&app, &vault)?;
        if let Some(item) = settings.entries.get(&id) {
            config::remove(&ssh_dir(&app)?, &item.alias)?;
        }
    }
    status_of(&app, &vault, &id)
}

/// Only on the person's own click: takes away the access that makes ssh refuse `config` and `notiq_config`.
#[tauri::command(async)]
pub fn ssh_terminal_fix_access(path: String, window: WebviewWindow, app: AppHandle, vault: State<'_, VaultState>) -> Result<Status, String> {
    from_main(&window)?;
    usable()?;
    let id = crate::ssh_connect::entry_id(&vault, &path)?;
    {
        let state = app.state::<SshTerminalState>();
        let _files = state.files();
        let (_, settings) = open_settings(&app, &vault)?;
        let item = settings.entries.get(&id).filter(|_| settings.enabled).ok_or("Turn terminal access on first.")?;
        let ssh = ssh_dir(&app)?;
        config::fix_access(|| config::access_problem(&ssh, &item.alias))?;
    }
    status_of(&app, &vault, &id)
}

#[derive(Serialize)]
pub struct Overview {
    available: bool,
    enabled: bool,
    count: usize,
    agents: bool,
    /// Servers whose agent commands now run without asking.
    auto: Vec<String>,
    /// Where this app is, for the line that adds it to an agent.
    exe: String,
}

fn overview(app: &AppHandle) -> Result<Overview, String> {
    // Entries added since the last look are listed, when the vault is open to read them.
    let _ = open_settings(app, &app.state::<VaultState>());
    let settings = Settings::load(&data_dir(app)?);
    let mut auto: Vec<String> = app.state::<SshTerminalState>().asking().auto.values().cloned().collect();
    auto.sort_unstable();
    Ok(Overview {
        auto,
        available: cfg!(windows),
        enabled: settings.enabled,
        count: if settings.enabled { settings.entries.len() } else { 0 },
        agents: settings.enabled && settings.agents,
        exe: std::env::current_exe().map(|p| p.display().to_string()).unwrap_or_default(),
    })
}

#[tauri::command]
pub fn ssh_terminal_overview(window: WebviewWindow, app: AppHandle) -> Result<Overview, String> {
    from_main(&window)?;
    overview(&app)
}

/// Off turns every entry off, takes the blocks out of the SSH config and ends live connections.
#[tauri::command(async)]
pub fn ssh_terminal_set_enabled(enabled: bool, window: WebviewWindow, app: AppHandle, vault: State<'_, VaultState>) -> Result<Overview, String> {
    from_main(&window)?;
    {
        let state = app.state::<SshTerminalState>();
        let _files = state.files();
        let dir = data_dir(&app)?;
        if enabled {
            usable()?;
            // As elsewhere: only an unlocked app turns on something that lets programs in.
            let (_, mut settings) = open_settings(&app, &vault)?;
            if !settings.enabled {
                clear_out(&mut settings, &ssh_dir(&app)?);
                settings.entries.clear();
            }
            settings.enabled = true;
            resume(&mut settings);
            relink(&mut settings, &ssh_dir(&app)?, &dir, &std::env::current_exe().map_err(|e| e.to_string())?);
            settings.save(&dir)?;
            // Lists the entries straight away.
            open_settings(&app, &vault)?;
        } else {
            // Turning off works also while locked, and first of all stops new connections.
            let ssh = ssh_dir(&app)?;
            let off = turn_off(&dir, &ssh, || state.end_all());
            changed(&app);
            off?;
        }
    }
    if enabled {
        listen(&app)?;
    }
    changed(&app);
    overview(&app)
}

/// Whether AI agents may ask to run commands. Needs terminal access on, and only an open vault turns it on.
#[tauri::command(async)]
pub fn ssh_terminal_set_agents(enabled: bool, window: WebviewWindow, app: AppHandle, vault: State<'_, VaultState>) -> Result<Overview, String> {
    from_main(&window)?;
    {
        let state = app.state::<SshTerminalState>();
        let _files = state.files();
        let dir = data_dir(&app)?;
        let mut settings = if enabled {
            usable()?;
            open_settings(&app, &vault)?.1
        } else {
            Settings::load(&dir)
        };
        if enabled && !settings.enabled {
            return Err("Turn on terminal access first.".into());
        }
        settings.agents = enabled;
        settings.save(&dir)?;
        if !enabled {
            state.asking().auto.clear();
        }
    }
    changed(&app);
    overview(&app)
}

/// Every server asks again from the next command on.
#[tauri::command]
pub fn ssh_terminal_stop_auto(window: WebviewWindow, app: AppHandle) -> Result<Overview, String> {
    from_main(&window)?;
    app.state::<SshTerminalState>().asking().auto.clear();
    changed(&app);
    overview(&app)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    id: u64,
    kind: Kind,
    alias: String,
    title: String,
    target: String,
    locked: bool,
    host_key: Option<UnknownHost>,
    command: Option<String>,
    reason: Option<String>,
    /// Which program asked, as far as Notiq could tell. Not proof.
    program: Option<String>,
    program_path: Option<String>,
}

#[tauri::command]
pub fn ssh_terminal_pending(window: WebviewWindow, state: State<'_, SshTerminalState>, vault: State<'_, VaultState>) -> Result<Option<Request>, String> {
    let in_prompt = question_window(&window)?;
    let found = state.asking().pending.as_ref().filter(|p| p.via_prompt == in_prompt).map(|p| (p.id, p.kind, p.alias.clone(), p.entry.clone(), p.host_key.clone(), p.command.clone(), p.reason.clone(), p.program.clone()));
    let Some((id, kind, alias, entry, host_key, command, reason, program)) = found else { return Ok(None) };
    let locked = vault.key_copy().is_none();
    let (mut title, mut target) = (alias.clone(), String::new());
    if !locked {
        if let Ok(session) = crate::ssh_connect::load_session_by_id(&vault, &entry) {
            title = session.title.clone();
            if let Ok(c) = Connect::from_session(session) {
                target = target_text(&c);
            }
        }
    }
    if let Some(p) = state.asking().pending.as_mut().filter(|p| p.id == id) {
        p.shown = Some(target.clone()).filter(|t| !t.is_empty());
    }
    let (program, program_path) = match program {
        Some(p) => (Some(p.label), Some(p.path).filter(|s| !s.is_empty())),
        None => (None, None),
    };
    Ok(Some(Request { id, kind, alias, title, target, locked, host_key, command, reason, program, program_path }))
}

/// Answers the question with this id (an older answer finds nothing). Allowing needs an open vault.
#[tauri::command]
pub fn ssh_terminal_answer(id: u64, allow: bool, remember: bool, window: WebviewWindow, state: State<'_, SshTerminalState>, vault: State<'_, VaultState>) -> Result<(), String> {
    let in_prompt = question_window(&window)?;
    if allow && vault.key_copy().is_none() {
        return Err(ERR_LOCKED.into());
    }
    let pending = {
        let mut a = state.asking();
        match &a.pending {
            Some(p) if p.id == id && p.via_prompt == in_prompt => a.pending.take(),
            _ => None,
        }
    };
    if let Some(p) = pending {
        let _ = p.answer.send((allow, remember, p.shown));
    }
    Ok(())
}

#[cfg(test)]
mod auto_tests {
    use super::*;

    #[test]
    fn auto_approval_is_for_commands_on_that_entry_as_it_was_and_is_forgotten() {
        let mut a = Asking::default();
        a.keep(Kind::Run, "web", "id1", "u@h:22", Instant::now());
        assert!(a.auto_allowed(Kind::Run, "id1", "u@h:22"));
        assert!(!a.auto_allowed(Kind::Connect, "id1", "u@h:22"));
        assert!(!a.auto_allowed(Kind::Run, "id1", "root@h:22"));
        assert!(!a.auto_allowed(Kind::Run, "id2", "u@h:22"));
        a.forget();
        assert!(!a.auto_allowed(Kind::Run, "id1", "u@h:22"));
    }

    #[test]
    fn every_ssh_entry_is_on_unless_it_was_turned_off() {
        let mut s = Settings { enabled: true, ..Default::default() };
        s.off.insert("b".into());
        let found = || vec![("a".to_string(), "Web".to_string()), ("b".to_string(), "Db".to_string()), ("c".to_string(), "web".to_string())];
        assert!(take_in(&mut s, found()));
        assert_eq!(s.id_of("web"), Some("a"));
        assert_eq!(s.id_of("web-2"), Some("c"));
        assert!(!s.entries.contains_key("b"));
        assert!(!take_in(&mut s, found()));
        assert!(!take_in(&mut Settings::default(), found()));
    }

    #[test]
    fn access_does_not_last_past_closing_but_names_do() {
        let mut s = Settings { enabled: true, agents: true, ..Default::default() };
        s.entries.insert("a".into(), Item { alias: "web".into(), last_connected: Some(7) });
        pause(&mut s);
        assert!(!s.enabled && !s.agents && s.entries.is_empty() && s.paused["a"].alias == "web");
        // A second start keeps them waiting.
        pause(&mut s);
        assert_eq!(s.paused.len(), 1);
        // Switching another entry on doesn't bring this one back; a new one can't take its name.
        s.enabled = true;
        assert!(take_in(&mut s, [("a".to_string(), "Web".to_string()), ("b".to_string(), "Web".to_string())]));
        assert!(!s.entries.contains_key("a"));
        assert_eq!(s.entries["b"].alias, "web-2");
        resume(&mut s);
        assert_eq!(s.entries["a"], Item { alias: "web".into(), last_connected: Some(7) });
        assert!(s.paused.is_empty() && !s.off.contains("a"));

        // Left off for a whole session, it stays off when the others come back.
        pause(&mut s);
        s.enabled = true;
        s.off.remove("b");
        s.entries.insert("b".into(), s.paused.remove("b").unwrap());
        pause(&mut s);
        s.enabled = true;
        resume(&mut s);
        assert!(s.entries.contains_key("b") && !s.entries.contains_key("a") && s.paused.contains_key("a"));
    }

    #[test]
    fn a_deleted_entry_that_waited_gives_up_its_name() {
        let ssh = std::env::temp_dir().join(format!("notiq-gone-{}", rand::random::<u64>()));
        let mut s = Settings { enabled: true, ..Default::default() };
        s.entries.insert("a".into(), Item { alias: "web".into(), last_connected: None });
        pause(&mut s);
        s.relink.insert("a".into(), "alice".into());
        assert!(drop_gone(&mut s, |_| false, &ssh));
        assert!(s.paused.is_empty() && s.relink.is_empty() && s.last.is_empty());
        let _ = std::fs::remove_dir_all(&ssh);
    }

    #[test]
    fn quitting_takes_its_own_ssh_config_lines_out_and_starting_puts_them_back() {
        let root = std::env::temp_dir().join(format!("notiq-relink-{}", rand::random::<u64>()));
        let (ssh, exe) = (root.join(".ssh"), root.join("notiq.exe"));
        let mut s = Settings { enabled: true, ..Default::default() };
        s.entries.insert("a".into(), Item { alias: "web".into(), last_connected: None });
        let block = HostBlock { alias: "web".into(), user: "alice".into(), proxy_exe: exe.clone(), known_hosts: root.join(KNOWN_FILE) };
        config::add(&ssh, &block).unwrap();

        unlink(&mut s, &ssh, &root.join("other.exe"));
        assert!(s.relink.is_empty());
        unlink(&mut s, &ssh, &exe);
        assert_eq!(config::state(&ssh, &block).unwrap(), ConfigState::Absent);
        relink(&mut s, &ssh, &root, &exe);
        assert_eq!(config::state(&ssh, &block).unwrap(), ConfigState::Added);
        assert!(s.relink.is_empty());
        let _ = std::fs::remove_dir_all(&root);
    }
}
