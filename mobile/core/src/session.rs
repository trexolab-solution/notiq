//! The phone's copy of the vault and the locked / unlocked state around it.
//!
//! * **One file** holds the copy: the key file (no secrets in the clear) and, sealed with the vault key, the database
//!   together with what was seen while reading it ([`Seen`]). Written atomically, so the two can't drift apart.
//! * **Locked** means the database and the key are not in memory, and nothing that returns data works.
//! * Once a copy exists, only an unlocked app refreshes it. A refresh that fails changes nothing.
//! * Wrong passwords are counted on disk, so closing the app doesn't reset the wait. Opening the phone's copy counts the
//!   try **before** making it; the first download counts it when the key file refused the password (until then there is
//!   nothing on the phone to guess against).
//! * The wait is measured with the phone's clock: moving it forward shortens a wait. The real protection of a copy
//!   taken off the phone is the master password and Argon2.

use std::fs;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use crate::drive::Cloud;
use crate::icons::{self, SiteIcons};
use crate::settings::Settings;
use crate::sync::reader::{read_vault_with, DeviceCopy, Opener, ReadError, ReadStore, ReadVault, Seen};
use crate::sync::seal::META_NAME;
use crate::vault_core::{self as vc, VaultError, VaultKey, VaultMeta, VAULT_ID_LEN};
use crate::vault_db::{self as vdb, Db};
use crate::vault_totp::TotpNow;
use crate::site::Page;
use crate::view::{self, Detail, Item, LoginChoice};

const COPY_FILE: &str = "vault-copy.nqp";
const ATTEMPTS_FILE: &str = "unlock-attempts.json";
const SETTINGS_FILE: &str = "settings.json";
/// The vault key, sealed by a key in the phone's secure hardware that only a fingerprint releases.
const FINGERPRINT_FILE: &str = "fingerprint.json";
const MAGIC: &[u8; 5] = b"NQPC1";
const PAYLOAD_KIND: &str = "nqp";
/// Website icons, sealed like the copy: their names alone would tell which sites the vault knows.
const ICONS_FILE: &str = "site-icons.nqp";
const ICONS_KIND: &str = "nqj";

#[derive(Debug, PartialEq, Eq)]
pub enum AppError {
    /// The vault is locked.
    Locked,
    /// There is no copy on this phone yet.
    NoCopy,
    WrongPassword,
    /// Too many wrong passwords: seconds to wait.
    Wait(u64),
    /// The first download needs the master password.
    PasswordNeeded,
    /// A setting with a value that isn't offered.
    BadSetting,
    /// Fingerprint unlock is off, or no longer fits the copy on this phone.
    NoFingerprint,
    /// That entry or field isn't in the vault (any more).
    NotFound,
    /// Another refresh is running.
    Busy,
    /// The vault was locked (or the copy removed) while this was running; its result was thrown away.
    Interrupted,
    /// The copy on this phone can't be read. It is left as it is until the user removes it.
    Damaged,
    Read(ReadError),
    /// Saving on the phone failed.
    Storage(String),
}

impl std::fmt::Display for AppError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            AppError::Locked => f.write_str("VAULT_LOCKED"),
            AppError::NoCopy => f.write_str("There is no copy of the vault on this phone yet."),
            AppError::WrongPassword => f.write_str("Wrong master password."),
            AppError::Wait(s) => write!(f, "Too many wrong passwords. Try again in {s} s."),
            AppError::PasswordNeeded => f.write_str("Enter your master password."),
            AppError::BadSetting => f.write_str("That setting isn't one of the choices."),
            AppError::NoFingerprint => f.write_str("Fingerprint unlock is off. Unlock with your master password."),
            AppError::NotFound => f.write_str("That isn't in the vault any more."),
            AppError::Busy => f.write_str("A refresh is already running."),
            AppError::Interrupted => f.write_str("The app was locked or left while this was running, so nothing was changed. Try again."),
            AppError::Damaged => f.write_str("The copy on this phone is damaged."),
            AppError::Read(e) => write!(f, "{e}"),
            AppError::Storage(why) => write!(f, "Couldn't save on this phone: {why}"),
        }
    }
}

/// Numbers about the unlocked vault. No names, no contents.
#[derive(Serialize, Debug, PartialEq, Eq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub entries: usize,
    pub refreshed_ms: u64,
}

#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub has_copy: bool,
    pub unlocked: bool,
    /// Seconds until a password may be tried again.
    pub wait_s: u64,
    /// Fingerprint unlock is set up and fits the copy on this phone.
    pub fingerprint: bool,
    /// Goes up whenever the unlocked data changes (a refresh, something destroyed), so the screens can redraw.
    pub revision: u64,
    pub summary: Option<Summary>,
}

/// What the Google Drive screen shows. As of the last refresh: nothing is asked from Google to show it.
#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DriveStatus {
    /// `None` for a copy made before this was kept.
    pub cloud: Option<Cloud>,
    pub devices: Vec<DeviceCopy>,
    pub refreshed_ms: u64,
}

#[derive(Serialize, Deserialize, Default)]
struct Attempts {
    failures: u32,
    /// Unix ms of the latest one.
    last_ms: u64,
}

/// What the phone's secure hardware sealed: opaque to everything but that key. Tied to the vault and to the key file
/// it was made under, so another vault or a new master password turns it off.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct FingerprintBlob {
    /// Initialisation vector and sealed bytes, as the phone gave them.
    pub iv: String,
    pub data: String,
    key_file: String,
}

fn key_file_mark(meta: &VaultMeta) -> String {
    Sha256::digest(meta.to_json().as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

/// When the user last did something, by both clocks. The wall clock keeps going while the phone sleeps; the monotonic
/// one can't be set back.
#[derive(Clone, Copy, Debug)]
pub struct Moment {
    pub wall_ms: u64,
    pub steady_ms: u64,
}

#[derive(Serialize, Deserialize)]
struct Payload {
    db: Db,
    seen: Seen,
    refreshed_ms: u64,
    /// For the Google Drive screen. (Absent in a copy made before it was kept.)
    #[serde(default)]
    cloud: Option<Cloud>,
    #[serde(default)]
    devices: Vec<DeviceCopy>,
    /// The Google account the phone was connected with, so a refresh asks the same one.
    #[serde(default)]
    account: Option<String>,
}

struct Open {
    payload: Payload,
    key: VaultKey,
    vault_id: [u8; VAULT_ID_LEN],
    meta: VaultMeta,
    /// Something was destroyed in memory and the file doesn't know yet.
    unsaved: bool,
}

/// Before a password is asked for: is there a synced vault in this Drive at all? Only the file list is read.
pub async fn find_vault(store: &dyn ReadStore) -> Result<(), ReadError> {
    let listing = store.list("").await?;
    if listing.iter().any(|o| o.name == META_NAME) { Ok(()) } else { Err(ReadError::NoVault) }
}

enum Secret {
    Password(Zeroizing<String>),
    Key(VaultKey),
}

/// A refresh in progress. It runs without holding the app, so the app can be locked meanwhile.
pub struct RefreshJob {
    secret: Secret,
    seen: Seen,
    epoch: u64,
}

impl RefreshJob {
    pub async fn run(&self, store: &dyn ReadStore, now_ms: u64) -> Result<ReadVault, ReadError> {
        let opener = match &self.secret {
            Secret::Password(p) => Opener::Password(p),
            Secret::Key(k) => Opener::Key(k),
        };
        read_vault_with(store, opener, &self.seen, now_ms).await
    }
}

pub struct VaultApp {
    /// App-private storage. It must be kept out of Android's backup and device transfer.
    dir: PathBuf,
    open: Option<Open>,
    revision: u64,
    /// The last touch while unlocked.
    active: Option<Moment>,
    /// Goes up whenever the state a running refresh started from is gone.
    epoch: u64,
    refreshing: bool,
    /// Device ids the last refresh reported as gone, and those the user has since accepted.
    gone: Vec<String>,
    accepted: Vec<String>,
    /// The copy is never written (the autofill screen).
    read_only: bool,
}

/// The app and the autofill screen are two `VaultApp`s in one process, sharing the count of wrong passwords.
static ATTEMPTS: std::sync::Mutex<()> = std::sync::Mutex::new(());

impl VaultApp {
    pub fn new(dir: PathBuf) -> VaultApp {
        VaultApp { dir, open: None, active: None, revision: 0, epoch: 0, refreshing: false, gone: Vec::new(), accepted: Vec::new(), read_only: false }
    }

    /// One that never rewrites the copy: expired items are still left out of what it shows.
    pub(crate) fn read_only(dir: PathBuf) -> VaultApp {
        VaultApp { read_only: true, ..VaultApp::new(dir) }
    }

    fn copy_path(&self) -> PathBuf {
        self.dir.join(COPY_FILE)
    }

    /// Whether a copy file is there, readable or not.
    pub fn has_copy(&self) -> bool {
        self.copy_path().exists()
    }

    pub fn status(&self, now_ms: u64) -> Status {
        Status { has_copy: self.has_copy(), unlocked: self.open.is_some(), wait_s: self.wait_s(now_ms), fingerprint: self.fingerprint_blob().is_some(), revision: self.revision, summary: self.summary().ok() }
    }

    pub fn summary(&self) -> Result<Summary, AppError> {
        let open = self.open.as_ref().ok_or(AppError::Locked)?;
        let entries = open.payload.db.list().into_iter().filter(|i| !i.dir).count();
        Ok(Summary { entries, refreshed_ms: open.payload.refreshed_ms })
    }

    // ── Google Drive details (unlocked only) ──

    pub fn drive(&self) -> Result<DriveStatus, AppError> {
        let p = &self.open.as_ref().ok_or(AppError::Locked)?.payload;
        Ok(DriveStatus { cloud: p.cloud.clone(), devices: p.devices.clone(), refreshed_ms: p.refreshed_ms })
    }

    /// The account to refresh with. A copy made before this was kept answers with the address Google last gave.
    pub fn account(&self) -> Option<String> {
        let p = &self.open.as_ref()?.payload;
        p.account.clone().or_else(|| p.cloud.as_ref().and_then(|c| c.email.clone()))
    }

    /// Keeps the account the first download was made with, inside the sealed copy.
    pub fn note_account(&mut self, account: String) -> Result<(), AppError> {
        let open = self.open.as_mut().ok_or(AppError::Locked)?;
        open.payload.account = Some(account);
        let open = self.open.as_ref().ok_or(AppError::Locked)?;
        self.save(open)
    }

    /// Keeps what Google said during the refresh that just succeeded, inside the sealed copy.
    pub fn note_cloud(&mut self, cloud: Cloud) -> Result<(), AppError> {
        let open = self.open.as_mut().ok_or(AppError::Locked)?;
        open.payload.cloud = Some(cloud);
        let open = self.open.as_ref().ok_or(AppError::Locked)?;
        self.save(open)
    }

    // ── reading entries (unlocked only) ──

    fn db(&self) -> Result<&Db, AppError> {
        self.open.as_ref().map(|o| &o.payload.db).ok_or(AppError::Locked)
    }

    pub fn items(&self) -> Result<Vec<Item>, AppError> {
        Ok(view::items(self.db()?))
    }

    /// Counts only. Keep password comparisons local and wipe temporary values on drop.
    pub fn login_health(&self) -> Result<[usize; 4], AppError> {
        let db = self.db()?;
        let mut counts = [0; 4];
        let mut passwords = Vec::new();
        for entry in db.entries.values().filter(|e| e.is_live() && !e.dir && e.ext == "login") {
            counts[0] += 1;
            if !view::has_totp(entry) { counts[1] += 1; }
            if let Some(password) = view::value_of(db, &entry.id, "password") {
                if password.chars().count() < 12 { counts[2] += 1; }
                passwords.push(password);
            }
        }
        let mut seen = std::collections::HashMap::new();
        for password in &passwords {
            *seen.entry(password.as_str()).or_insert(0usize) += 1;
        }
        counts[3] = seen.values().filter(|&&n| n > 1).sum();
        Ok(counts)
    }

    /// Every login, without its password.
    pub fn logins(&self) -> Result<Vec<LoginChoice>, AppError> {
        Ok(view::logins(self.db()?))
    }

    /// The logins to offer for a web page. None for a name that isn't a plain host.
    pub fn logins_for(&self, web_domain: &str) -> Result<Vec<LoginChoice>, AppError> {
        let db = self.db()?;
        Ok(Page::new(web_domain).map(|page| view::logins_for(db, &page)).unwrap_or_default())
    }

    /// One entry, secret values left out.
    pub fn detail(&self, id: &str) -> Result<Detail, AppError> {
        view::detail(self.db()?, id).ok_or(AppError::NotFound)
    }

    /// One field's value: to show it, or to copy it.
    pub fn value(&self, id: &str, key: &str) -> Result<Zeroizing<String>, AppError> {
        view::value_of(self.db()?, id, key).ok_or(AppError::NotFound)
    }

    /// The current 2-step code of a login. The secret it is made from stays here.
    pub fn totp(&self, id: &str, now_ms: u64) -> Result<TotpNow, AppError> {
        let e = view::entry(self.db()?, id).ok_or(AppError::NotFound)?;
        crate::vault_totp::totp_now(&e.ext, &e.content, now_ms).ok_or(AppError::NotFound)
    }

    // ── settings ──

    pub fn settings(&self) -> Settings {
        fs::read(self.dir.join(SETTINGS_FILE)).map(|b| Settings::parse(&b)).unwrap_or_default()
    }

    /// Only an unlocked app changes settings: a locked phone in the wrong hands can't loosen them.
    pub fn set_settings(&mut self, next: Settings) -> Result<(), AppError> {
        if self.open.is_none() {
            return Err(AppError::Locked);
        }
        if !next.is_offered() {
            return Err(AppError::BadSetting);
        }
        let bytes = serde_json::to_vec(&next).map_err(|e| AppError::Storage(e.to_string()))?;
        crate::vault_fs_write(&self.dir.join(SETTINGS_FILE), &bytes).map_err(AppError::Storage)?;
        if !next.site_icons {
            self.forget_site_icons()?;
        }
        Ok(())
    }

    // ── website icons (only when turned on, and unlocked) ──

    fn forget_site_icons(&self) -> Result<(), AppError> {
        match fs::remove_file(self.dir.join(ICONS_FILE)) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(AppError::Storage(e.to_string())),
        }
    }

    /// What has been fetched so far. Empty when icons are off, or the file belongs to another vault.
    pub fn site_icons(&self) -> Result<SiteIcons, AppError> {
        let open = self.open.as_ref().ok_or(AppError::Locked)?;
        if !self.settings().site_icons {
            return Ok(SiteIcons::new());
        }
        let kept = fs::read(self.dir.join(ICONS_FILE)).ok().and_then(|sealed| {
            let (kind, json) = vc::open(&open.key, &open.vault_id, &sealed).ok()?;
            (kind == ICONS_KIND).then(|| serde_json::from_slice(&json).ok()).flatten()
        });
        Ok(kept.unwrap_or_default())
    }

    /// The login sites that should be asked now, and the lock "epoch" they were read in.
    pub fn icons_wanted(&self, now_ms: u64) -> Result<(Vec<String>, u64), AppError> {
        let kept = self.site_icons()?;
        if !self.settings().site_icons {
            return Ok((Vec::new(), self.epoch));
        }
        let hosts = icons::wanted(&kept, self.icon_hosts()?, now_ms);
        Ok((hosts, self.epoch))
    }

    /// The sites of the vault's logins that may have an icon.
    fn icon_hosts(&self) -> Result<Vec<String>, AppError> {
        let db = self.db()?;
        // Not for items imported with a time limit: their addresses were chosen by someone else. (A share without a
        // limit leaves no mark, so its logins count as the user's own.)
        let own = view::items(db).into_iter().filter(|i| db.entries.get(&i.id).is_some_and(|e| e.expires_at.is_none()));
        Ok(icons::known_hosts(own.map(|i| i.site)))
    }

    /// Keeps what was fetched, unless the vault was locked (or icons turned off) since `since`.
    pub fn keep_icons(&mut self, found: Vec<(String, Option<String>)>, since: u64, now_ms: u64) -> Result<(), AppError> {
        if since != self.epoch {
            return Err(AppError::Locked);
        }
        let open = self.open.as_ref().ok_or(AppError::Locked)?;
        if !self.settings().site_icons {
            return Ok(());
        }
        let mut kept = self.site_icons()?;
        icons::merge(&mut kept, &self.icon_hosts()?, found, now_ms);
        let json = Zeroizing::new(serde_json::to_vec(&kept).map_err(|e| AppError::Storage(e.to_string()))?);
        let sealed = vc::seal(&open.key, &open.vault_id, ICONS_KIND, &json).map_err(|e| AppError::Storage(e.to_string()))?;
        crate::vault_fs_write(&self.dir.join(ICONS_FILE), &sealed).map_err(AppError::Storage)
    }

    /// Whether what was read at `since` is still what is open.
    pub fn still(&self, since: u64) -> bool {
        self.open.is_some() && since == self.epoch
    }

    // ── auto-lock ──

    /// The user did something. Too late once the time is already up: then it locks.
    pub fn touch(&mut self, now: Moment) {
        if !self.enforce(now) && self.open.is_some() {
            self.active = Some(now);
        }
    }

    /// Locks when nothing was touched for the chosen time. True when it did. The first call after unlocking starts the
    /// time. A wall clock set back locks too: how long it has been can't be told then.
    pub fn enforce(&mut self, now: Moment) -> bool {
        if self.open.is_none() {
            return false;
        }
        let Some(last) = self.active else {
            self.active = Some(now);
            return false;
        };
        let limit = u64::from(self.settings().auto_lock_s) * 1000;
        let set_back = now.wall_ms + 60_000 < last.wall_ms;
        let idle = now.wall_ms.saturating_sub(last.wall_ms).max(now.steady_ms.saturating_sub(last.steady_ms));
        if set_back || idle >= limit {
            self.lock();
            return true;
        }
        false
    }

    /// The app left the screen. True when that locked an open vault. Also when nothing is open yet: a download or a
    /// fingerprint unlock that is still on its way must not open the vault behind the user's back.
    pub fn backgrounded(&mut self) -> bool {
        if !self.settings().lock_on_background {
            return false;
        }
        let was_open = self.open.is_some();
        self.lock();
        was_open
    }

    /// Changes at every lock. Take it before waiting for something that will open the vault, and hand it back then.
    pub fn epoch(&self) -> u64 {
        self.epoch
    }

    // ── fingerprint ──

    fn current_meta(&self) -> Option<VaultMeta> {
        match &self.open {
            Some(open) => Some(open.meta.clone()),
            None => fs::read(self.copy_path()).ok().and_then(|b| Self::parse_copy(&b).map(|(meta, _)| meta)),
        }
    }

    /// What to hand the phone's secure hardware, if fingerprint unlock is set up and fits the copy.
    pub fn fingerprint_blob(&self) -> Option<FingerprintBlob> {
        let blob: FingerprintBlob = serde_json::from_slice(&fs::read(self.dir.join(FINGERPRINT_FILE)).ok()?).ok()?;
        (self.has_copy() && key_file_mark(&self.current_meta()?) == blob.key_file).then_some(blob)
    }

    /// First half of turning it on: the vault key, for the secure hardware to seal. Takes the master password again
    /// (with the same wait after wrong ones), so an app left open can't be tied to a finger by whoever holds it.
    pub fn key_for_fingerprint(&mut self, password: &str, now_ms: u64) -> Result<Zeroizing<Vec<u8>>, AppError> {
        let meta = self.open.as_ref().map(|o| o.meta.clone()).ok_or(AppError::Locked)?;
        self.settle_attempts(now_ms)?;
        let wait = self.wait_s(now_ms);
        if wait > 0 {
            return Err(AppError::Wait(wait));
        }
        self.count_failure(now_ms)?;
        let key = vc::unlock_with_password(&meta, password).map_err(|e| match e {
            VaultError::WrongPassword => AppError::WrongPassword,
            _ => AppError::Damaged,
        })?;
        self.clear_attempts()?;
        Ok(Zeroizing::new(key.to_vec()))
    }

    /// Second half: keeps what the secure hardware sealed.
    pub fn enable_fingerprint(&mut self, iv: String, data: String) -> Result<(), AppError> {
        let open = self.open.as_ref().ok_or(AppError::Locked)?;
        let blob = FingerprintBlob { iv, data, key_file: key_file_mark(&open.meta) };
        let bytes = serde_json::to_vec(&blob).map_err(|e| AppError::Storage(e.to_string()))?;
        crate::vault_fs_write(&self.dir.join(FINGERPRINT_FILE), &bytes).map_err(AppError::Storage)
    }

    pub fn disable_fingerprint(&mut self) -> Result<(), AppError> {
        match fs::remove_file(self.dir.join(FINGERPRINT_FILE)) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(AppError::Storage(e.to_string())),
        }
    }

    /// Unlocks with the key the secure hardware released after a fingerprint.
    /// `since` is [`epoch`](Self::epoch) from before the fingerprint was asked for.
    pub fn unlock_with_key(&mut self, key: &[u8], since: u64, now_ms: u64) -> Result<Summary, AppError> {
        if since != self.epoch {
            return Err(AppError::Interrupted);
        }
        self.fingerprint_blob().ok_or(AppError::NoFingerprint)?;
        let bytes = fs::read(self.copy_path()).map_err(|e| AppError::Storage(e.to_string()))?;
        let (meta, sealed) = Self::parse_copy(&bytes).ok_or(AppError::Damaged)?;
        let mut fixed = Zeroizing::new([0u8; vc::KEY_LEN]);
        if key.len() != fixed.len() {
            return Err(AppError::NoFingerprint);
        }
        fixed.copy_from_slice(key);
        let summary = self.open_copy(meta, sealed, fixed, now_ms)?;
        let _ = self.clear_attempts();
        Ok(summary)
    }

    // ── wrong passwords ──

    /// `None`: the file is there and can't be read or understood.
    fn stored_attempts(&self) -> Option<Attempts> {
        match fs::read(self.dir.join(ATTEMPTS_FILE)) {
            Ok(bytes) => serde_json::from_slice(&bytes).ok(),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Some(Attempts::default()),
            Err(_) => None,
        }
    }

    /// An unreadable count counts as many failures, not as none: the longest wait, from now.
    fn attempts(&self, now_ms: u64) -> Attempts {
        self.stored_attempts().unwrap_or(Attempts { failures: u32::MAX, last_ms: now_ms })
    }

    /// Before a password is tried: a damaged count, or one stamped in the future (the clock was ahead, or has been set
    /// back), is written down again as of now. The full wait then runs from now, instead of never or for years.
    fn settle_attempts(&self, now_ms: u64) -> Result<(), AppError> {
        let stored = self.stored_attempts();
        if stored.as_ref().is_some_and(|a| a.last_ms <= now_ms) {
            return Ok(());
        }
        let failures = stored.map_or(u32::MAX, |a| a.failures);
        self.save_attempts(&Attempts { failures, last_ms: now_ms })
    }

    fn save_attempts(&self, a: &Attempts) -> Result<(), AppError> {
        let bytes = serde_json::to_vec(a).map_err(|e| AppError::Storage(e.to_string()))?;
        crate::vault_fs_write(&self.dir.join(ATTEMPTS_FILE), &bytes).map_err(AppError::Storage)
    }

    fn wait_s(&self, now_ms: u64) -> u64 {
        let a = self.attempts(now_ms);
        let delay = vc::throttle_delay(a.failures).as_millis() as u64;
        // A clock set back counts as no time passed.
        let passed = now_ms.saturating_sub(a.last_ms);
        delay.saturating_sub(passed).div_ceil(1000)
    }

    fn count_failure(&self, now_ms: u64) -> Result<(), AppError> {
        let _one = ATTEMPTS.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let before = self.attempts(now_ms);
        self.save_attempts(&Attempts { failures: before.failures.saturating_add(1), last_ms: now_ms.max(before.last_ms) })
    }

    fn clear_attempts(&self) -> Result<(), AppError> {
        match fs::remove_file(self.dir.join(ATTEMPTS_FILE)) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(AppError::Storage(e.to_string())),
        }
    }

    // ── the copy on the phone ──

    fn save(&self, open: &Open) -> Result<(), AppError> {
        let json = Zeroizing::new(serde_json::to_vec(&open.payload).map_err(|e| AppError::Storage(e.to_string()))?);
        let sealed = vc::seal(&open.key, &open.vault_id, PAYLOAD_KIND, &json).map_err(|e| AppError::Storage(e.to_string()))?;
        let meta = open.meta.to_json().into_bytes();
        let mut out = MAGIC.to_vec();
        out.extend_from_slice(&(meta.len() as u32).to_be_bytes());
        out.extend_from_slice(&meta);
        out.extend_from_slice(&sealed);
        crate::vault_fs_write(&self.copy_path(), &out).map_err(AppError::Storage)
    }

    fn parse_copy(bytes: &[u8]) -> Option<(VaultMeta, &[u8])> {
        let rest = bytes.strip_prefix(MAGIC.as_slice())?;
        let len = u32::from_be_bytes(rest.get(..4)?.try_into().ok()?) as usize;
        let meta = rest.get(4..4usize.checked_add(len)?)?;
        let meta = VaultMeta::from_json(std::str::from_utf8(meta).ok()?).ok()?;
        Some((meta, &rest[4 + len..]))
    }

    /// Opens the copy on this phone. Works without a network.
    pub fn unlock(&mut self, password: &str, now_ms: u64) -> Result<Summary, AppError> {
        self.settle_attempts(now_ms)?;
        let wait = self.wait_s(now_ms);
        if wait > 0 {
            return Err(AppError::Wait(wait));
        }
        if !self.has_copy() {
            return Err(AppError::NoCopy);
        }
        let bytes = fs::read(self.copy_path()).map_err(|e| AppError::Storage(e.to_string()))?;
        let (meta, sealed) = Self::parse_copy(&bytes).ok_or(AppError::Damaged)?;
        // Counted before the try: an app closed in the middle of it has still used an attempt.
        self.count_failure(now_ms)?;
        let key = vc::unlock_with_password(&meta, password).map_err(|e| match e {
            VaultError::WrongPassword => AppError::WrongPassword,
            _ => AppError::Damaged,
        })?;
        self.clear_attempts()?;
        self.open_copy(meta, sealed, key, now_ms)
    }

    /// Opens the copy with its vault key.
    fn open_copy(&mut self, meta: VaultMeta, sealed: &[u8], key: VaultKey, now_ms: u64) -> Result<Summary, AppError> {
        let vault_id = meta.vault_id_bytes().map_err(|_| AppError::Damaged)?;
        let (kind, plain) = vc::open(&key, &vault_id, sealed).map_err(|_| AppError::Damaged)?;
        if kind != PAYLOAD_KIND {
            return Err(AppError::Damaged);
        }
        let mut payload: Payload = serde_json::from_slice(&plain).map_err(|_| AppError::Damaged)?;
        if payload.db.v > vdb::DB_VERSION {
            return Err(AppError::Read(ReadError::TooNew));
        }
        payload.db.loaded_v = vdb::DB_VERSION;
        payload.db.normalise();
        self.open = Some(Open { payload, key, vault_id, meta, unsaved: false });
        // A vault whose expired items couldn't be taken off the phone doesn't stay open.
        if let Err(e) = self.tick(now_ms) {
            self.lock();
            return Err(e);
        }
        self.summary()
    }

    /// Drops the key and the database (both are wiped as they go).
    pub fn lock(&mut self) {
        self.open = None;
        self.active = None;
        self.epoch += 1;
        self.gone.clear();
        self.accepted.clear();
    }

    /// Moves the time forward: old recycle-bin items go and imported items past their time are destroyed, also while
    /// offline. Call on unlock and now and then while unlocked. A clock set back changes nothing.
    pub fn tick(&mut self, now_ms: u64) -> Result<(), AppError> {
        let Some(open) = self.open.as_mut() else { return Ok(()) };
        let p = &mut open.payload;
        let known = p.seen.seen_ms.max(p.db.seen_ms);
        p.db.observe_time(known.max(now_ms));
        let now = p.db.effective_now(now_ms);
        let mut destroyed = p.db.purge_expired(now) > 0;
        destroyed |= !p.db.sweep_expired(now).is_empty();
        open.unsaved |= destroyed;
        if destroyed {
            self.revision += 1;
        }
        // Saved when something went (so it leaves the disk) or when an hour has passed; tried again until it works.
        if self.read_only {
            return Ok(());
        }
        if !open.unsaved && open.payload.db.seen_ms <= open.payload.seen.seen_ms.saturating_add(3_600_000) {
            return Ok(());
        }
        let before = open.payload.seen.seen_ms;
        open.payload.seen.seen_ms = open.payload.db.seen_ms;
        let saved = match self.open.as_ref() {
            Some(open) => self.save(open),
            None => Ok(()),
        };
        if let Some(open) = self.open.as_mut() {
            match &saved {
                Ok(()) => open.unsaved = false,
                Err(_) => open.payload.seen.seen_ms = before,
            }
        }
        saved
    }

    // ── refreshing ──

    /// Starts a refresh. With a copy on the phone the app must be unlocked, and no password is asked. For the first
    /// download pass the master password.
    pub fn begin_refresh(&mut self, password: Option<Zeroizing<String>>, now_ms: u64) -> Result<RefreshJob, AppError> {
        if self.refreshing {
            return Err(AppError::Busy);
        }
        let (secret, mut seen) = match &self.open {
            Some(open) => (Secret::Key(open.key.clone()), open.payload.seen.clone()),
            None if self.has_copy() => return Err(AppError::Locked),
            None => {
                self.settle_attempts(now_ms)?;
                let wait = self.wait_s(now_ms);
                if wait > 0 {
                    return Err(AppError::Wait(wait));
                }
                let password = password.filter(|p| !p.is_empty()).ok_or(AppError::PasswordNeeded)?;
                (Secret::Password(password), Seen::default())
            }
        };
        seen.forget_devices(&self.accepted);
        self.refreshing = true;
        Ok(RefreshJob { secret, seen, epoch: self.epoch })
    }

    /// Takes a refresh's result: on success the new copy replaces the old one; on any failure nothing changes.
    pub fn finish_refresh(&mut self, job: RefreshJob, result: Result<ReadVault, ReadError>, now_ms: u64) -> Result<Summary, AppError> {
        self.refreshing = false;
        if job.epoch != self.epoch {
            return Err(AppError::Interrupted);
        }
        let read = match result {
            Ok(r) => r,
            Err(e) => {
                if e == ReadError::WrongPassword {
                    self.count_failure(now_ms)?;
                    return Err(AppError::WrongPassword);
                }
                if let ReadError::DeviceGone(ids) = &e {
                    self.gone = ids.clone();
                }
                return Err(AppError::Read(e));
            }
        };
        let open = Open {
            // What Google said about the account is added by `note_cloud`: an older answer isn't carried over.
            payload: Payload { db: read.db, seen: read.seen, refreshed_ms: now_ms, cloud: None, devices: read.devices, account: self.account() },
            key: read.key,
            vault_id: read.vault_id,
            meta: read.meta,
            unsaved: false,
        };
        // Saved first: what is shown is what is on the phone.
        self.save(&open)?;
        self.open = Some(open);
        // A new master password (or another key file) ends fingerprint unlock until the password has been used again.
        // (Asked after the new key file is in place, so it is that one the fingerprint is compared with.)
        if self.fingerprint_blob().is_none() {
            let _ = self.disable_fingerprint();
        }
        self.revision += 1;
        self.gone.clear();
        self.accepted.clear();
        // The new copy is in place: a count that can't be removed doesn't turn that into a failure.
        let _ = self.clear_attempts();
        self.summary()
    }

    /// The user has read the warning and accepts that these devices were removed. Only the very ids the last refresh
    /// reported can be accepted, and nothing is saved until a refresh succeeds with them.
    pub fn accept_removed_devices(&mut self, ids: &[String]) -> Result<(), AppError> {
        if self.open.is_none() {
            return Err(AppError::Locked);
        }
        let sorted = |v: &[String]| {
            let mut v = v.to_vec();
            v.sort();
            v
        };
        if self.gone.is_empty() || sorted(ids) != sorted(&self.gone) {
            return Err(AppError::Read(ReadError::DeviceGone(self.gone.clone())));
        }
        // Added to what was accepted before: a second device can go missing before a refresh has succeeded.
        for id in &self.gone {
            if !self.accepted.contains(id) {
                self.accepted.push(id.clone());
            }
        }
        Ok(())
    }

    /// Removes the copy from this phone (the user asked for it). The vault in Google Drive is not touched.
    ///
    /// With the copy goes the memory of what was read, which is what refuses an older vault: so it takes the master
    /// password (with the same wait after wrong ones). A copy too damaged to check a password against needs none.
    /// With a forgotten password, Android's "clear app data" removes it.
    pub fn remove_copy(&mut self, password: Option<&str>, now_ms: u64) -> Result<(), AppError> {
        if let Some(meta) = fs::read(self.copy_path()).ok().and_then(|b| Self::parse_copy(&b).map(|(meta, _)| meta)) {
            self.settle_attempts(now_ms)?;
            let wait = self.wait_s(now_ms);
            if wait > 0 {
                return Err(AppError::Wait(wait));
            }
            let password = password.filter(|p| !p.is_empty()).ok_or(AppError::PasswordNeeded)?;
            self.count_failure(now_ms)?;
            vc::unlock_with_password(&meta, password).map_err(|e| match e {
                VaultError::WrongPassword => AppError::WrongPassword,
                _ => AppError::Damaged,
            })?;
            self.clear_attempts()?;
        }
        self.lock();
        self.disable_fingerprint()?;
        self.forget_site_icons()?;
        // The next vault on this phone asks no site until someone turns it on again.
        let settings = self.settings();
        if settings.site_icons || settings.verify_secrets {
            let off = serde_json::to_vec(&Settings { site_icons: false, verify_secrets: false, ..settings }).map_err(|e| AppError::Storage(e.to_string()))?;
            crate::vault_fs_write(&self.dir.join(SETTINGS_FILE), &off).map_err(AppError::Storage)?;
        }
        match fs::remove_file(self.copy_path()) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(AppError::Storage(e.to_string())),
        }
    }
}
