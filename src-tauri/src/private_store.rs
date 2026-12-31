//! Device-local records. Never write decrypted paths, revisions or session details to disk.
use crate::{vault::VaultState, vault_core, vault_fs};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager, State};

fn update<T: Serialize + for<'a> Deserialize<'a> + Default, R>(
    app: &AppHandle,
    vault: &VaultState,
    scope: &[u8],
    change: impl FnOnce(&mut T) -> Result<(R, bool), String>,
) -> Result<R, String> {
    let base = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("private-v1");
    vault.with_db(|_, _, key, id| Ok((record(&base, key, id, scope, change)?, false)))
}

fn record<T: Serialize + for<'a> Deserialize<'a> + Default, R>(
    base: &std::path::Path,
    key: &vault_core::VaultKey,
    id: &[u8],
    scope: &[u8],
    change: impl FnOnce(&mut T) -> Result<(R, bool), String>,
) -> Result<R, String> {
    let aad = Sha256::new()
        .chain_update(b"notiq/private/v1")
        .chain_update(id)
        .chain_update(scope)
        .finalize();
    let path = base.join(format!("{:x}", aad));
    let mut value = match std::fs::read(&path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => T::default(),
        Err(e) => return Err(e.to_string()),
        Ok(bytes) => {
            let plain = vault_core::open_aad(key, &aad, &bytes)
                .map_err(|_| "Cannot unlock this local record.")?;
            serde_json::from_slice(&plain).map_err(|_| "Invalid local record.")?
        }
    };
    let (result, dirty) = change(&mut value)?;
    if dirty {
        let plain = zeroize::Zeroizing::new(serde_json::to_vec(&value).map_err(|e| e.to_string())?);
        let sealed = vault_core::seal_aad(key, &aad, &plain)
            .map_err(|_| "Cannot encrypt this local record.")?;
        vault_fs::atomic_write(&path, &sealed)?;
    }
    Ok(result)
}

#[derive(Serialize, Deserialize, Clone)]
pub(crate) struct Revision {
    at: u64,
    text: String,
}

pub(crate) fn history(
    app: &AppHandle,
    vault: &VaultState,
    server: &str,
    path: &str,
    keep: Option<usize>,
    days: Option<u32>,
    content: Option<&[u8]>,
) -> Result<Vec<Revision>, String> {
    let scope = serde_json::to_vec(&("history", server, path)).unwrap();
    update(app, vault, &scope, |items| {
        revisions(items, keep, days, content)
    })
}

fn revisions(
    items: &mut Vec<Revision>,
    keep: Option<usize>,
    days: Option<u32>,
    content: Option<&[u8]>,
) -> Result<(Vec<Revision>, bool), String> {
    let before = items.len();
    if let Some(days) = days.filter(|d| *d > 0) {
        if ![7, 30, 90].contains(&days) {
            return Err("Invalid retention period.".into());
        }
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        items.retain(|item| now.saturating_sub(item.at) < u64::from(days) * 86_400_000);
    }
    if let Some(n) = keep {
        if n > 20 {
            return Err("Keep at most 20 revisions.".into());
        }
        if let Some(bytes) = content {
            let text = std::str::from_utf8(bytes).map_err(|_| "Cannot back up binary data.")?;
            if n > 0 && items.first().is_none_or(|r| r.text != text) {
                let at = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_millis() as u64;
                items.insert(
                    0,
                    Revision {
                        at,
                        text: text.to_owned(),
                    },
                );
            }
        }
        items.truncate(n);
    }
    Ok((
        if content.is_none() {
            items.clone()
        } else {
            vec![]
        },
        before != items.len() || (keep.is_some() && content.is_some()),
    ))
}

#[tauri::command]
pub fn private_workspace(
    app: AppHandle,
    vault: State<'_, VaultState>,
    window: tauri::WebviewWindow,
    value: Option<String>,
) -> Result<String, String> {
    if window.label() != "main" || value.as_ref().is_some_and(|s| s.len() > 262144) {
        return Err("Invalid workspace.".into());
    }
    update(&app, &vault, b"workspace", |saved: &mut String| {
        let changed = value.is_some();
        if let Some(next) = value {
            *saved = next;
        }
        Ok((saved.clone(), changed))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expires_old_revisions_on_read() {
        let mut items = vec![Revision {
            at: 0,
            text: "old".into(),
        }];
        let (visible, changed) = revisions(&mut items, None, Some(7), None).unwrap();
        assert!(changed && visible.is_empty() && items.is_empty());
    }

    #[test]
    fn encrypted_versions_are_bounded_scoped_and_authenticated() {
        let dir =
            std::env::temp_dir().join(format!("notiq-versions-{:032x}", rand::random::<u128>()));
        let key = vault_core::VaultKey::new([9; 32]);
        let load = |scope: &[u8]| {
            record(&dir, &key, b"vault", scope, |items| {
                revisions(items, None, None, None)
            })
        };
        for content in ["first", "second", "private-example", "private-example"] {
            record(&dir, &key, b"vault", b"one", |items| {
                revisions(items, Some(2), None, Some(content.as_bytes()))
            })
            .unwrap();
        }
        let rows = load(b"one").unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].text, "private-example");
        assert_eq!(rows[1].text, "second");
        assert!(load(b"two").unwrap().is_empty());
        let file = std::fs::read_dir(&dir)
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        let mut bytes = std::fs::read(&file).unwrap();
        assert!(!String::from_utf8_lossy(&bytes).contains("private-example"));
        bytes[0] ^= 1;
        std::fs::write(&file, bytes).unwrap();
        assert!(load(b"one").is_err());
        std::fs::remove_file(file).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }
}
