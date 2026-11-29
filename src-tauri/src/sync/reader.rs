//! Reading a synced vault without ever writing to the store: the phone app (`mobile/core` compiles this file).
//!
//! The store is only known as [`ReadStore`], which has `list` and `get` and nothing else, so no code here can change
//! what the other devices sync.
//!
//! Unlike the desktop, a reader has no vault of its own to merge into: what it returns *replaces* the copy it had.
//! So it is strict. If any device's copy can't be fetched or verified, or is older than one read before, the whole
//! read fails and the caller keeps its earlier copy. Merging only the good ones could bring deleted entries back or
//! show an old password as current. For the same reason it refuses
//!  * a device copy that was read before and is now missing (unless the user accepts that it was removed),
//!  * a copy much older than the newest one that would change what exists: the others may no longer remember deleting
//!    what it still shows as alive, because a desktop drops its deletion records after [`vdb::TOMBSTONE_KEEP_MS`].
//!    (A limit that stays: ages are the PCs' own clocks, and a deletion made long before it was first uploaded can be
//!    forgotten sooner than the ages show.)

use std::collections::BTreeMap;

use async_trait::async_trait;
use sha2::{Digest, Sha256};

use super::provider::{ProviderError, RemoteObject, StorageProvider};
use super::seal::{self, RemoteMeta, SealError, SyncKeys, META_NAME};
use crate::vault_core::{self as vc, VaultError, VaultKey, VaultMeta, VAULT_ID_LEN};
use crate::vault_db::{self as vdb, Db};
use crate::vault_merge;

/// The most device copies a vault is read from.
pub const MAX_DEVICES: usize = 50;
/// The most the device copies may weigh together, so what a phone has to hold stays bounded.
pub const MAX_TOTAL_BYTES: usize = 128 * 1024 * 1024;
/// The most a key file may ask of the phone for opening it (checked before anything in it is trusted). The desktop
/// uses 64 MiB, 3 passes, 1 lane.
pub const MAX_KDF_KIB: u32 = 256 * 1024;
pub const MAX_KDF_PASSES: u32 = 10;
pub const MAX_KDF_LANES: u32 = 4;
/// How far behind the newest copy another one may be. Deletion records last [`vdb::TOMBSTONE_KEEP_MS`], counted from
/// the deletion; the month in between is the margin.
pub const MAX_COPY_AGE_MS: u64 = vdb::TOMBSTONE_KEEP_MS - 30 * 24 * 60 * 60 * 1000;

/// A store that can only be read.
#[async_trait]
pub trait ReadStore: Send + Sync {
    async fn list(&self, prefix: &str) -> Result<Vec<RemoteObject>, ProviderError>;
    async fn get(&self, name: &str) -> Result<Vec<u8>, ProviderError>;
}

/// Any full provider can be read (the tests read the in-memory store the desktop's tests write).
#[async_trait]
impl<T: StorageProvider + ?Sized> ReadStore for T {
    async fn list(&self, prefix: &str) -> Result<Vec<RemoteObject>, ProviderError> {
        StorageProvider::list(self, prefix).await
    }
    async fn get(&self, name: &str) -> Result<Vec<u8>, ProviderError> {
        StorageProvider::get(self, name).await
    }
}

/// One object as it was read: its version, and a hash of it, so the same version can't come back different.
#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, Default, PartialEq, Eq)]
pub struct SeenCopy {
    pub generation: u64,
    pub hash: String,
}

impl SeenCopy {
    fn of(generation: u64, bytes: &[u8]) -> SeenCopy {
        SeenCopy { generation, hash: Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect() }
    }

    /// True when `now` may follow `self`: a later version, or exactly the same one.
    fn allows(&self, now: &SeenCopy) -> bool {
        now.generation > self.generation || *now == *self
    }
}

/// What the earlier successful reads saw. The caller keeps it **together with** its copy of the vault (written as one,
/// never one without the other, out of backups, and never replaced by an empty one while a copy exists).
#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, Default, PartialEq, Eq)]
pub struct Seen {
    /// Hex id of the vault this phone holds; `None` before the first read.
    pub vault_id: Option<String>,
    pub meta: SeenCopy,
    /// Per device.
    pub devices: BTreeMap<String, SeenCopy>,
    /// The latest time this phone has seen: a clock set back doesn't bring destroyed items back.
    pub seen_ms: u64,
}

impl Seen {
    /// The user accepts that these device copies were removed from the vault (on a PC). Everything else is kept.
    pub fn forget_devices(&mut self, ids: &[String]) {
        for id in ids {
            self.devices.remove(id);
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum ReadError {
    Provider(ProviderError),
    /// The store holds no synced vault.
    NoVault,
    /// There is a vault, but no device has put its entries there.
    NoData,
    WrongPassword,
    /// The store holds another vault than the one read before.
    OtherVault,
    /// The key file or a device copy is older than one read before, or the same version with other content.
    Older,
    /// Device copies read before are no longer there. Removing a device on a PC does this; so could a faulty store.
    /// Carries their ids, for [`Seen::forget_devices`] once the user has accepted it.
    DeviceGone(Vec<String>),
    /// This device's copy is far older than the newest one, and may show things deleted since. Carries its name.
    StaleDevice(String),
    /// Written by a newer Notiq than this reader knows.
    TooNew,
    /// The key file or a device copy couldn't be verified, or went missing while reading.
    Unverified(String),
}

impl std::fmt::Display for ReadError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ReadError::Provider(e) => write!(f, "{e}"),
            ReadError::NoVault => f.write_str("There is no synced vault in this Google Drive."),
            ReadError::NoData => f.write_str("The synced vault has no entries from any device yet."),
            ReadError::WrongPassword => f.write_str("Wrong master password."),
            ReadError::OtherVault => f.write_str("Google Drive now holds a different vault than the one on this phone."),
            ReadError::Older => f.write_str("Google Drive gave an older copy than the one read before. The copy on this phone was kept."),
            ReadError::DeviceGone(ids) => write!(f, "{} synced device(s) read before are no longer in Google Drive.", ids.len()),
            ReadError::StaleDevice(name) => write!(f, "The synced copy from {} is very old and would bring back items the newer copies no longer have. If you don't use that PC any more, remove it in Notiq on another PC (Settings, Vault, Sync, Devices). If you do, change something on it so it syncs.", if name.is_empty() { "an unnamed PC" } else { name }),
            ReadError::TooNew => f.write_str("This vault was saved by a newer Notiq. Update the phone app."),
            ReadError::Unverified(why) => write!(f, "A synced copy couldn't be verified, so nothing was changed ({why})."),
        }
    }
}

impl From<ProviderError> for ReadError {
    fn from(e: ProviderError) -> Self {
        ReadError::Provider(e)
    }
}

fn unverified(e: SealError) -> ReadError {
    ReadError::Unverified(e.to_string())
}

/// One PC's copy as it was read: what the PC calls itself, and when it wrote it (by that PC's clock).
#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DeviceCopy {
    pub name: String,
    pub written_ms: u64,
}

/// The longest device name that is kept.
const MAX_DEVICE_NAME: usize = 80;

#[derive(Debug)]
#[allow(dead_code)] // the phone uses every field; the desktop only runs this module's tests
pub struct ReadVault {
    /// The merged database, with what has expired or been purged already left out. Attachment data is not fetched.
    pub db: Db,
    pub key: VaultKey,
    pub vault_id: [u8; VAULT_ID_LEN],
    /// The vault's key file, to unlock the offline copy later.
    pub meta: VaultMeta,
    pub seen: Seen,
    /// The PCs whose copies were merged, the latest writer first.
    pub devices: Vec<DeviceCopy>,
}

/// What a merge shows as existing: every entry that isn't a deletion record, in one comparable form.
fn visible(db: &Db) -> Result<serde_json::Value, ReadError> {
    let normal = vault_merge::merge(db, db); // both sides of a comparison go through the same normalising
    let kept: BTreeMap<_, _> = normal.entries.iter().filter(|(_, e)| !e.deleted).collect();
    serde_json::to_value(kept).map_err(|_| ReadError::Unverified("a device copy couldn't be compared".into()))
}

fn merge_all<'a>(mut dbs: impl Iterator<Item = &'a Db>) -> Option<Db> {
    let first = dbs.next()?.clone();
    Some(dbs.fold(first, |acc, next| vault_merge::merge(&acc, next)))
}

/// Merges the copies (when written, by whom, what it holds), refusing one that is far older than the newest **and
/// changes what exists**. A desktop only uploads when it has something new, so an old copy is normal; it is a danger
/// only when it brings back what the newer copies no longer remember deleting.
fn combine_checked(copies: Vec<(u64, String, Db)>) -> Result<Db, ReadError> {
    let newest = copies.iter().map(|c| c.0).max().unwrap_or(0);
    let old = |at: u64| newest - at > MAX_COPY_AGE_MS;
    let all = merge_all(copies.iter().map(|c| &c.2)).ok_or(ReadError::NoData)?;
    if !copies.iter().any(|c| old(c.0)) {
        return Ok(all);
    }
    // The newest copy is never old, so there is always something recent to compare with.
    let recent = merge_all(copies.iter().filter(|c| !old(c.0)).map(|c| &c.2)).ok_or(ReadError::NoData)?;
    let expected = visible(&recent)?;
    if visible(&all)? == expected {
        return Ok(all);
    }
    for (_, name, db) in copies.iter().filter(|c| old(c.0)) {
        if visible(&vault_merge::merge(&recent, db))? != expected {
            return Err(ReadError::StaleDevice(name.clone()));
        }
    }
    Err(ReadError::StaleDevice(String::new()))
}

/// How the synced vault is opened: with the master password, or with the key an unlocked app already holds (a password
/// changed on a PC keeps the vault key, so no password has to be asked then).
pub enum Opener<'a> {
    Password(&'a str),
    Key(&'a VaultKey),
}

/// Downloads and merges every device's copy of the vault in `store`, opening it with the master password.
pub async fn read_vault(store: &dyn ReadStore, password: &str, seen: &Seen, now_ms: u64) -> Result<ReadVault, ReadError> {
    read_vault_with(store, Opener::Password(password), seen, now_ms).await
}

pub async fn read_vault_with(store: &dyn ReadStore, opener: Opener<'_>, seen: &Seen, now_ms: u64) -> Result<ReadVault, ReadError> {
    let listing = store.list("").await?;
    if !listing.iter().any(|o| o.name == META_NAME) {
        return Err(ReadError::NoVault);
    }
    let remote = RemoteMeta::parse(&store.get(META_NAME).await?).map_err(unverified)?;
    let vault_id = remote.vault_id().ok_or_else(|| ReadError::Unverified("vault id".into()))?;
    let id_hex = seal::vault_id_hex(&vault_id);
    if seen.vault_id.as_deref().is_some_and(|known| known != id_hex) {
        return Err(ReadError::OtherVault);
    }
    // Nothing in the key file is trusted yet, so what it asks of the phone is bounded first.
    let kdf = remote.meta.kdf;
    if kdf.m_kib > MAX_KDF_KIB || kdf.t > MAX_KDF_PASSES || kdf.p > MAX_KDF_LANES {
        return Err(ReadError::Unverified("the key file asks for more than a phone should do".into()));
    }
    let key = match opener {
        Opener::Password(password) => vc::unlock_with_password(&remote.meta, password).map_err(|e| match e {
            VaultError::WrongPassword => ReadError::WrongPassword,
            other => ReadError::Unverified(other.to_string()),
        })?,
        // `verify` below refuses a key file this key didn't authenticate.
        Opener::Key(key) => key.clone(),
    };
    let keys = SyncKeys::derive(&key, &vault_id);
    remote.verify(&keys).map_err(unverified)?;
    let meta_seen = SeenCopy::of(remote.generation, remote.meta.to_json().as_bytes());
    if seen.vault_id.is_some() && !seen.meta.allows(&meta_seen) {
        return Err(ReadError::Older);
    }

    let devices: BTreeMap<String, String> = listing
        .iter()
        .filter_map(|o| seal::device_from_object(&o.name).map(|id| (id.to_string(), o.name.clone())))
        .collect();
    let gone: Vec<String> = seen.devices.keys().filter(|id| !devices.contains_key(*id)).cloned().collect();
    if !gone.is_empty() {
        return Err(ReadError::DeviceGone(gone));
    }
    if devices.is_empty() {
        return Err(ReadError::NoData);
    }
    if devices.len() > MAX_DEVICES {
        return Err(ReadError::Unverified("too many device copies".into()));
    }

    let mut next = Seen { vault_id: Some(id_hex), meta: meta_seen, devices: BTreeMap::new(), seen_ms: seen.seen_ms };
    let mut total = 0usize;
    let mut copies: Vec<(u64, String, Db)> = Vec::new(); // when each was written, by whom, and what it holds
    let mut listed: Vec<DeviceCopy> = Vec::new();
    for (device, name) in &devices {
        let data = match store.get(name).await {
            Ok(d) => d,
            Err(ProviderError::NotFound) => return Err(ReadError::Unverified("a device copy disappeared while reading".into())),
            Err(e) => return Err(e.into()),
        };
        total = total.saturating_add(data.len());
        if total > MAX_TOTAL_BYTES {
            return Err(ReadError::Unverified("the device copies are too large for a phone".into()));
        }
        let snap = seal::open_snapshot(&keys, device, &data).map_err(unverified)?;
        // `loaded_v` is the version the copy was written with: a newer one may hold rules this reader would drop.
        if snap.db.loaded_v > vdb::DB_VERSION {
            return Err(ReadError::TooNew);
        }
        let copy = SeenCopy::of(snap.generation, &data);
        if seen.devices.get(device).is_some_and(|before| !before.allows(&copy)) {
            return Err(ReadError::Older);
        }
        next.devices.insert(device.clone(), copy);
        listed.push(DeviceCopy { name: snap.device_name.trim().chars().take(MAX_DEVICE_NAME).collect(), written_ms: snap.written_at_ms });
        copies.push((snap.written_at_ms, snap.device_name.trim().to_string(), snap.db));
    }
    let mut db = combine_checked(copies)?;
    db.loaded_v = vdb::DB_VERSION;
    // As the desktop does when it loads its database: time only moves forward, old recycle-bin items go, and imported
    // items past their time are destroyed.
    db.observe_time(seen.seen_ms.max(now_ms));
    let now = db.effective_now(now_ms);
    db.purge_expired(now);
    db.sweep_expired(now);
    next.seen_ms = db.seen_ms;
    listed.sort_by(|a, b| b.written_ms.cmp(&a.written_ms).then_with(|| a.name.cmp(&b.name)));
    Ok(ReadVault { db, key, vault_id, meta: remote.meta, seen: next, devices: listed })
}
