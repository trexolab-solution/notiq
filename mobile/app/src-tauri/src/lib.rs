//! Notiq Vault for Android: a thin shell over `notiq-core`. The web view asks; the vault logic is all in the core.
//!
//! * The Google access token goes from Android straight into Rust. No command returns it to the web view.
//! * The list and an entry's detail come without secret values. A secret reaches the web view only when the user asks
//!   to see that one field, or opens the 2-step codes tab (the current codes, never the secrets they come from).
//!   Copying goes from Rust to Android's clipboard and never through the web view.
//! * The vault lock is never held while waiting for Google or the network.

#[cfg(target_os = "android")]
mod autofill;
mod clipboard;
mod device;
mod drive_auth;
mod fingerprint;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::Instant;

use notiq_core::drive::DriveReader;
use notiq_core::session::{find_vault, AppError, DriveStatus, Moment, Status, Summary, VaultApp};
use notiq_core::settings::Settings;
use notiq_core::vault_totp::TotpNow;
use notiq_core::view::{Detail, Item};
use notiq_core::sync::provider::ProviderError;
use notiq_core::sync::reader::ReadError;
use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use zeroize::Zeroizing;

struct Vault {
    inner: Mutex<VaultApp>,
    started: Instant,
    /// Google's screen may be up: it covers the app, which is then not the user leaving. (The fingerprint prompt
    /// doesn't cover the app, so it needs no exception.)
    system_screen: AtomicBool,
    /// The app went off the screen while that flag was up; looked into when the flag comes down.
    left_behind_it: AtomicBool,
    /// The account just connected, until the first download has put it into the sealed copy. Memory only.
    connected: Mutex<Option<String>>,
    /// Android tells when the app leaves the screen.
    watching: AtomicBool,
}

/// Marks a system screen for as long as it lives, also when the flow ends early.
struct SystemScreen<'a>(&'a AtomicBool);

impl<'a> SystemScreen<'a> {
    fn up(flag: &'a AtomicBool) -> SystemScreen<'a> {
        flag.store(true, Ordering::SeqCst);
        SystemScreen(flag)
    }
}

impl Drop for SystemScreen<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

impl Vault {
    fn app(&self) -> MutexGuard<'_, VaultApp> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The app left the screen.
    fn left(&self) {
        if self.system_screen.load(Ordering::SeqCst) {
            self.left_behind_it.store(true, Ordering::SeqCst);
        } else {
            self.app().backgrounded();
        }
    }

    fn connected(&self) -> MutexGuard<'_, Option<String>> {
        self.connected.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn moment(&self) -> Moment {
        Moment { wall_ms: now_ms(), steady_ms: self.started.elapsed().as_millis() as u64 }
    }

    /// For reading entries: an app that sat untouched locks first, and what has passed its time goes, so neither is
    /// ever served.
    fn current(&self) -> Result<MutexGuard<'_, VaultApp>, Failure> {
        let mut app = self.app();
        app.enforce(self.moment());
        if let Err(e) = app.tick(now_ms()) {
            app.lock();
            return Err(e.into());
        }
        Ok(app)
    }
}

/// What the web view is told when something fails: a stable code, a message for the user, and what the code needs.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
struct Failure {
    code: &'static str,
    message: String,
    wait_s: Option<u64>,
    /// Devices that are gone, to be accepted after the user's confirmation.
    ids: Vec<String>,
}

impl From<AppError> for Failure {
    fn from(e: AppError) -> Failure {
        let code = match &e {
            AppError::Locked => "locked",
            AppError::NoCopy => "noCopy",
            AppError::WrongPassword => "wrongPassword",
            AppError::Wait(_) => "wait",
            AppError::PasswordNeeded => "passwordNeeded",
            AppError::NotFound => "notFound",
            AppError::BadSetting => "badSetting",
            AppError::NoFingerprint => "noFingerprint",
            AppError::Busy => "busy",
            AppError::Interrupted => "interrupted",
            AppError::Damaged => "damaged",
            AppError::Read(ReadError::DeviceGone(_)) => "deviceGone",
            AppError::Read(ReadError::Provider(ProviderError::Auth)) => "signIn",
            // Drive couldn't be reached just now; the rest of `read` is about what is in it, or won't pass by itself.
            AppError::Read(ReadError::Provider(ProviderError::Offline | ProviderError::RateLimited { .. })) => "offline",
            AppError::Read(_) => "read",
            AppError::Storage(_) => "storage",
        };
        let wait_s = match &e {
            AppError::Wait(s) => Some(*s),
            _ => None,
        };
        let ids = match &e {
            AppError::Read(ReadError::DeviceGone(ids)) => ids.clone(),
            _ => Vec::new(),
        };
        Failure { code, message: e.to_string(), wait_s, ids }
    }
}

fn now_ms() -> u64 {
    notiq_core::vault_db::now_ms()
}

#[tauri::command]
async fn vault_status(app: AppHandle, vault: State<'_, Vault>) -> Result<Status, Failure> {
    let (status, failed) = {
        let moment = vault.moment();
        let mut vault = vault.app();
        vault.enforce(moment);
        // Also destroys what has passed its time while the app stayed open.
        let failed = vault.tick(now_ms()).is_err();
        if failed {
            vault.lock();
        }
        (vault.status(now_ms()), failed)
    };
    if failed {
        clipboard::clear(&app).await;
    }
    Ok(status)
}

#[tauri::command(async)]
fn vault_unlock(password: String, vault: State<'_, Vault>) -> Result<Summary, Failure> {
    let password = Zeroizing::new(password);
    let moment = vault.moment();
    let mut app = vault.app();
    let summary = app.unlock(&password, now_ms())?;
    app.enforce(moment); // starts the auto-lock time
    Ok(summary)
}

/// Locks, and takes what was copied off the clipboard.
#[tauri::command]
async fn vault_lock(app: AppHandle, vault: State<'_, Vault>) -> Result<(), Failure> {
    vault.app().lock();
    clipboard::clear(&app).await;
    Ok(())
}

#[tauri::command(async)]
fn vault_items(vault: State<'_, Vault>) -> Result<Vec<Item>, Failure> {
    Ok(vault.current()?.items()?)
}

/// One entry, secret values left out.
#[tauri::command(async)]
fn vault_detail(id: String, vault: State<'_, Vault>) -> Result<Detail, Failure> {
    Ok(vault.current()?.detail(&id)?)
}

/// One field's value, to put on the screen because the user asked to see it.
#[tauri::command]
async fn vault_reveal(id: String, key: String, app: AppHandle, vault: State<'_, Vault>) -> Result<String, Failure> {
    Ok(verified_field(&vault, &app, &id, &key).await?.0.to_string())
}

// Authorize only this request. Never keep a global "verified" flag between commands.
async fn verified_field(vault: &Vault, app: &AppHandle, id: &str, key: &str) -> Result<(Zeroizing<String>, u32), Failure> {
    let (blob, epoch) = {
        let current = vault.current()?;
        let settings = current.settings();
        let field = current.detail(id)?.fields.into_iter().find(|f| f.key == key).ok_or(AppError::NotFound)?;
        if !settings.verify_secrets || !field.secret {
            return Ok((current.value(id, key)?, settings.clipboard_s));
        }
        (current.fingerprint_blob().ok_or(AppError::NoFingerprint)?, current.epoch())
    };
    drop(fingerprint::open(app, &blob.iv, &blob.data).await.map_err(fingerprint_failed)?);
    let current = vault.current()?;
    if !current.still(epoch) { return Err(AppError::Interrupted.into()); }
    Ok((current.value(id, key)?, current.settings().clipboard_s))
}

#[tauri::command(async)]
fn vault_health(vault: State<'_, Vault>) -> Result<[usize; 4], Failure> {
    Ok(vault.current()?.login_health()?)
}

#[tauri::command]
async fn vault_generate_copy(value: String, app: AppHandle, vault: State<'_, Vault>) -> Result<(), Failure> {
    let value = Zeroizing::new(value);
    let seconds = {
        let current = vault.current()?;
        if !current.still(current.epoch()) || !(16..=64).contains(&value.len()) { return Err(AppError::BadSetting.into()); }
        current.settings().clipboard_s
    };
    clipboard::copy(&app, value, seconds).await.map_err(clipboard_failed)
}

#[tauri::command]
async fn vault_open_site(id: String, app: AppHandle, vault: State<'_, Vault>) -> Result<(), Failure> {
    let detail = vault.current()?.detail(&id)?;
    let raw = detail.fields.into_iter().find(|f| detail.kind == "login" && f.key == "url" && !f.secret)
        .and_then(|f| f.value).ok_or(AppError::NotFound)?;
    let url = tauri::Url::parse(&raw).map_err(|_| AppError::BadSetting)?;
    if url.scheme() != "https" || url.host_str().is_none() || !url.username().is_empty() || url.password().is_some() {
        return Err(AppError::BadSetting.into());
    }
    device::launch(&app, Some(url.as_str())).await
}

#[tauri::command]
async fn vault_test_fill(app: AppHandle) -> Result<(), Failure> {
    device::launch(&app, None).await
}

/// The Google Drive details, as of the last refresh.
#[tauri::command(async)]
fn vault_drive(vault: State<'_, Vault>) -> Result<DriveStatus, Failure> {
    Ok(vault.current()?.drive()?)
}

/// The current 2-step code of a login.
#[tauri::command(async)]
fn vault_totp(id: String, vault: State<'_, Vault>) -> Result<TotpNow, Failure> {
    Ok(vault.current()?.totp(&id, now_ms())?)
}

fn clipboard_failed(why: String) -> Failure {
    Failure { code: "clipboard", message: why, wait_s: None, ids: Vec::new() }
}

/// Copies one field's value, without the web view seeing it.
#[tauri::command]
async fn vault_copy(id: String, key: String, app: AppHandle, vault: State<'_, Vault>) -> Result<(), Failure> {
    let (value, seconds) = verified_field(&vault, &app, &id, &key).await?;
    clipboard::copy(&app, value, seconds).await.map_err(clipboard_failed)
}

#[tauri::command]
async fn vault_copy_totp(id: String, app: AppHandle, vault: State<'_, Vault>) -> Result<(), Failure> {
    let (code, seconds) = {
        let current = vault.current()?;
        (current.totp(&id, now_ms())?.code, current.settings().clipboard_s)
    };
    clipboard::copy(&app, Zeroizing::new(code), seconds).await.map_err(clipboard_failed)
}

// ── settings, auto-lock, fingerprint ──

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SettingsView {
    settings: Settings,
    /// The phone has a fingerprint (or other strong biometric) enrolled.
    fingerprint_available: bool,
    /// Whether Notiq is the phone's autofill service; null where there is no autofill.
    autofill_on: Option<bool>,
    /// Chrome is set to use only its own autofill, so it won't ask Notiq.
    autofill_chrome_off: bool,
    /// The phone may freeze Notiq in the background, and autofill then gets no answer.
    autofill_background: bool,
    /// False when Android doesn't report leaving the app; the page's own report and the idle lock remain.
    leave_lock_watched: bool,
    /// A debug build: the page then says to use a test vault only.
    test_build: bool,
    version: String,
}

#[tauri::command]
async fn vault_settings(app: AppHandle, vault: State<'_, Vault>) -> Result<SettingsView, Failure> {
    let settings = vault.app().settings();
    let fingerprint_available = fingerprint::available(&app).await;
    let autofill = device::autofill_state(&app).await;
    let autofill_background = autofill.is_some_and(|a| a.needs_background);
    let (autofill_on, autofill_chrome_off) = (autofill.map(|a| a.on), autofill.is_some_and(|a| a.chrome_off));
    Ok(SettingsView { settings, fingerprint_available, autofill_on, autofill_chrome_off, autofill_background, leave_lock_watched: vault.watching.load(Ordering::SeqCst), test_build: cfg!(debug_assertions), version: app.package_info().version.to_string() })
}

/// The page's own report that it went off the screen: a second way to the same lock. It can only tighten.
#[tauri::command]
async fn vault_background_settings(app: AppHandle) -> Result<(), Failure> {
    if device::background_settings(&app).await { return Ok(()); }
    Err(Failure { code: "launch", message: "Could not open battery settings.".into(), wait_s: None, ids: vec![] })
}

#[tauri::command]
async fn vault_autofill_settings(app: AppHandle) {
    device::autofill_settings(&app).await;
}

#[tauri::command(async)]
fn vault_left(vault: State<'_, Vault>) {
    vault.left();
}

#[tauri::command(async)]
fn vault_set_settings(settings: Settings, password: Option<String>, vault: State<'_, Vault>) -> Result<(), Failure> {
    let mut current = vault.current()?;
    if current.settings().verify_secrets && !settings.verify_secrets {
        let password = Zeroizing::new(password.ok_or(AppError::WrongPassword)?);
        drop(current.key_for_fingerprint(&password, now_ms())?);
    } else if settings.verify_secrets && current.fingerprint_blob().is_none() {
        return Err(AppError::NoFingerprint.into());
    }
    Ok(current.set_settings(settings)?)
}

/// The user touched the screen: the auto-lock time starts again.
#[tauri::command(async)]
fn vault_touch(vault: State<'_, Vault>) {
    let moment = vault.moment();
    vault.app().touch(moment);
}

fn fingerprint_failed(problem: fingerprint::Problem) -> Failure {
    use fingerprint::Problem;
    let (code, message) = match problem {
        Problem::Cancelled => ("cancelled", "Fingerprint cancelled."),
        Problem::Invalidated => ("noFingerprint", "The fingerprint or screen-lock setup on this phone changed, so fingerprint unlock was turned off. Use your master password."),
        Problem::LockedOut => ("lockout", "Too many tries. Android makes you wait before the next fingerprint. Use your master password."),
        Problem::Failed => ("fingerprint", "The fingerprint didn't work. Use your master password."),
    };
    Failure { code, message: message.into(), wait_s: None, ids: Vec::new() }
}

#[tauri::command]
async fn vault_fingerprint_enable(password: String, app: AppHandle, vault: State<'_, Vault>) -> Result<(), Failure> {
    let password = Zeroizing::new(password);
    let key = vault.current()?.key_for_fingerprint(&password, now_ms())?;
    let sealed = fingerprint::seal(&app, key).await;
    match sealed {
        // Fails if the vault locked while the prompt was up: then nothing is kept.
        Ok(sealed) => {
            // (Its own statement, so the vault's lock is let go before anything is waited for.)
            let kept: Result<(), Failure> = vault.current().and_then(|mut app| Ok(app.enable_fingerprint(sealed.iv, sealed.data)?));
            if kept.is_err() {
                fingerprint::forget(&app).await;
            }
            kept
        }
        Err(problem) => {
            let _ = vault.app().disable_fingerprint();
            fingerprint::forget(&app).await;
            Err(fingerprint_failed(problem))
        }
    }
}

/// Turning it off only tightens, so it needs nothing.
#[tauri::command]
async fn vault_fingerprint_disable(app: AppHandle, vault: State<'_, Vault>) -> Result<(), Failure> {
    if vault.current()?.settings().verify_secrets { return Err(AppError::BadSetting.into()); }
    vault.app().disable_fingerprint()?;
    fingerprint::forget(&app).await;
    Ok(())
}

#[tauri::command]
async fn vault_fingerprint_unlock(app: AppHandle, vault: State<'_, Vault>) -> Result<Summary, Failure> {
    // The epoch is taken before the prompt: leaving the app (or locking) meanwhile voids the fingerprint.
    let (blob, since) = {
        let app = vault.app();
        (app.fingerprint_blob().ok_or(AppError::NoFingerprint)?, app.epoch())
    };
    let released = fingerprint::open(&app, &blob.iv, &blob.data).await;
    match released {
        Ok(key) => {
            let moment = vault.moment();
            let mut open = vault.app();
            let summary = open.unlock_with_key(&key, since, now_ms())?;
            open.enforce(moment);
            Ok(summary)
        }
        Err(problem) => {
            if problem == fingerprint::Problem::Invalidated {
                let _ = vault.app().disable_fingerprint();
                fingerprint::forget(&app).await;
            }
            Err(fingerprint_failed(problem))
        }
    }
}

#[tauri::command]
async fn vault_insets(app: AppHandle) -> device::Insets {
    device::insets(&app).await
}

#[tauri::command]
async fn vault_bars(light: bool, app: AppHandle) {
    device::bars(&app, light).await;
}

/// Who was just connected, to show above the password field. Kept nowhere.
#[derive(Serialize)]
struct Connected {
    email: Option<String>,
    name: Option<String>,
}

/// What the web view is told when Android's sign-in itself said no.
fn sign_in_message(why: &str) -> String {
    format!("{why}. Check that this Google account and this app are set up for sign-in.")
}

/// The first step on a new phone: choose a Google account and make sure its Drive holds a vault, before a password is
/// asked for. Only while the phone has no copy, so a locked app never says whose account it uses. The token isn't kept:
/// the download asks Android for one again.
#[tauri::command]
async fn vault_connect(app: AppHandle, vault: State<'_, Vault>) -> Result<Connected, Failure> {
    if vault.app().has_copy() {
        return Err(AppError::Locked.into());
    }
    *vault.connected() = None;
    let sign_in = |why: String| Failure { code: "signIn", message: sign_in_message(&why), wait_s: None, ids: Vec::new() };
    let (account, token) = {
        let _screen = SystemScreen::up(&vault.system_screen);
        let account = drive_auth::choose_account(&app).await.map_err(sign_in)?
            .ok_or_else(|| Failure { code: "cancelled", message: String::new(), wait_s: None, ids: Vec::new() })?;
        let token = drive_auth::token(&app, Some(&account), false).await;
        (account, token)
    };
    let token = token.map_err(sign_in)?;
    let provider = |e| Failure::from(AppError::Read(ReadError::Provider(e)));
    let drive = DriveReader::new(token).map_err(provider)?;
    find_vault(&drive).await.map_err(AppError::Read)?;
    let cloud = tokio::time::timeout(CLOUD_LIMIT, drive.cloud()).await.unwrap_or_default();
    let email = cloud.email.or_else(|| Some(account.clone()));
    *vault.connected() = Some(account);
    Ok(Connected { email, name: cloud.name })
}

/// The longest a refresh waits for the account's details.
const CLOUD_LIMIT: std::time::Duration = std::time::Duration::from_secs(15);

/// Downloads the vault from Google Drive. The first time it needs the master password. `quiet`: the app asked by
/// itself, so Google's screen is never put up; if it would be needed, nothing is downloaded.
#[tauri::command]
async fn vault_refresh(password: Option<String>, quiet: Option<bool>, app: AppHandle, vault: State<'_, Vault>) -> Result<Summary, Failure> {
    let password = password.map(Zeroizing::new);
    let moment = vault.moment();
    let (account, first) = {
        let app = vault.app();
        if app.has_copy() { (app.account(), false) } else { (vault.connected().clone(), true) }
    };
    // Without a connected account Android would pick one by itself: connect again instead.
    if first && account.is_none() {
        return Err(Failure { code: "signIn", message: "Connect Google Drive again.".into(), wait_s: None, ids: Vec::new() });
    }
    let job = {
        let mut app = vault.app();
        app.enforce(moment);
        app.begin_refresh(password, now_ms())?
    };
    // From here on every path must end in `finish_refresh`.
    let mut sign_in = None;
    vault.left_behind_it.store(false, Ordering::SeqCst);
    let quiet = quiet.unwrap_or(false) && !first;
    let token = {
        // A quiet request never puts Google's screen up, so leaving the app during it locks at once.
        let _screen = (!quiet).then(|| SystemScreen::up(&vault.system_screen));
        drive_auth::token(&app, account.as_deref(), quiet).await
    };
    // The app went off the screen meanwhile. Unless Google's screen simply covered it and the user is back with an
    // answer, that was the user leaving: they aren't back, or the request ended without a token (such as when they
    // left Google's screen and opened the app again). This also makes the refresh under way count for nothing.
    if vault.left_behind_it.swap(false, Ordering::SeqCst) && (token.is_err() || !device::visible(&app).await) {
        vault.app().backgrounded();
    }
    let mut cloud = None;
    let result = match token {
        Ok(token) => match DriveReader::new(token) {
            Ok(drive) => {
                let read = job.run(&drive, now_ms()).await;
                // Only for the Google Drive screen, so it neither fails a refresh nor holds it up for long.
                if read.is_ok() {
                    cloud = tokio::time::timeout(CLOUD_LIMIT, drive.cloud()).await.ok();
                }
                read
            }
            Err(e) => Err(ReadError::Provider(e)),
        },
        Err(why) => {
            sign_in = Some(why);
            Err(ReadError::Provider(ProviderError::Auth))
        }
    };
    let refused_by_drive = sign_in.is_none() && matches!(result, Err(ReadError::Provider(ProviderError::Auth)));
    // Google's screen left unanswered may mean the phone was put down: don't leave the vault open behind it.
    if sign_in.as_deref().is_some_and(|why| why.contains("didn't answer")) {
        vault.app().lock();
    }
    let moment = vault.moment();
    let finished = {
        let mut app = vault.app();
        let finished = app.finish_refresh(job, result, now_ms());
        if let (true, true, Some(account)) = (finished.is_ok(), first, account) {
            // The copy is already saved; without this, refreshes fall back to the address Google gives.
            let _ = app.note_account(account);
            *vault.connected() = None;
        }
        if let (true, Some(cloud)) = (finished.is_ok(), cloud) {
            // The new vault copy is already saved; without these details only that screen has less to say.
            let _ = app.note_cloud(cloud);
        }
        app.enforce(moment);
        finished
    };
    finished.map_err(|e| {
        let mut failure = Failure::from(e);
        // "Sign in again" says too little: say whether it was Android's sign-in or Google Drive that said no.
        if let Some(why) = sign_in {
            failure.message = sign_in_message(&why);
        } else if refused_by_drive && failure.code == "signIn" {
            failure.message = "Google signed you in, but Google Drive refused the request.".into();
        }
        failure
    })
}

/// How many sites are asked at the same time.
const ICONS_AT_ONCE: usize = 4;

fn shown(icons: notiq_core::icons::SiteIcons) -> std::collections::BTreeMap<String, String> {
    icons.into_iter().filter_map(|(host, icon)| icon.data.map(|d| (host, d))).collect()
}

/// The website icons already on the phone, by host.
#[tauri::command(async)]
fn vault_icons(vault: State<'_, Vault>) -> Result<std::collections::BTreeMap<String, String>, Failure> {
    Ok(shown(vault.current()?.site_icons()?))
}

/// Asks the sites of the vault's logins for their icons (only when the setting is on) and returns all there are. The
/// page names no host: they come from the vault. After a lock no further group is started; what is under way ends
/// within its few seconds and is thrown away.
#[tauri::command]
async fn vault_icons_fetch(vault: State<'_, Vault>) -> Result<std::collections::BTreeMap<String, String>, Failure> {
    let (hosts, since) = vault.current()?.icons_wanted(now_ms())?;
    for some in hosts.chunks(ICONS_AT_ONCE) {
        {
            let moment = vault.moment();
            let mut app = vault.app();
            // The idle time may be up although the timer hasn't looked yet.
            app.enforce(moment);
            if !app.still(since) || !app.settings().site_icons {
                break;
            }
        }
        let asked = some.iter().map(|host| async move { (host.clone(), notiq_core::icons::fetch(host).await) });
        let found = futures_util::future::join_all(asked).await;
        vault.app().keep_icons(found, since, now_ms())?;
    }
    Ok(shown(vault.current()?.site_icons()?))
}

#[tauri::command]
fn vault_accept_removed(ids: Vec<String>, vault: State<'_, Vault>) -> Result<(), Failure> {
    Ok(vault.app().accept_removed_devices(&ids)?)
}

/// "Disconnect Google Drive": removes this phone's copy, with it the account it came from, and fingerprint unlock.
/// Google Drive is not touched, and Google's permission isn't withdrawn (that could sign out the PCs too). A readable
/// copy takes the master password.
#[tauri::command]
async fn vault_remove_copy(password: Option<String>, app: AppHandle, vault: State<'_, Vault>) -> Result<(), Failure> {
    let password = password.map(Zeroizing::new);
    vault.app().remove_copy(password.as_ref().map(|p| p.as_str()), now_ms())?;
    *vault.connected() = None;
    clipboard::clear(&app).await;
    fingerprint::forget(&app).await;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(drive_auth::init())
        .plugin(clipboard::init())
        .plugin(device::init())
        .plugin(fingerprint::init())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            app.manage(Vault {
                inner: Mutex::new(VaultApp::new(dir)),
                started: Instant::now(),
                system_screen: AtomicBool::new(false),
                left_behind_it: AtomicBool::new(false),
                connected: Mutex::new(None),
                watching: AtomicBool::new(false),
            });
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let left = handle.clone();
                // Leaving the screen locks (unless turned off). The clipboard is left alone here: a copied value is
                // usually pasted in another app, and it is cleared after its own time.
                let watching = device::watch_background(&handle, move || left.state::<Vault>().left()).await;
                handle.state::<Vault>().watching.store(watching, Ordering::SeqCst);
                // The idle lock also applies when nothing asks for anything.
                loop {
                    tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                    let vault = handle.state::<Vault>();
                    let moment = vault.moment();
                    vault.app().enforce(moment);
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            vault_icons, vault_icons_fetch, vault_connect, vault_status, vault_unlock, vault_lock, vault_refresh, vault_accept_removed, vault_remove_copy,
            vault_health, vault_generate_copy, vault_open_site, vault_test_fill,
            vault_drive, vault_items, vault_detail, vault_reveal, vault_totp, vault_copy, vault_copy_totp,
            vault_settings, vault_set_settings, vault_touch, vault_fingerprint_enable, vault_fingerprint_disable,
            vault_fingerprint_unlock, vault_insets, vault_bars, vault_left,
            vault_autofill_settings,
            vault_background_settings
        ])
        .run(tauri::generate_context!())
        .expect("error while running Notiq");
}
