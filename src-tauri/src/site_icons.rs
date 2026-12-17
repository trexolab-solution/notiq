//! Website icons for the vault's logins (Settings → Vault, on unless turned off).
//!
//! How an icon is fetched and checked is in the file the phone app also uses (`mobile/core/src/icons.rs`). Here:
//!  * the sites come from the unlocked vault, never from a window;
//!  * what was fetched is sealed with the vault key, in the app-data folder of this PC only: it is not part of the
//!    synced vault, and the file doesn't say which sites there are;
//!  * it is on for the vault it was turned on with: removing the vault from this PC deletes it, and another vault
//!    starts with it off;
//!  * turning it off removes the file. A locked vault gives nothing and starts no request; the few already under way
//!    end within seconds and are thrown away.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use serde::Deserialize;
use tauri::{AppHandle, Manager, State, WebviewWindow};
use zeroize::Zeroizing;

#[allow(dead_code)]
#[path = "../../mobile/core/src/icons.rs"]
mod fetcher;

use crate::vault::{VaultState, ERR_LOCKED};
use crate::vault_core::{self as vc, VaultKey, VAULT_ID_LEN};
use fetcher::SiteIcons;

pub(crate) const FLAG_FILE: &str = "site-icons.on";
pub(crate) const CACHE_FILE: &str = "site-icons.nqp";
const KIND: &str = "nqj";
const AT_ONCE: usize = 4;
/// One run at a time, so no site is asked twice at once.
static FETCHING: AtomicBool = AtomicBool::new(false);
/// Held while the files are written or removed, so turning it off can't be overtaken by a write.
static FILES: Mutex<()> = Mutex::new(());

fn dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}

fn name_of(vault_id: &[u8; VAULT_ID_LEN]) -> String {
    vault_id.iter().map(|b| format!("{b:02x}")).collect()
}

/// On unless the user turned it off for this vault (the flag file then holds `off-<vault id>`).
fn enabled_in(dir: &std::path::Path, vault_id: &[u8; VAULT_ID_LEN]) -> bool {
    !std::fs::read_to_string(dir.join(FLAG_FILE)).is_ok_and(|v| v.trim() == off_mark(vault_id))
}

fn off_mark(vault_id: &[u8; VAULT_ID_LEN]) -> String {
    format!("off-{}", name_of(vault_id))
}

fn enabled(app: &AppHandle, vault_id: &[u8; VAULT_ID_LEN]) -> bool {
    dir(app).is_ok_and(|d| enabled_in(&d, vault_id))
}

/// Only the main window turns this on or off, or makes the app ask a site.
fn from_main(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == "main" { Ok(()) } else { Err("Not available here.".into()) }
}

fn read(path: &PathBuf, key: &VaultKey, vault_id: &[u8; VAULT_ID_LEN]) -> SiteIcons {
    std::fs::read(path)
        .ok()
        .and_then(|sealed| {
            let (kind, json) = vc::open(key, vault_id, &sealed).ok()?;
            (kind == KIND).then(|| serde_json::from_slice(&json).ok()).flatten()
        })
        .unwrap_or_default()
}

fn write(path: &PathBuf, key: &VaultKey, vault_id: &[u8; VAULT_ID_LEN], icons: &SiteIcons) -> Result<(), String> {
    let json = Zeroizing::new(serde_json::to_vec(icons).map_err(|e| e.to_string())?);
    let sealed = vc::seal(key, vault_id, KIND, &json).map_err(|e| e.to_string())?;
    crate::vault_fs::atomic_write(path, &sealed)
}

/// The host of a login entry's main website. Only the address is read out: nothing else of the entry is copied.
fn login_host(ext: &str, content: &str) -> Option<String> {
    #[derive(Deserialize)]
    struct Login {
        url: String,
    }
    if !ext.eq_ignore_ascii_case("login") {
        return None;
    }
    Some(fetcher::host_of(&serde_json::from_str::<Login>(content).ok()?.url))
}

fn known_hosts(state: &VaultState) -> Result<Vec<String>, String> {
    // `with_db`: should this read be what destroys an expired item, that change is still synced.
    state.with_db(|db, _, _, _| {
        // Not for items imported with a time limit: their addresses were chosen by someone else. (A share without a
        // limit leaves no mark, so its logins count as the user's own.)
        let hosts = db.entries.values().filter(|e| e.is_live() && !e.dir && e.expires_at.is_none()).filter_map(|e| login_host(&e.ext, &e.content));
        Ok((fetcher::known_hosts(hosts), false))
    })
}

fn shown(icons: SiteIcons) -> BTreeMap<String, String> {
    icons.into_iter().filter_map(|(host, icon)| icon.data.map(|d| (host, d))).collect()
}

#[tauri::command]
pub fn site_icons_enabled(app: AppHandle, state: State<'_, VaultState>) -> bool {
    match state.key_copy() {
        Some((_, vault_id)) => enabled(&app, &vault_id),
        None => dir(&app).is_ok_and(|d| !std::fs::read_to_string(d.join(FLAG_FILE)).is_ok_and(|v| v.trim().starts_with("off-"))),
    }
}

#[tauri::command]
pub fn site_icons_set(enabled: bool, window: WebviewWindow, app: AppHandle, state: State<'_, VaultState>) -> Result<(), String> {
    from_main(&window)?;
    let dir = dir(&app)?;
    let _files = FILES.lock().unwrap_or_else(|e| e.into_inner());
    let (_, vault_id) = state.key_copy().ok_or(ERR_LOCKED)?;
    if enabled {
        return match std::fs::remove_file(dir.join(FLAG_FILE)) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.to_string()),
        };
    }
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::fs::write(dir.join(FLAG_FILE), off_mark(&vault_id)).map_err(|e| e.to_string())?;
    for name in [CACHE_FILE] {
        match std::fs::remove_file(dir.join(name)) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.to_string()),
        }
    }
    Ok(())
}

/// The icons already on this PC, by host.
#[tauri::command(async)]
pub fn site_icons(app: AppHandle, state: State<'_, VaultState>) -> Result<BTreeMap<String, String>, String> {
    let (key, vault_id) = state.key_copy().ok_or(ERR_LOCKED)?;
    if !enabled(&app, &vault_id) {
        return Ok(BTreeMap::new());
    }
    let mut kept = read(&dir(&app)?.join(CACHE_FILE), &key, &vault_id);
    // Nothing of a login that is gone, whether or not the file has caught up.
    let known = known_hosts(&state)?;
    kept.retain(|host, _| known.binary_search(host).is_ok());
    Ok(shown(kept))
}

/// Asks the sites that are due and returns all icons there are. Stops when the vault locks or this is turned off.
#[tauri::command]
pub async fn site_icons_fetch(window: WebviewWindow, app: AppHandle, state: State<'_, VaultState>) -> Result<BTreeMap<String, String>, String> {
    from_main(&window)?;
    let (key, vault_id) = state.key_copy().ok_or(ERR_LOCKED)?;
    if !enabled(&app, &vault_id) {
        return Ok(BTreeMap::new());
    }
    let path = dir(&app)?.join(CACHE_FILE);
    if FETCHING.swap(true, Ordering::SeqCst) {
        return Ok(shown(read(&path, &key, &vault_id)));
    }
    let result = fetch_all(&app, &state, &path, &key, &vault_id).await;
    FETCHING.store(false, Ordering::SeqCst);
    result
}

async fn fetch_all(app: &AppHandle, state: &VaultState, path: &PathBuf, key: &VaultKey, vault_id: &[u8; VAULT_ID_LEN]) -> Result<BTreeMap<String, String>, String> {
    let now = crate::vault_db::now_ms;
    // Still unlocked, with the same vault, and still wanted.
    let still = || enabled(app, vault_id) && state.key_copy().is_some_and(|(k, id)| id == *vault_id && k[..] == key[..]);
    // Writes only while still wanted, and not while the files are being removed.
    let keep = |kept: &SiteIcons| -> Result<bool, String> {
        let _files = FILES.lock().unwrap_or_else(|e| e.into_inner());
        if !still() {
            return Ok(false);
        }
        write(path, key, vault_id, kept)?;
        Ok(true)
    };
    let known = known_hosts(state)?;
    let mut kept = read(path, key, vault_id);
    // Sites whose logins are gone are forgotten, also when no site is due.
    let before = kept.len();
    kept.retain(|host, _| known.binary_search(host).is_ok());
    if kept.len() != before && !keep(&kept)? {
        return Ok(BTreeMap::new());
    }
    for some in fetcher::wanted(&kept, known.clone(), now()).chunks(AT_ONCE) {
        if !still() {
            return Ok(BTreeMap::new());
        }
        let asked = some.iter().map(|host| async move { (host.clone(), fetcher::fetch(host).await) });
        let found = futures_util::future::join_all(asked).await;
        fetcher::merge(&mut kept, &known, found, now());
        if !keep(&kept)? {
            return Ok(BTreeMap::new());
        }
    }
    Ok(if still() { shown(kept) } else { BTreeMap::new() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_logins_website_is_taken_as_a_site() {
        assert_eq!(login_host("login", r#"{"url":"https://Mail.Example.com/inbox?x=1"}"#).as_deref(), Some("mail.example.com"));
        assert_eq!(login_host("ssh", r#"{"url":"https://example.com"}"#), None);
        assert_eq!(login_host("login", "not json"), None);
    }

    #[test]
    fn it_is_on_unless_turned_off_for_this_vault() {
        let dir = std::env::temp_dir().join(format!("nq-site-flag-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(enabled_in(&dir, &[3; VAULT_ID_LEN]), "on by default");
        std::fs::write(dir.join(FLAG_FILE), off_mark(&[3; VAULT_ID_LEN])).unwrap();
        assert!(!enabled_in(&dir, &[3; VAULT_ID_LEN]));
        assert!(enabled_in(&dir, &[4; VAULT_ID_LEN]));
        std::fs::remove_file(dir.join(FLAG_FILE)).unwrap();
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn the_file_is_sealed_with_the_vault_key_and_names_no_site() {
        let (key, id): (VaultKey, [u8; VAULT_ID_LEN]) = (Zeroizing::new([7; 32]), [1; VAULT_ID_LEN]);
        let path = std::env::temp_dir().join(format!("nq-site-icons-{}", std::process::id()));
        let mut icons = SiteIcons::new();
        fetcher::merge(&mut icons, &["marker.example.com".to_string()], vec![("marker.example.com".into(), Some("data:image/png;base64,AAAA".into()))], 1);
        write(&path, &key, &id, &icons).unwrap();
        assert!(!String::from_utf8_lossy(&std::fs::read(&path).unwrap()).contains("marker"));
        assert_eq!(read(&path, &key, &id), icons);
        let other: VaultKey = Zeroizing::new([8; 32]);
        assert!(read(&path, &other, &id).is_empty(), "another vault's key opens nothing");
        std::fs::remove_file(&path).ok();
    }
}
