//! Notiq Vault for Android: a thin shell over `notiq-core`. The web view asks; the vault logic is all in the core.
//!
//! * The Google access token goes from Android straight into Rust. No command returns it to the web view.
//! * The list and an entry's detail come without secret values. A secret reaches the web view only when the user asks
//!   to see that one field. Copying goes from Rust to Android's clipboard and never through the web view.
//! * The vault lock is never held while waiting for Google or the network.

mod clipboard;
mod drive_auth;

use std::sync::{Mutex, MutexGuard};

use notiq_core::drive::DriveReader;
use notiq_core::session::{AppError, Status, Summary, VaultApp};
use notiq_core::vault_totp::TotpNow;
use notiq_core::view::{Detail, Item};
use notiq_core::sync::provider::ProviderError;
use notiq_core::sync::reader::ReadError;
use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use zeroize::Zeroizing;

struct Vault(Mutex<VaultApp>);

impl Vault {
    fn app(&self) -> MutexGuard<'_, VaultApp> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// For reading entries: what has passed its time goes first, so it is never served.
    fn current(&self) -> Result<MutexGuard<'_, VaultApp>, Failure> {
        let mut app = self.app();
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
            AppError::Busy => "busy",
            AppError::Interrupted => "interrupted",
            AppError::Damaged => "damaged",
            AppError::Read(ReadError::DeviceGone(_)) => "deviceGone",
            AppError::Read(ReadError::Provider(ProviderError::Auth)) => "signIn",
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
        let mut vault = vault.app();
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
    Ok(vault.app().unlock(&password, now_ms())?)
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
#[tauri::command(async)]
fn vault_reveal(id: String, key: String, vault: State<'_, Vault>) -> Result<String, Failure> {
    Ok(vault.current()?.value(&id, &key)?.to_string())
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
    let value = vault.current()?.value(&id, &key)?;
    clipboard::copy(&app, value).await.map_err(clipboard_failed)
}

#[tauri::command]
async fn vault_copy_totp(id: String, app: AppHandle, vault: State<'_, Vault>) -> Result<(), Failure> {
    let code = vault.current()?.totp(&id, now_ms())?.code;
    clipboard::copy(&app, Zeroizing::new(code)).await.map_err(clipboard_failed)
}

/// Downloads the vault from Google Drive. The first time it needs the master password.
#[tauri::command]
async fn vault_refresh(password: Option<String>, app: AppHandle, vault: State<'_, Vault>) -> Result<Summary, Failure> {
    let password = password.map(Zeroizing::new);
    let job = vault.app().begin_refresh(password, now_ms())?;
    // From here on every path must end in `finish_refresh`.
    let mut sign_in = None;
    let result = match drive_auth::token(&app).await {
        Ok(token) => match DriveReader::new(token) {
            Ok(drive) => job.run(&drive, now_ms()).await,
            Err(e) => Err(ReadError::Provider(e)),
        },
        Err(why) => {
            sign_in = Some(why);
            Err(ReadError::Provider(ProviderError::Auth))
        }
    };
    let refused_by_drive = sign_in.is_none() && matches!(result, Err(ReadError::Provider(ProviderError::Auth)));
    vault.app().finish_refresh(job, result, now_ms()).map_err(|e| {
        let mut failure = Failure::from(e);
        // "Sign in again" says too little: say whether it was Android's sign-in or Google Drive that said no.
        if let Some(why) = sign_in {
            failure.message = format!("{why}. Check that this Google account and this app are set up for sign-in.");
        } else if refused_by_drive && failure.code == "signIn" {
            failure.message = "Google signed you in, but Google Drive refused the request.".into();
        }
        failure
    })
}

#[tauri::command]
fn vault_accept_removed(ids: Vec<String>, vault: State<'_, Vault>) -> Result<(), Failure> {
    Ok(vault.app().accept_removed_devices(&ids)?)
}

/// Removes this phone's copy (after the user confirmed). Google Drive is not touched. A readable copy takes the
/// master password.
#[tauri::command(async)]
fn vault_remove_copy(password: Option<String>, vault: State<'_, Vault>) -> Result<(), Failure> {
    let password = password.map(Zeroizing::new);
    Ok(vault.app().remove_copy(password.as_ref().map(|p| p.as_str()), now_ms())?)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(drive_auth::init())
        .plugin(clipboard::init())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            app.manage(Vault(Mutex::new(VaultApp::new(dir))));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            vault_status, vault_unlock, vault_lock, vault_refresh, vault_accept_removed, vault_remove_copy,
            vault_items, vault_detail, vault_reveal, vault_totp, vault_copy, vault_copy_totp
        ])
        .run(tauri::generate_context!())
        .expect("error while running Notiq Vault");
}
