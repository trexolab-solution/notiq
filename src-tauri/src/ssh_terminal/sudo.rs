//! Notiq's side of the root helper (`sudo-helper/`): follow a server's waiting requests over its own SSH session,
//! show them, and sign the ones the person approves.
//!
//! The approval key and each entry's server id are derived from the vault key, so neither is stored anywhere and
//! neither exists while the vault is locked. A server only gets the public half.

use chacha20poly1305::aead::Aead;
use chacha20poly1305::{Key, KeyInit, XChaCha20Poly1305, XNonce};
use rand::{rngs::OsRng, RngCore};
use russh::ChannelMsg;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use ed25519_dalek::SigningKey;
use hkdf::Hkdf;
use notiq_sudo::protocol::{FromClient, ToClient};
use notiq_sudo::{sign, Request};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::sync::mpsc;
use zeroize::Zeroizing;

use super::{data_dir, from_main, hex, sign_in, sudo_log, sudo_window, SshTerminalState};
use crate::ssh_client::{Connect, KnownHosts};
use crate::vault::{VaultState, ERR_LOCKED};

pub const CHANGED: &str = "sudo:changed";
const BRIDGE: &str = "/usr/local/libexec/notiq-sudod bridge";
/// Everything waiting on one server, as one line.
const MAX_LINE: u64 = 4 * 1024 * 1024;
/// The cap on "don't ask again": this long, this many runs, and only the very same command.
const GRANT_FOR: Duration = Duration::from_secs(10 * 60);
const GRANT_RUNS: u32 = 5;

fn derive(vault_key: &[u8], info: &[u8]) -> Zeroizing<[u8; 32]> {
    let mut out = Zeroizing::new([0u8; 32]);
    Hkdf::<Sha256>::new(Some(b"notiq-sudo-v1"), vault_key)
        .expand(info, out.as_mut())
        .expect("32 bytes is a valid length");
    out
}

const DEVICE_FILE: &str = "ssh_sudo_device";

/// The entries whose server has been heard from or set up, so the card doesn't offer to set up what is there.
/// Only what to show: nothing is allowed or refused by it.
const INSTALLED_FILE: &str = "ssh_sudo_installed.json";

fn installed_entries(dir: &std::path::Path) -> HashSet<String> {
    std::fs::read(dir.join(INSTALLED_FILE)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn note_installed(dir: &std::path::Path, entry: &str, there: bool) {
    let mut all = installed_entries(dir);
    let changed = if there { all.insert(entry.to_string()) } else { all.remove(entry) };
    if changed {
        if let Ok(json) = serde_json::to_vec(&all) {
            let _ = crate::vault::atomic_write(&dir.join(INSTALLED_FILE), &json);
        }
    }
}

/// This computer's own approval key, so that one computer can be told from another and taken off a server. Made
/// once, kept outside the synced vault and encrypted with a key from it.
fn device_key(dir: &std::path::Path, vault_key: &[u8]) -> Result<SigningKey, String> {
    let seal = derive(vault_key, b"device key");
    let cipher = XChaCha20Poly1305::new(Key::from_slice(seal.as_ref()));
    let path = dir.join(DEVICE_FILE);
    // Two first uses at once must not end with two keys.
    static MAKING: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _making = MAKING.lock().unwrap_or_else(|e| e.into_inner());
    let stored = match std::fs::read(&path) {
        Ok(stored) => Some(stored),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        // There but unreadable for now: replacing it would take this computer off every server.
        Err(e) => return Err(format!("Couldn't read this computer's key: {e}")),
    };
    if let Some(stored) = stored {
        // Another vault's, or damaged: a new one is made below.
        if let Some(seed) = stored.split_at_checked(24).and_then(|(nonce, sealed)| cipher.decrypt(XNonce::from_slice(nonce), sealed).ok()) {
            if let Ok(seed) = <[u8; 32]>::try_from(seed.as_slice()) {
                return Ok(SigningKey::from_bytes(&seed));
            }
        }
    }
    let (mut seed, mut nonce) = (Zeroizing::new([0u8; 32]), [0u8; 24]);
    OsRng.fill_bytes(seed.as_mut());
    OsRng.fill_bytes(&mut nonce);
    let mut out = nonce.to_vec();
    out.extend(cipher.encrypt(XNonce::from_slice(&nonce), seed.as_slice()).map_err(|_| "Couldn't protect this computer's key")?);
    crate::vault::atomic_write(&path, &out)?;
    Ok(SigningKey::from_bytes(&seed))
}

/// What a person compares between two screens: the start of the key.
fn device_code(key: &str) -> String {
    key.as_bytes().chunks(4).take(4).map(|c| String::from_utf8_lossy(c).into_owned()).collect::<Vec<_>>().join(" ")
}

fn public_hex(key: &SigningKey) -> String {
    hex(key.verifying_key().as_bytes())
}

/// This computer's name, as far as it can stand in a command.
fn device_name() -> String {
    let name = std::env::var("COMPUTERNAME").or_else(|_| std::env::var("HOSTNAME")).unwrap_or_default();
    let plain: String = name.chars().filter(|c| c.is_ascii_alphanumeric() || "-_.".contains(*c)).take(40).collect();
    if plain.is_empty() { "computer".into() } else { plain }
}

/// Where install.sh puts the helper, which also changes the list of computers.
const HELPER: &str = "/usr/local/libexec/notiq-sudod";

/// A request that changes who may approve.
#[derive(Serialize, Debug, PartialEq)]
pub struct ApproverChange {
    add: bool,
    name: String,
    code: String,
    /// The key in question is this computer's own.
    this: bool,
}

/// Whether a request looks as if it may change who approves, in whatever words. It can't see every way: any root
/// command can edit the file.
fn touches_approvers(request: &Request) -> bool {
    let words = request.argv.iter().map(String::as_str).chain(request.script.as_ref().map(|s| s.text.as_str()));
    let all = words.collect::<Vec<_>>().join(" ");
    all.contains("/etc/notiq") || all.contains("--approver") || (all.contains("notiq-sudod") && all.contains("approvers"))
}

fn approver_change(request: &Request) -> Option<ApproverChange> {
    let [program, word, action, key, rest @ ..] = request.argv.as_slice() else { return None };
    let add = match action.as_str() { "add" => true, "remove" => false, _ => return None };
    let exact = program == HELPER && word == "approvers" && key.len() == 64
        && key.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) && rest.len() <= usize::from(add);
    // `this` is filled in by the one who knows its own key.
    exact.then(|| ApproverChange { add, name: rest.first().map(|n| shown(n)).unwrap_or_default(), code: device_code(key), this: false })
}

fn server_id(vault_key: &[u8], entry: &str) -> String {
    hex(&derive(vault_key, format!("server {entry}").as_bytes())[..16])
}

/// Servers another vault or entry set up, by entry: the id each one said is its own. Kept on this computer.
const JOINED_FILE: &str = "ssh_sudo_joined.json";

fn joined(dir: &std::path::Path) -> Result<HashMap<String, String>, String> {
    let why = |e: String| format!("Couldn't read this computer's list of server ids: {e}");
    match std::fs::read(dir.join(JOINED_FILE)) {
        Ok(json) => serde_json::from_slice(&json).map_err(|e| why(e.to_string())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(HashMap::new()),
        // Read as empty it would change which key signs, and lose the other records at the next write.
        Err(e) => Err(why(e.to_string())),
    }
}

fn is_server_id(text: &str) -> bool {
    text.len() == 32 && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// Takes in what a server's /etc/notiq/server_id holds (empty: no helper there). What isn't an id changes nothing.
/// True when what is remembered changed.
fn learn(dir: &std::path::Path, vault_key: &[u8], entry: &str, said: &str) -> Result<bool, String> {
    let said = said.trim();
    let id = is_server_id(said);
    if !id && !said.is_empty() {
        return Ok(false);
    }
    static WRITING: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _writing = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    let mut all = joined(dir)?;
    let changed = if id && said != server_id(vault_key, entry) {
        all.insert(entry.to_string(), said.to_string()).as_deref() != Some(said)
    } else {
        all.remove(entry).is_some()
    };
    if changed {
        let json = serde_json::to_vec(&all).map_err(|e| e.to_string())?;
        crate::vault::atomic_write(&dir.join(JOINED_FILE), &json).map_err(|e| format!("Couldn't remember this server's id: {e}"))?;
    }
    Ok(changed)
}

/// The id of this entry's server, and the key this computer approves it with. `at` is where the entry leads now.
///
/// A server set up elsewhere chose its id itself, so it could claim another server's and pass on that one's
/// requests. Its key is therefore this entry's at this address alone: what is signed for it counts nowhere else.
fn identity(dir: &std::path::Path, vault_key: &[u8], entry: &str, at: &str) -> Result<(String, SigningKey), String> {
    let device = device_key(dir, vault_key)?;
    Ok(match joined(dir)?.remove(entry).filter(|id| is_server_id(id)) {
        Some(id) => (id, SigningKey::from_bytes(&derive(device.as_bytes(), format!("entry {entry} at {at}").as_bytes()))),
        None => (server_id(vault_key, entry), device),
    })
}

/// The key that may sign this request. It is picked again for every signature, and only for the server the request
/// names: what is remembered about the entry can change while its requests wait.
fn signer(dir: &std::path::Path, vault_key: &[u8], entry: &str, at: &str, request: &Request) -> Result<SigningKey, String> {
    let (id, key) = identity(dir, vault_key, entry, at)?;
    if id != request.server_id {
        return Err("This request names another server than the entry now leads to. Turn watching off and on again.".into());
    }
    Ok(key)
}

/// Where the entry leads now; empty when it can't be read.
fn leads_to(vault: &VaultState, entry: &str) -> String {
    let session = crate::ssh_connect::load_session_by_id(vault, entry).ok();
    session.and_then(|s| Connect::from_session(s).ok()).map(|c| server_of(&c)).unwrap_or_default()
}

/// Prints the server's id behind a mark: a login may print things of its own around it.
const READ_ID: &str = "/bin/sh -c 'echo \"notiq-id:$(cat /etc/notiq/server_id 2>/dev/null):\"'";

fn learn_answer(dir: &std::path::Path, vault_key: &[u8], entry: &str, output: &str) -> Result<bool, String> {
    let said = output.lines().find_map(|line| line.split_once("notiq-id:")?.1.split_once(':').map(|(id, _)| id));
    learn(dir, vault_key, entry, said.ok_or("Couldn't read the server's id. Try again.")?)
}

/// Asks the server which id it was set up with.
async fn learn_from(upstream: &super::relay::Upstream, dir: &std::path::Path, vault_key: &[u8], entry: &str) -> Result<bool, String> {
    learn_answer(dir, vault_key, entry, &run_once(upstream, READ_ID, None).await?)
}

/// Characters that show as nothing, or move what is around them.
pub(super) fn unseen(c: char) -> bool {
    c.is_control() || (c.is_whitespace() && !matches!(c, ' ' | '\n' | '\t'))
        || matches!(c, '\u{00AD}' | '\u{034F}' | '\u{061C}' | '\u{115F}' | '\u{1160}' | '\u{17B4}' | '\u{17B5}'
            | '\u{180B}'..='\u{180F}' | '\u{200B}'..='\u{200F}' | '\u{2028}'..='\u{202E}' | '\u{2060}'..='\u{206F}'
            | '\u{2800}' | '\u{3164}' | '\u{FE00}'..='\u{FE0F}' | '\u{FEFF}' | '\u{FFA0}' | '\u{FFF0}'..='\u{FFF8}'
            | '\u{1BCA0}'..='\u{1BCA3}' | '\u{1D173}'..='\u{1D17A}' | '\u{E0000}'..='\u{E0FFF}')
}

/// The requester's own words: any language, with nothing unseen left in them.
fn visible(text: &str) -> String {
    let mut out = String::new();
    for c in text.chars() {
        if unseen(c) && c != '\n' { out.extend(c.escape_unicode()); } else { out.push(c); }
    }
    out
}

/// What runs, as a person can check it: where one argument ends is plain, and anything but plain ASCII is spelled
/// out, so one letter can't pass for another.
fn shown(argument: &str) -> String {
    let mut text = String::new();
    for c in argument.chars() {
        // The backslash too, so a typed "\n" never looks like a line break.
        if c != '\\' && (c == ' ' || c.is_ascii_graphic()) { text.push(c); } else { text.extend(c.escape_default()); }
    }
    let plain = !text.is_empty() && !text.chars().any(|c| c.is_whitespace() || matches!(c, '\'' | '"' | '\\'));
    if plain { text } else { format!("'{}'", text.replace('\'', "'\\''")) }
}

/// A script's text as it is shown: lines and tabs stand, anything else that can't be seen is spelled out.
fn listing(text: &str) -> String {
    text.chars()
        .map(|c| if !matches!(c, '\n' | '\t') && unseen(c) { format!("\u{27e8}U+{:04X}\u{27e9}", u32::from(c)) } else { c.to_string() })
        .collect()
}

/// A shell or interpreter reaches whatever its script says, which nobody has checked.
fn runs_a_script(argv: &[String]) -> bool {
    argv.iter().any(|a| {
        let name = a.rsplit('/').next().unwrap_or(a).trim_end_matches(|c: char| c.is_ascii_digit() || c == '.');
        matches!(name, "sh" | "bash" | "dash" | "zsh" | "fish" | "ksh" | "python" | "perl" | "ruby" | "node" | "nodejs" | "php" | "awk" | "gawk" | "mawk" | "nawk" | "lua" | "tclsh" | "expect")
    })
}

/// Best effort: a full disk must not decide what runs.
fn record(app: &AppHandle, entry: &str, request: &Request, decision: &str) {
    let Some((vault_key, _)) = app.state::<VaultState>().key_copy() else { return };
    let Ok(dir) = data_dir(app) else { return };
    let line = sudo_log::Record {
        at: std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs()),
        entry: entry.to_string(),
        command: request.argv.iter().map(|a| shown(a)).collect::<Vec<_>>().join(" "),
        folder: shown(&request.cwd),
        user: shown(&request.requester),
        decision: decision.to_string(),
        script: request.script.as_ref().map(|s| listing(&s.text)),
    };
    if let Err(e) = sudo_log::add(&dir, &derive(vault_key.as_ref(), b"command log"), &line) {
        eprintln!("[sudo] couldn't write the log: {e}");
    }
}

#[tauri::command(async)]
pub fn sudo_history(path: String, window: WebviewWindow, app: AppHandle, vault: State<'_, VaultState>) -> Result<Vec<sudo_log::Record>, String> {
    from_main(&window)?;
    let entry = crate::ssh_connect::entry_id(&vault, &path)?;
    let (vault_key, _) = vault.key_copy().ok_or(ERR_LOCKED)?;
    Ok(sudo_log::read(&data_dir(&app)?, &derive(vault_key.as_ref(), b"command log"), &entry, 20))
}

struct Waiting {
    entry: String,
    request: Request,
    seen: Instant,
    answers: mpsc::UnboundedSender<FromClient>,
}

/// A command the person said may run again without asking.
struct Grant {
    entry: String,
    /// The request as approved. Who asks, what, where and which files must all be the same again.
    request: Request,
    until: Instant,
    left: u32,
}

impl Grant {
    fn covers(&self, entry: &str, r: &Request) -> bool {
        let g = &self.request;
        self.entry == entry && self.left > 0 && Instant::now() < self.until
            && g.requester_uid == r.requester_uid && g.run_as == r.run_as && g.cwd == r.cwd && g.argv == r.argv
            && g.stdin_sha256 == r.stdin_sha256 && g.script == r.script
    }
}

#[derive(Default)]
struct Inner {
    /// Gone with the following: on lock, on switch off, on a lost connection.
    grants: Vec<Grant>,
    /// Answered, but the helper may still list it for a moment.
    answered: HashSet<String>,
    /// By entry and nonce, so a key never means two requests.
    waiting: BTreeMap<String, Waiting>,
    /// Entries being followed. Dropping the sender ends the following.
    watched: HashMap<String, mpsc::UnboundedSender<FromClient>>,
    /// How new each followed server's helper is.
    builds: HashMap<String, u32>,
    /// Why the following of an entry ended by itself.
    failed: HashMap<String, String>,
}

#[derive(Default)]
pub struct Hub {
    /// The server ([`server_of`]) whose helper is being installed. No entry that leads there opens anything new
    /// while the password is in use.
    installing: std::sync::Mutex<Option<String>>,
    inner: Mutex<Inner>,
}

impl Hub {
    fn inner(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn watching(&self, entry: &str) -> bool {
        self.inner().watched.contains_key(entry)
    }

    pub fn installing(&self, server: &str) -> bool {
        self.installing.lock().unwrap_or_else(|e| e.into_inner()).as_deref() == Some(server)
    }

    /// Locked or turned off: nothing is followed, nothing can be approved.
    pub fn stop_all(&self) {
        *self.inner() = Inner::default();
    }

    fn stop(&self, entry: &str) {
        let mut inner = self.inner();
        inner.watched.remove(entry);
        inner.failed.remove(entry);
        inner.builds.remove(entry);
        inner.waiting.retain(|_, w| w.entry != entry);
        inner.grants.retain(|g| g.entry != entry);
    }

    fn grant(&self, entry: &str, request: Request) {
        let mut inner = self.inner();
        if inner.watched.contains_key(entry) && !touches_approvers(&request) && request.script.is_none() && !runs_a_script(&request.argv) {
            // Also drops the ones used up or out of time.
            inner.grants.retain(|g| g.left > 0 && Instant::now() < g.until && !g.covers(entry, &request));
            inner.grants.push(Grant { entry: entry.to_string(), request, until: Instant::now() + GRANT_FOR, left: GRANT_RUNS });
        }
    }

    /// Takes what the helper says is waiting. Returns whether there is something new to ask about, and the requests a
    /// grant already covers, each of them once.
    fn set(&self, entry: &str, server: &str, requests: Vec<Request>, answers: &mpsc::UnboundedSender<FromClient>) -> (bool, Vec<Request>) {
        let mut inner = self.inner();
        // Stopped while this was on its way.
        if !inner.watched.get(entry).is_some_and(|w| w.same_channel(answers)) {
            return (false, Vec::new());
        }
        let mut new = false;
        let mut covered = Vec::new();
        let mut keep = Vec::new();
        for request in requests {
            // Another server's request, relayed here, is not for this entry.
            if request.server_id != server || request.check().is_err() {
                continue;
            }
            let key = key_of(entry, &request);
            keep.push(key.clone());
            if inner.answered.contains(&key) || inner.waiting.contains_key(&key) {
                continue;
            }
            if let Some(grant) = inner.grants.iter_mut().find(|g| g.covers(entry, &request)) {
                grant.left -= 1;
                inner.answered.insert(key);
                covered.push(request);
                continue;
            }
            new = true;
            inner.waiting.insert(key, Waiting { entry: entry.to_string(), request, seen: Instant::now(), answers: answers.clone() });
        }
        inner.waiting.retain(|key, w| w.entry != entry || keep.contains(key));
        let prefix = format!("{entry}:");
        inner.answered.retain(|key| !key.starts_with(&prefix) || keep.contains(key));
        (new, covered)
    }

    /// Takes one request out to answer it.
    fn take(&self, key: &str) -> Option<(String, Request, mpsc::UnboundedSender<FromClient>)> {
        let mut inner = self.inner();
        let w = inner.waiting.remove(key)?;
        inner.answered.insert(key.to_string());
        Some((w.entry, w.request, w.answers))
    }
}

/// Names a request by everything that gets signed. Whoever relays requests can send another under the same nonce:
/// it must be a new question, never take the place of the one being answered.
fn key_of(entry: &str, request: &Request) -> String {
    format!("{entry}:{}", hex(&Sha256::digest(request.signed_bytes())))
}

/// Reads what the helper says and writes the answers, until either side ends.
async fn follow<S: AsyncRead + AsyncWrite + Unpin>(
    stream: S,
    hub: &Hub,
    entry: &str,
    server: &str,
    answers: mpsc::WeakUnboundedSender<FromClient>,
    mut to_send: mpsc::UnboundedReceiver<FromClient>,
    approve: impl Fn(&Request) -> Option<FromClient>,
    changed: impl Fn(bool),
) -> Result<(), String> {
    let (read, mut write) = tokio::io::split(stream);
    // The limit is for a whole line, also one that arrives in pieces.
    let mut lines = BufReader::new(read).take(MAX_LINE);
    let mut line = Vec::new();
    loop {
        tokio::select! {
            // None: stopped, the hub dropped its sender.
            answer = to_send.recv() => {
                let Some(answer) = answer else { return Ok(()) };
                let mut bytes = serde_json::to_vec(&answer).map_err(|e| e.to_string())?;
                bytes.push(b'\n');
                write.write_all(&bytes).await.map_err(|e| e.to_string())?;
                write.flush().await.map_err(|e| e.to_string())?;
            }
            read = lines.read_until(b'\n', &mut line) => {
                read.map_err(|e| e.to_string())?;
                // Cancelled reads keep what they had; a whole line or nothing is looked at.
                if line.last() != Some(&b'\n') {
                    return Err("The helper on the server closed the connection. Is it installed?".into());
                }
                match serde_json::from_slice(&line) {
                    Ok(ToClient::Version { build }) => {
                        hub.inner().builds.insert(entry.to_string(), build);
                    }
                    Ok(ToClient::Waiting { requests }) => {
                        // It says its version first; one that says none is older than that.
                        hub.inner().builds.entry(entry.to_string()).or_insert(0);
                        let Some(answers) = answers.upgrade() else { return Ok(()) };
                        let (new, covered) = hub.set(entry, server, requests, &answers);
                        for message in covered.iter().filter_map(&approve) {
                            let _ = answers.send(message);
                        }
                        changed(new);
                    }
                    Ok(ToClient::Answered { refused: Some(why), .. }) => {
                        return Err(format!("The server refused the approval: {why}"));
                    }
                    Ok(ToClient::Refused { why }) => return Err(why),
                    Ok(_) => {}
                    Err(_) => return Err("The helper on the server is a different version from this Notiq. Copy the new one there and run install.sh again.".into()),
                }
                line.clear();
                lines.set_limit(MAX_LINE);
            }
        }
    }
}

fn changed(app: &AppHandle) {
    let _ = app.emit_to("main", CHANGED, ());
    let _ = app.emit_to(sudo_window::LABEL, CHANGED, ());
}

fn hub(app: &AppHandle) -> State<'_, SshTerminalState> {
    app.state::<SshTerminalState>()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Setup {
    /// What tells this computer's key apart on another screen.
    code: String,
    /// What the server's /etc/notiq files hold.
    server_id: String,
    approver: String,
    watching: bool,
    installed: bool,
    /// The server's helper is older than the one this Notiq was built with.
    outdated: bool,
    problem: Option<String>,
    /// The line that sets the server up, when the entry's user name can go on a command line as it is.
    install: Option<String>,
    /// The same with the download and its check in front, in a release build.
    download: Option<String>,
    /// The line that takes the helper off again, for a root shell; only where `download` is there.
    removal: Option<String>,
    /// The entry's user, and whether a password is saved with it (never the password).
    login: String,
    password_saved: bool,
    /// What may run again without asking.
    auto: Vec<Allowed>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Allowed {
    command: String,
    runs_left: u32,
    seconds_left: u64,
}

const RELEASES: &str = "https://github.com/trexolab-solution/notiq/releases/download";
/// Set by the release build; a build without them has no helper to point at.
const HELPER_SUMS: (Option<&str>, Option<&str>) = (option_env!("NOTIQ_HELPER_SHA256_X86_64"), option_env!("NOTIQ_HELPER_SHA256_AARCH64"));

const REMOVE: &str = "sudo sh install.sh --remove";

/// One line for a root shell: fetches this version's helper into a new folder only root can touch, runs it only if
/// it is the very file this Notiq was built with, and installs it. `install` is [`install_line`]'s result.
fn download_line(install: &str, version: &str, sums: (Option<&str>, Option<&str>)) -> Option<String> {
    let (x86, arm) = (sums.0?, sums.1?);
    let hex = |s: &str| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit());
    let install = install.strip_prefix("sudo ")?;
    (hex(x86) && hex(arm)).then(|| format!(
        "umask 022 && cd \"$(mktemp -d /root/notiq-helper.XXXXXX)\" && a=$(uname -m) && \
         case $a in x86_64) s={x86};; aarch64) s={arm};; *) echo \"no helper for $a\"; false;; esac && \
         curl -fsSL -o h.tar.gz {RELEASES}/v{version}/notiq-helper-$a.tar.gz && \
         echo \"$s  h.tar.gz\" | sha256sum -c - && \
         tar -xzf h.tar.gz --no-same-owner --no-same-permissions && {install}"
    ))
}

/// Run on the server from the folder that holds install.sh and the two programs.
fn install_line(server_id: &str, approver: &str, user: &str) -> Option<String> {
    let plain = user.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '_' | '-'));
    (plain && !user.is_empty() && !user.starts_with('-'))
        .then(|| format!("sudo sh install.sh --server-id {server_id} --approver {approver} --allow {user}"))
}

fn setup_of(app: &AppHandle, vault: &VaultState, entry: &str) -> Result<Setup, String> {
    let (key, _) = vault.key_copy().ok_or(ERR_LOCKED)?;
    let session = crate::ssh_connect::load_session_by_id(vault, entry).ok();
    let connect = session.and_then(|s| Connect::from_session(s).ok());
    let password_saved = crate::ssh_connect::saved_password(vault, entry).is_some();
    let user = connect.map(|c| c.user);
    let login = user.clone().unwrap_or_default();
    let (id, device) = identity(&data_dir(app)?, key.as_ref(), entry, &leads_to(vault, entry))?;
    let approver = public_hex(&device);
    let install = user.and_then(|u| install_line(&id, &approver, &u));
    let state = hub(app);
    let inner = state.sudo.inner();
    let dir = data_dir(app)?;
    if inner.builds.contains_key(entry) {
        note_installed(&dir, entry, true);
    }
    Ok(Setup {
        installed: installed_entries(&dir).contains(entry),
        removal: download_line(REMOVE, env!("CARGO_PKG_VERSION"), HELPER_SUMS),
        download: install.as_deref().and_then(|line| download_line(line, env!("CARGO_PKG_VERSION"), HELPER_SUMS)),
        install,
        login,
        password_saved,
        code: device_code(&approver),
        server_id: id,
        approver,
        watching: inner.watched.contains_key(entry),
        outdated: inner.builds.get(entry).is_some_and(|b| *b < notiq_sudo::BUILD),
        problem: inner.failed.get(entry).cloned(),
        auto: inner.grants.iter().filter(|g| g.entry == entry && g.left > 0).filter_map(|g| {
            Some(Allowed {
                command: format!("{} (in {})", g.request.argv.iter().map(|a| shown(a)).collect::<Vec<_>>().join(" "), shown(&g.request.cwd)),
                runs_left: g.left,
                seconds_left: g.until.checked_duration_since(Instant::now())?.as_secs(),
            })
        }).collect(),
    })
}

#[tauri::command(async)]
pub fn sudo_setup(path: String, window: WebviewWindow, app: AppHandle, vault: State<'_, VaultState>) -> Result<Setup, String> {
    from_main(&window)?;
    let entry = crate::ssh_connect::entry_id(&vault, &path)?;
    setup_of(&app, &vault, &entry)
}

/// Longest the download and install may take.
const INSTALL_FOR: Duration = Duration::from_secs(180);
const INSTALL_OUTPUT: usize = 16 * 1024;

/// What is run over SSH to install as root. `line` is [`download_line`]'s result.
fn as_root(login: &str, line: &str) -> Option<String> {
    // The script gets no input: where sudo asked for no password, the one written is still waiting there.
    (!line.contains('\'')).then(|| if login == "root" {
        format!("/bin/sh -c 'exec </dev/null; {line}'")
    } else {
        // -k: nothing remembered from before stands in for the password.
        format!("/usr/bin/sudo -k -S -p '' -- /bin/sh -c 'exec </dev/null; {line}'")
    })
}

/// Where an entry leads, to tell two entries for one server apart from two servers. A server written two ways (name
/// and address) is not seen through.
pub fn server_of(c: &Connect) -> String {
    format!("{}:{}", c.host.trim_end_matches('.').to_ascii_lowercase(), c.port)
}

/// What the login runs to have the helper replace itself, through the same approval as any root command: no password
/// travels, and the person sees the line. `line` is [`download_line`]'s result.
fn update_line(line: &str) -> String {
    line.replace("&& sh install.sh ", "&& NOTIQ_UPDATING=1 sh install.sh ")
}

/// Whether a request is the update Notiq itself asks for (all of it, to the letter), one that only looks to be, or
/// something else (None). Anyone who can ask can word a request like it.
fn update_kind(request: &Request, download: Option<&str>) -> Option<bool> {
    let ours = download.is_some_and(|d| request.cwd == "/" && request.argv == ["/bin/sh".to_string(), "-c".to_string(), update_line(d)]);
    if ours {
        return Some(true);
    }
    request.argv.iter().any(|a| a.contains("notiq-helper")).then_some(false)
}

fn as_update(line: &str) -> Option<String> {
    let line = update_line(line);
    (!line.contains('\'')).then(|| format!("cd / && notiq-run --reason 'Update the Notiq helper' -- /bin/sh -c '{line}'"))
}

/// One command over a signed-in connection, with `input` as all it gets: what it printed, as it can be shown.
async fn run_once(upstream: &super::relay::Upstream, command: &str, input: Option<&[u8]>) -> Result<String, String> {
    let ran = async {
        let mut channel = upstream.conn.channel_open_session().await.map_err(|e| format!("Couldn't open a session: {e}"))?;
        channel.exec(true, command).await.map_err(|e| format!("Couldn't start it: {e}"))?;
        if let Some(input) = input {
            channel.data(input).await.map_err(|e| e.to_string())?;
        }
        let _ = channel.eof().await;
        let (mut output, mut code) = (Vec::new(), None);
        while let Some(msg) = channel.wait().await {
            match msg {
                ChannelMsg::Data { data } | ChannelMsg::ExtendedData { data, .. } => {
                    output.extend_from_slice(&data);
                    // The end says what happened.
                    let over = output.len().saturating_sub(INSTALL_OUTPUT);
                    output.drain(..over);
                }
                ChannelMsg::ExitStatus { exit_status } => code = Some(exit_status),
                ChannelMsg::Failure => return Err("The server refused to run it.".to_string()),
                _ => {}
            }
        }
        let text = visible(&String::from_utf8_lossy(&output));
        if code == Some(0) { Ok(text) } else { Err(format!("The server answered with an error.\n{text}")) }
    };
    tokio::time::timeout(INSTALL_FOR, ran).await.map_err(|_| "The server took too long. Check it before trying again.".to_string())?
}

/// Cleared however the install ends.
struct Installing<'a>(&'a Hub);

impl Drop for Installing<'_> {
    fn drop(&mut self) {
        *self.0.installing.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
}

/// The person, not merely something that can click in this window: the master password or Windows Hello.
async fn prove(app: &AppHandle, vault: &State<'_, VaultState>, master: Option<String>, hello: Option<bool>) -> Result<(), String> {
    let open = vault.key_copy().ok_or(ERR_LOCKED)?.0;
    if hello == Some(true) {
        return crate::hello::verify_open(app, &open).await;
    }
    let master = master.ok_or("Enter your master password")?;
    crate::vault_backup::verify_open_password(app, vault, master, open).await
}

/// Installs the helper over SSH with the entry's login, which is also who may ask. The password is the one typed here,
/// or else the one saved with the entry; it goes to sudo on the server and is not kept here.
#[tauri::command]
pub async fn sudo_install(path: String, password: Option<String>, master: Option<String>, hello: Option<bool>, tell: Option<bool>,
                          window: WebviewWindow, app: AppHandle) -> Result<String, String> {
    from_main(&window)?;
    install_or_remove(app, path, false, tell == Some(true), false, password, master, hello).await
}

/// Takes the helper off the server, the same way it was put on.
#[tauri::command]
pub async fn sudo_remove(path: String, password: Option<String>, master: Option<String>, hello: Option<bool>, forget: Option<bool>,
                         window: WebviewWindow, app: AppHandle) -> Result<String, String> {
    from_main(&window)?;
    install_or_remove(app, path, true, false, forget == Some(true), password, master, hello).await
}

async fn install_or_remove(app: AppHandle, path: String, remove: bool, tell: bool, forget: bool, password: Option<String>, master: Option<String>,
                           hello: Option<bool>) -> Result<String, String> {
    let password = password.map(Zeroizing::new);
    let vault = app.state::<VaultState>();
    let entry = crate::ssh_connect::entry_id(&vault, &path)?;
    let load = || Connect::from_session(crate::ssh_connect::load_session_by_id(&vault, &entry)?);
    let connect = load()?;
    let (key, _) = vault.key_copy().ok_or(ERR_LOCKED)?;
    if HELPER_SUMS.0.is_none() || HELPER_SUMS.1.is_none() {
        return Err("This build of Notiq has no helper to install. Use a release.".into());
    }
    let secret = if connect.user == "root" {
        None
    } else {
        let saved = crate::ssh_connect::saved_password(&vault, &entry);
        let typed = password.as_deref().filter(|p| !p.is_empty()).or(saved.as_deref()).map(String::as_str);
        Some(Zeroizing::new(format!("{}\n", typed.ok_or("Enter the sudo password")?)))
    };

    prove(&app, &vault, master, hello).await?;
    let state = hub(&app);
    {
        let mut installing = state.sudo.installing.lock().unwrap_or_else(|e| e.into_inner());
        if installing.is_some() {
            return Err("Another install is still running.".into());
        }
        *installing = Some(server_of(&connect));
    }
    let _installing = Installing(&state.sudo);
    // A session an agent already has could watch what happens to the account.
    if state.connections.load(std::sync::atomic::Ordering::SeqCst) > 0 {
        return Err("Close the terminal and AI connections Notiq has open, then install.".into());
    }
    state.sudo.stop(&entry);

    let known = KnownHosts::new(data_dir(&app)?.join("ssh_known_hosts.json"));
    let upstream = sign_in(load, &known, |_| async { Err("Connect to this server once in the terminal first, to trust its key.".to_string()) }).await?;
    let dir = data_dir(&app)?;
    let line = async {
        let install = if remove {
            REMOVE.to_string()
        } else {
            // A helper set up elsewhere keeps its id, and this computer joins the ones that approve.
            learn_from(&upstream, &dir, key.as_ref(), &entry).await?;
            let (id, device) = identity(&dir, key.as_ref(), &entry, &server_of(&connect))?;
            let user = &connect.user;
            let line = install_line(&id, &public_hex(&device), user).ok_or_else(|| format!("\"{user}\" isn't a user name that can be used here."))?;
            format!("{line} --watch {user}{}", if tell { " --tell-agents" } else { "" })
        };
        let line = download_line(&install, env!("CARGO_PKG_VERSION"), HELPER_SUMS).ok_or("This build of Notiq has no helper to install. Use a release.")?;
        as_root(&connect.user, &line).ok_or_else(|| "The command can't be quoted.".to_string())
    };
    let done = match line.await {
        Ok(command) => run_once(&upstream, &command, secret.as_ref().map(|s| s.as_bytes())).await,
        Err(why) => Err(why),
    };
    super::relay::disconnect(&upstream).await;
    if done.is_ok() {
        note_installed(&dir, &entry, !remove);
        if remove {
            learn(&dir, key.as_ref(), &entry, "")?;
        }
        // Only on request: "removed" is what the server said, which the account there could make up.
        if remove && forget {
            sudo_log::forget(&dir, &derive(key.as_ref(), b"command log"), &entry)?;
        }
    }
    changed(&app);
    done
}

/// Asks the followed server's helper to install this Notiq's helper over itself. The question comes up like any other.
#[tauri::command]
pub async fn sudo_update(path: String, window: WebviewWindow, app: AppHandle) -> Result<String, String> {
    from_main(&window)?;
    let vault = app.state::<VaultState>();
    let entry = crate::ssh_connect::entry_id(&vault, &path)?;
    if !hub(&app).sudo.inner().watched.contains_key(&entry) {
        return Err("Turn watching on first: the update is approved here.".into());
    }
    let setup = setup_of(&app, &vault, &entry)?;
    let command = setup.download.as_deref().and_then(as_update).ok_or("This build of Notiq has no helper to install. Use a release.")?;
    let known = KnownHosts::new(data_dir(&app)?.join("ssh_known_hosts.json"));
    let load = || Connect::from_session(crate::ssh_connect::load_session_by_id(&vault, &entry)?);
    let upstream = sign_in(load, &known, |_| async { Err("Connect to this server once in the terminal first, to trust its key.".to_string()) }).await?;
    let done = run_once(&upstream, &command, None).await;
    super::relay::disconnect(&upstream).await;
    done
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    key: String,
    name: String,
    code: String,
    this: bool,
}

/// The lines of /etc/notiq/approvers; what isn't a key and a plain name is left out.
fn devices(file: &str, own: &str) -> Vec<Device> {
    file.lines()
        .filter_map(|line| {
            let mut words = line.split_whitespace();
            let key = words.next().filter(|k| k.len() == 64 && k.bytes().all(|b| b.is_ascii_hexdigit()))?;
            let name = words.next().map(visible).unwrap_or_default();
            Some(Device { key: key.to_string(), name, code: device_code(key), this: key == own })
        })
        .collect()
}

/// Signs in with the entry and runs one command, to a server already trusted.
async fn run_on(app: &AppHandle, vault: &State<'_, VaultState>, entry: &str, command: &str) -> Result<String, String> {
    let known = KnownHosts::new(data_dir(app)?.join("ssh_known_hosts.json"));
    let load = || Connect::from_session(crate::ssh_connect::load_session_by_id(vault, entry)?);
    let upstream = sign_in(load, &known, |_| async { Err("Connect to this server once in the terminal first, to trust its key.".to_string()) }).await?;
    let done = run_once(&upstream, command, None).await;
    super::relay::disconnect(&upstream).await;
    done
}

/// Which computers this server takes approvals from.
#[tauri::command]
pub async fn sudo_devices(path: String, window: WebviewWindow, app: AppHandle) -> Result<Vec<Device>, String> {
    from_main(&window)?;
    let vault = app.state::<VaultState>();
    let entry = crate::ssh_connect::entry_id(&vault, &path)?;
    let (key, _) = vault.key_copy().ok_or(ERR_LOCKED)?;
    let own = public_hex(&identity(&data_dir(&app)?, key.as_ref(), &entry, &leads_to(&vault, &entry))?.1);
    let file = run_on(&app, &vault, &entry, "cat /etc/notiq/approvers").await.map_err(|e| {
        if e.contains("No such file") { "The Notiq helper isn't installed on this server yet.".to_string() } else { e }
    })?;
    Ok(devices(&file, &own))
}

/// Asks the server to add this computer (`remove` empty) or to take one off. Either is a root command like any other:
/// a computer that already approves has to say yes, and for adding that can't be this one.
#[tauri::command]
pub async fn sudo_device_change(path: String, remove: Option<String>, window: WebviewWindow, app: AppHandle) -> Result<String, String> {
    from_main(&window)?;
    let vault = app.state::<VaultState>();
    let entry = crate::ssh_connect::entry_id(&vault, &path)?;
    let (key, _) = vault.key_copy().ok_or(ERR_LOCKED)?;
    let command = match remove {
        None => {
            let dir = data_dir(&app)?;
            // A watch already running follows the old id.
            if learn_answer(&dir, key.as_ref(), &entry, &run_on(&app, &vault, &entry, READ_ID).await?)? {
                hub(&app).sudo.stop(&entry);
                changed(&app);
            }
            let own = public_hex(&identity(&dir, key.as_ref(), &entry, &leads_to(&vault, &entry))?.1);
            format!("cd / && notiq-run --reason 'Add a computer that approves' -- {HELPER} approvers add {own} {}", device_name())
        }
        Some(other) if other.len() == 64 && other.bytes().all(|b| b.is_ascii_hexdigit()) => {
            format!("cd / && notiq-run --reason 'Remove a computer that approves' -- {HELPER} approvers remove {other}")
        }
        Some(_) => return Err("Not a key.".into()),
    };
    run_on(&app, &vault, &entry, &command).await
}

/// The person's own switch for one entry. It signs in with the entry, to a server already trusted.
#[tauri::command]
pub async fn sudo_watch(path: String, on: bool, window: WebviewWindow, app: AppHandle) -> Result<Setup, String> {
    from_main(&window)?;
    let vault = app.state::<VaultState>();
    let entry = crate::ssh_connect::entry_id(&vault, &path)?;
    hub(&app).sudo.stop(&entry);
    if on {
        let known = KnownHosts::new(data_dir(&app)?.join("ssh_known_hosts.json"));
        let upstream = sign_in(
            || Connect::from_session(crate::ssh_connect::load_session_by_id(&vault, &entry)?),
            &known,
            |_| async { Err("Connect to this server once in the terminal first, to trust its key.".to_string()) },
        ).await?;
        let server = {
            let key = vault.key_copy().ok_or(ERR_LOCKED)?.0;
            let dir = data_dir(&app)?;
            learn_from(&upstream, &dir, key.as_ref(), &entry).await?;
            identity(&dir, key.as_ref(), &entry, &leads_to(&vault, &entry))?.0
        };
        let channel = upstream.conn.channel_open_session().await.map_err(|e| format!("Couldn't open a session: {e}"))?;
        channel.exec(true, BRIDGE).await.map_err(|e| format!("Couldn't start the helper's bridge: {e}"))?;

        let (answers, to_send) = mpsc::unbounded_channel();
        let weak = answers.downgrade();
        hub(&app).sudo.inner().watched.insert(entry.clone(), answers);
        let (app2, entry2) = (app.clone(), entry.clone());
        tauri::async_runtime::spawn(async move {
            let state = app2.state::<SshTerminalState>();
            let approve = |request: &Request| {
                let (key, _) = app2.state::<VaultState>().key_copy()?;
                let vault = app2.state::<VaultState>();
                let device = signer(&data_dir(&app2).ok()?, key.as_ref(), &entry2, &leads_to(&vault, &entry2), request).ok()?;
                record(&app2, &entry2, request, "automatic");
                Some(FromClient::Approve { id: request.request_id, signature: sign(request, &device).to_vec() })
            };
            let done = follow(channel.into_stream(), &state.sudo, &entry2, &server, weak.clone(), to_send, approve, |new| {
                if new {
                    // Asked in its own small window; the main one only when that can't be made.
                    sudo_window::open(&app2, |app| {
                        super::bring_forward(app);
                        changed(app);
                    });
                }
                changed(&app2);
            }).await;
            super::relay::disconnect(&upstream).await;
            if let Err(why) = done {
                // Only if this following is still the current one.
                let current = weak.upgrade().is_some_and(|a| state.sudo.inner().watched.get(&entry2).is_some_and(|w| w.same_channel(&a)));
                if current {
                    state.sudo.stop(&entry2);
                    state.sudo.inner().failed.insert(entry2.clone(), why);
                }
            }
            changed(&app2);
        });
    }
    changed(&app);
    setup_of(&app, &vault, &entry)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Ask {
    key: String,
    title: String,
    target: String,
    command: String,
    folder: String,
    run_as: String,
    uid: u32,
    user: String,
    reason: String,
    /// When the helper got it, by the server's clock, in seconds since 1970 UTC.
    asked_at: u64,
    seconds_left: u64,
    script: bool,
    /// The script the helper read and will run, when it is one its owner could still change.
    content: Option<String>,
    /// [`update_kind`].
    update: Option<bool>,
    approver: Option<ApproverChange>,
    /// It may change who approves, in words [`approver_change`] doesn't know.
    touches: bool,
}

/// Where a request may be read and answered.
fn asking(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == sudo_window::LABEL { Ok(()) } else { from_main(window) }
}

#[tauri::command]
pub fn sudo_pending(window: WebviewWindow, app: AppHandle, vault: State<'_, VaultState>) -> Result<Vec<Ask>, String> {
    asking(&window)?;
    // The small window asks while there is one.
    if window.label() == "main" && sudo_window::asks() {
        return Ok(Vec::new());
    }
    let waiting: Vec<(String, String, Request, Instant)> = hub(&app).sudo.inner().waiting.iter()
        .map(|(key, w)| (key.clone(), w.entry.clone(), w.request.clone(), w.seen))
        .collect();
    let mut waiting = waiting;
    // Oldest first: a new one never takes the place of the one being read.
    waiting.sort_by_key(|(_, _, request, seen)| (*seen, request.request_id));
    // This computer's own request to be added is for another one to answer: its signature would not count.
    let dir = data_dir(&app)?;
    let vault_key = vault.key_copy().map(|(key, _)| key);
    let own = |entry: &str| vault_key.as_ref().and_then(|key| identity(&dir, key.as_ref(), entry, &leads_to(&vault, entry)).ok()).map(|(_, device)| public_hex(&device));
    let is_own = |entry: &str, request: &Request| own(entry).is_some_and(|own| request.argv.get(3) == Some(&own));
    waiting.retain(|(_, entry, request, _)| !(approver_change(request).is_some_and(|c| c.add) && is_own(entry, request)));
    Ok(waiting.into_iter().filter_map(|(key, entry, request, seen)| {
        let left = Duration::from_secs(request.ttl).checked_sub(seen.elapsed())?;
        let session = crate::ssh_connect::load_session_by_id(&vault, &entry).ok()?;
        let title = session.title.clone();
        let target = super::target_text(&Connect::from_session(session).ok()?);
        let download = setup_of(&app, &vault, &entry).ok().and_then(|s| s.download);
        Some(Ask {
            update: update_kind(&request, download.as_deref()),
            approver: approver_change(&request).map(|c| ApproverChange { this: is_own(&entry, &request), ..c }),
            touches: approver_change(&request).is_none() && update_kind(&request, download.as_deref()) != Some(true) && touches_approvers(&request),
            key,
            title,
            target,
            command: request.argv.iter().map(|a| shown(a)).collect::<Vec<_>>().join(" "),
            folder: shown(&request.cwd),
            run_as: shown(&request.run_as),
            uid: request.requester_uid,
            user: shown(&request.requester).trim_matches('\'').to_string(),
            reason: visible(&request.reason),
            asked_at: request.created_at,
            script: request.script.is_some() || runs_a_script(&request.argv),
            content: request.script.as_ref().map(|s| listing(&s.text)),
            seconds_left: left.as_secs(),
        })
    }).collect())
}

#[tauri::command(async)]
pub fn sudo_stop_auto(path: String, window: WebviewWindow, app: AppHandle, vault: State<'_, VaultState>) -> Result<Setup, String> {
    from_main(&window)?;
    let entry = crate::ssh_connect::entry_id(&vault, &path)?;
    hub(&app).sudo.inner().grants.retain(|g| g.entry != entry);
    setup_of(&app, &vault, &entry)
}

/// Approving takes the master password or Windows Hello: a program that can click in this window still can't approve.
#[tauri::command]
pub async fn sudo_answer(key: String, allow: bool, password: Option<String>, hello: Option<bool>, remember: Option<bool>, window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    asking(&window)?;
    let vault = app.state::<VaultState>();
    if allow {
        prove(&app, &vault, password, hello).await?;
    }
    let Some((entry, request, answers)) = hub(&app).sudo.take(&key) else {
        changed(&app);
        return Err("That request is no longer waiting.".into());
    };
    let answer = if allow {
        let (vault_key, _) = vault.key_copy().ok_or(ERR_LOCKED)?;
        FromClient::Approve { id: request.request_id, signature: sign(&request, &signer(&data_dir(&app)?, vault_key.as_ref(), &entry, &leads_to(&vault, &entry), &request)?).to_vec() }
    } else {
        FromClient::Deny { id: request.request_id }
    };
    let sent = answers.send(answer).map_err(|_| "The connection to the server is gone.".to_string());
    if sent.is_ok() {
        record(&app, &entry, &request, if allow { "approved" } else { "denied" });
    }
    if allow && remember == Some(true) && sent.is_ok() {
        hub(&app).sudo.grant(&entry, request);
    }
    changed(&app);
    sent
}

#[cfg(test)]
mod tests {
    use super::*;
    use notiq_sudo::daemon::{Daemon, System};
    use std::sync::{Arc, Mutex};

    #[derive(Default, Clone)]
    struct Fake {
        ran: Arc<Mutex<Vec<Vec<String>>>>,
    }

    impl System for Fake {
        fn now(&self) -> u64 { 1000 }
        fn nonce(&self) -> Result<[u8; 32], String> { Ok([3; 32]) }
        fn may_watch(&self, _uid: u32) -> bool { true }
        fn prepare(&self, _uid: u32, _cwd: &str, argv: Vec<String>) -> Result<(Vec<String>, Option<notiq_sudo::request::Script>), String> { Ok((argv, None)) }
        fn run(&self, request: &Request, _output: &mut dyn FnMut(ToClient) -> bool) -> Result<i32, String> {
            self.ran.lock().unwrap().push(request.argv.clone());
            Ok(0)
        }
        fn log(&self, _line: &str) {}
    }

    #[test]
    fn a_command_is_shown_with_nothing_hidden_and_its_arguments_apart() {
        assert_eq!(["/bin/rm", "-rf", "a b", ""].map(shown).join(" "), "/bin/rm -rf 'a b' ''");
        assert_eq!(shown("a\u{202E}b"), "'a\\u{202e}b'");
        assert_eq!(shown("it's"), "'it'\\''s'");
        assert_eq!(shown("a\nb"), "'a\\nb'");
        assert_ne!(shown("a\\nb"), shown("a\nb"));
        assert_ne!(shown("\\u{430}"), shown("\u{430}"));
        assert!(runs_a_script(&["/usr/bin/env".into(), "bash".into()]));
        assert!(!runs_a_script(&["/usr/bin/apt-get".into(), "update".into()]));
        // A Cyrillic letter that looks like a Latin one, and ones that show as nothing.
        assert_eq!(shown("p\u{0430}ss"), "'p\\u{430}ss'");
        assert!(['\u{61C}', '\u{AD}', '\u{3164}', '\u{180E}', '\u{FE0F}', '\u{E0041}'].iter().all(|c| unseen(*c)));
        assert!(!"नमस्ते dobara".chars().any(unseen));
    }

    #[test]
    fn the_install_line_is_only_made_for_a_plain_user_name() {
        assert_eq!(install_line("i", "k", "web_1").unwrap(), "sudo sh install.sh --server-id i --approver k --allow web_1");
        for bad in ["", "-x", "a b", "a;id", "A"] {
            assert_eq!(install_line("i", "k", bad), None, "{bad:?}");
        }
    }

    #[test]
    fn the_download_line_checks_the_file_before_running_anything_from_it() {
        let (a, b) = ("a".repeat(64), "b".repeat(64));
        let install = install_line("i", "k", "web").unwrap();
        let line = download_line(&install, "1.2.3", (Some(&a), Some(&b))).unwrap();
        assert!(line.contains("/releases/download/v1.2.3/notiq-helper-$a.tar.gz"));
        assert!(line.find("sha256sum -c").unwrap() < line.find("tar -xzf").unwrap());
        assert!(line.ends_with("&& sh install.sh --server-id i --approver k --allow web"));
        assert!(!line.contains('\n') && !line.contains("  s="));
        assert_eq!(download_line(&install, "1.2.3", (None, Some(&b))), None);
        assert_eq!(download_line(&install, "1.2.3", (Some("x; rm"), Some(&b))), None);
    }

    #[test]
    fn only_root_s_own_login_installs_without_sudo() {
        assert_eq!(as_root("root", "true").unwrap(), "/bin/sh -c 'exec </dev/null; true'");
        assert!(as_root("web", "true").unwrap().starts_with("/usr/bin/sudo -k -S"));
        assert_eq!(as_root("web", "echo 'x'"), None);
    }

    #[test]
    fn an_update_goes_through_the_helper_s_own_approval() {
        let command = as_update("cd /root && sh install.sh --allow web").unwrap();
        assert!(command.starts_with("cd / && notiq-run --reason "));
        assert!(command.ends_with("-c 'cd /root && NOTIQ_UPDATING=1 sh install.sh --allow web'"));
        assert_eq!(as_update("echo 'x'"), None);

        let line = "cd /root && sh install.sh --allow web";
        let mut request = Request {
            version: notiq_sudo::request::VERSION, server_id: "s".into(), request_id: 1, nonce: [1; 32], requester_uid: 1,
            requester: "a".into(), reason: "Update the Notiq helper".into(), run_as: "root".into(), cwd: "/".into(),
            argv: vec!["/bin/sh".into(), "-c".into(), update_line(line)], stdin_sha256: [0; 32], script: None, created_at: 0, ttl: 60,
        };
        assert_eq!(update_kind(&request, Some(line)), Some(true));
        request.argv[2].push_str(" && true notiq-helper");
        assert_eq!(update_kind(&request, Some(line)), Some(false));
        request.argv = vec!["/usr/bin/id".into()];
        assert_eq!(update_kind(&request, Some(line)), None);
    }

    #[test]
    fn each_computer_has_its_own_key_and_a_change_of_computers_is_named() {
        let dir = |name: &str| {
            let dir = std::env::temp_dir().join(format!("notiq-sudo-device-{name}-{}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            let _ = std::fs::remove_file(dir.join(DEVICE_FILE));
            dir
        };
        let (a, b) = (dir("a"), dir("b"));
        let first = public_hex(&device_key(&a, &[1; 32]).unwrap());
        assert_eq!(public_hex(&device_key(&a, &[1; 32]).unwrap()), first);
        assert_ne!(public_hex(&device_key(&b, &[1; 32]).unwrap()), first);
        assert_ne!(public_hex(&device_key(&a, &[2; 32]).unwrap()), first);
        for dir in [a, b] {
            std::fs::remove_dir_all(dir).unwrap();
        }

        let mut request = Request {
            version: notiq_sudo::request::VERSION, server_id: "s".into(), request_id: 1, nonce: [1; 32], requester_uid: 1,
            requester: "a".into(), reason: "why".into(), run_as: "root".into(), cwd: "/".into(),
            argv: vec![HELPER.into(), "approvers".into(), "add".into(), "ab".repeat(32), "laptop".into()],
            stdin_sha256: [0; 32], script: None, created_at: 0, ttl: 60,
        };
        let change = approver_change(&request).unwrap();
        assert!(change.add && change.name == "laptop" && change.code == "abab abab abab abab");
        request.argv.push("extra".into());
        assert!(approver_change(&request).is_none() && touches_approvers(&request));
        request.argv = vec!["/usr/bin/env".into(), HELPER.into(), "approvers".into(), "add".into()];
        assert!(approver_change(&request).is_none() && touches_approvers(&request));
        request.argv = vec!["/bin/sh".into(), "-c".into(), "echo k >>/etc/notiq/approvers".into()];
        assert!(touches_approvers(&request));
        request.argv = vec!["/usr/bin/id".into()];
        assert!(!touches_approvers(&request));
        assert_eq!(devices(&format!("{} laptop\n# x\nnot-a-key\n", "ab".repeat(32)), &"ab".repeat(32)).len(), 1);
    }

    fn approval_key(seed: &[u8]) -> SigningKey {
        SigningKey::from_bytes(&derive(seed, b"a test's key"))
    }

    #[test]
    fn server_ids_come_from_the_vault_and_differ_per_entry() {
        let (a, b) = ([1u8; 32], [2u8; 32]);
        assert_ne!(server_id(&a, "one"), server_id(&a, "two"));
        assert_ne!(server_id(&a, "one"), server_id(&b, "one"));
        assert_eq!(server_id(&a, "one").len(), 32);
    }

    #[test]
    fn a_server_set_up_elsewhere_gets_its_own_id_and_key() {
        let dir = std::env::temp_dir().join(format!("notiq-sudo-joined-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (dir, key) = (dir.as_path(), [1u8; 32]);
        let _ = std::fs::remove_file(dir.join(JOINED_FILE));
        let device = public_hex(&device_key(dir, &key).unwrap());
        let theirs = "0123456789abcdef0123456789abcdef";

        assert!(learn_answer(dir, &key, "one", &format!("Welcome: 1\nnotiq-id:{theirs}:\nbye\n")).unwrap());
        let (id, joined_key) = identity(dir, &key, "one", "h:22").unwrap();
        assert_eq!(id, theirs);
        assert_ne!(public_hex(&joined_key), device);
        // Neither another entry nor this one at another address can use what was approved here.
        learn(dir, &key, "two", theirs).unwrap();
        assert_ne!(public_hex(&identity(dir, &key, "two", "h:22").unwrap().1), public_hex(&joined_key));
        assert_ne!(public_hex(&identity(dir, &key, "one", "other:22").unwrap().1), public_hex(&joined_key));

        // Nothing is signed for a server the entry no longer stands for, whatever changed in between.
        let request = Request {
            version: notiq_sudo::request::VERSION, server_id: theirs.into(), request_id: 1, nonce: [1; 32], requester_uid: 1,
            requester: "a".into(), reason: "why".into(), run_as: "root".into(), cwd: "/".into(), argv: vec!["/usr/bin/id".into()],
            stdin_sha256: [0; 32], script: None, created_at: 0, ttl: 60,
        };
        assert_eq!(public_hex(&signer(dir, &key, "one", "h:22", &request).unwrap()), public_hex(&joined_key));
        learn(dir, &key, "one", "").unwrap();
        assert!(signer(dir, &key, "one", "h:22", &request).is_err());

        learn(dir, &key, "one", theirs).unwrap();
        assert!(!learn(dir, &key, "one", "cat: something else").unwrap());
        assert!(learn_answer(dir, &key, "one", "no mark").is_err());
        assert_eq!(identity(dir, &key, "one", "h:22").unwrap().0, theirs);
        for ours in [server_id(&key, "one"), String::new()] {
            learn(dir, &key, "one", theirs).unwrap();
            learn(dir, &key, "one", &ours).unwrap();
            let (id, own) = identity(dir, &key, "one", "h:22").unwrap();
            assert_eq!((id, public_hex(&own)), (server_id(&key, "one"), device.clone()));
        }
        std::fs::write(dir.join(JOINED_FILE), "not json").unwrap();
        assert!(identity(dir, &key, "one", "h:22").is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// The real helper logic on one end, what Notiq does on the other; only the SSH channel is a local socket.
    #[tokio::test]
    async fn a_request_from_the_helper_is_listed_signed_and_run() {
        let vault_key = [9u8; 32];
        let server = server_id(&vault_key, "entry");
        let fake = Fake::default();
        let daemon = Arc::new(Daemon::new(fake.clone(), server.clone(), vec![approval_key(&vault_key).verifying_key()]));
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let daemon = daemon.clone();
                std::thread::spawn(move || daemon.serve(1000, std::io::BufReader::new(stream.try_clone().unwrap()), stream));
            }
        });

        let hub = Arc::new(Hub::default());
        let (answers, to_send) = mpsc::unbounded_channel();
        let weak = answers.downgrade();
        hub.inner().watched.insert("entry".into(), answers);
        let mut stream = tokio::net::TcpStream::connect(address).await.unwrap();
        stream.write_all(b"{\"op\":\"watch\"}\n").await.unwrap();
        let (hub2, server2) = (hub.clone(), server.clone());
        let following = tokio::spawn(async move { follow(stream, &hub2, "entry", &server2, weak, to_send, |_| None, |_| {}).await });

        let requester = std::thread::spawn(move || {
            use std::io::{BufRead, Write};
            let mut there = std::net::TcpStream::connect(address).unwrap();
            there.write_all(b"{\"op\":\"run\",\"reason\":\"who\",\"cwd\":\"/root\",\"argv\":[\"/usr/bin/id\"]}\n").unwrap();
            std::io::BufReader::new(there).lines().map_while(Result::ok).find(|l| l.contains("exit") || l.contains("refused"))
        });

        let key = loop {
            if let Some(key) = hub.inner().waiting.keys().next().cloned() { break key; }
            tokio::time::sleep(Duration::from_millis(20)).await;
        };
        let (_, request, to_helper) = hub.take(&key).unwrap();
        to_helper.send(FromClient::Approve { id: request.request_id, signature: sign(&request, &approval_key(&vault_key)).to_vec() }).unwrap();
        drop(to_helper);

        let last = tokio::task::spawn_blocking(move || requester.join().unwrap()).await.unwrap();
        assert!(last.unwrap().contains("exit"));
        assert_eq!(*fake.ran.lock().unwrap(), vec![vec!["/usr/bin/id".to_string()]]);
        hub.stop_all();
        assert!(following.await.unwrap().is_ok());
    }

    #[test]
    fn another_server_s_request_and_one_after_stopping_are_not_listed() {
        let hub = Hub::default();
        let (answers, _rx) = mpsc::unbounded_channel();
        hub.inner().watched.insert("entry".into(), answers.clone());
        let request = Request {
            version: notiq_sudo::request::VERSION, server_id: "other".into(), request_id: 1, nonce: [1; 32], requester_uid: 1, requester: "a".into(), reason: "why".into(),
            run_as: "root".into(), cwd: "/".into(), argv: vec!["/bin/true".into()], stdin_sha256: [0; 32],
            script: None, created_at: 0, ttl: 60,
        };
        assert!(!hub.set("entry", "mine", vec![request.clone()], &answers).0);
        assert!(hub.set("entry", "other", vec![request.clone()], &answers).0);
        hub.stop("entry");
        assert!(!hub.set("entry", "other", vec![request], &answers).0);
        assert!(hub.inner().waiting.is_empty());
    }

    #[test]
    fn a_grant_covers_only_the_same_command_and_only_so_many_times() {
        let hub = Hub::default();
        let (answers, _rx) = mpsc::unbounded_channel();
        hub.inner().watched.insert("entry".into(), answers.clone());
        let asked = |n: u8, argument: &str| Request {
            version: notiq_sudo::request::VERSION, server_id: "s".into(), request_id: n.into(), nonce: [n; 32], requester_uid: 1,
            requester: "a".into(), reason: format!("try {n}"), run_as: "root".into(), cwd: "/".into(),
            argv: vec!["/bin/echo".into(), argument.into()], stdin_sha256: [0; 32], script: None, created_at: 0, ttl: 60,
        };
        hub.grant("entry", asked(0, "a"));

        let (new, covered) = hub.set("entry", "s", vec![asked(1, "a")], &answers);
        assert!(!new && covered.len() == 1);
        // Listed again before the helper saw the answer: not counted or answered twice.
        assert!(hub.set("entry", "s", vec![asked(1, "a")], &answers).1.is_empty());
        let (new, covered) = hub.set("entry", "s", vec![asked(2, "b")], &answers);
        assert!(new && covered.is_empty());

        for n in 3..3 + GRANT_RUNS as u8 - 1 {
            assert_eq!(hub.set("entry", "s", vec![asked(n, "a")], &answers).1.len(), 1);
        }
        assert!(hub.set("entry", "s", vec![asked(20, "a")], &answers).0, "used up");

        hub.grant("entry", asked(0, "a"));
        hub.inner().grants[0].until = Instant::now() - Duration::from_secs(1);
        assert!(hub.set("entry", "s", vec![asked(21, "a")], &answers).0, "out of time");
    }

    #[test]
    fn another_request_under_the_same_nonce_is_another_question() {
        let mut request = Request {
            version: notiq_sudo::request::VERSION, server_id: "s".into(), request_id: 1, nonce: [1; 32], requester_uid: 1,
            requester: "a".into(), reason: "why".into(), run_as: "root".into(), cwd: "/".into(),
            argv: vec!["/bin/true".into()], stdin_sha256: [0; 32], script: None, created_at: 0, ttl: 60,
        };
        let harmless = key_of("e", &request);
        request.argv = vec!["/bin/rm".into()];
        assert_ne!(harmless, key_of("e", &request));
    }
}
