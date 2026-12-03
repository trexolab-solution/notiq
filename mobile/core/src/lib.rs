//! Notiq's vault for the phone, **reading only**.
//!
//! The encryption, database, merge and sync-format code is not copied: these modules are the desktop's own files
//! (`src-tauri/src`), compiled a second time. What the desktop writes, this reads with the same code.
//!
//! Nothing here can change the synced vault: the store is a [`sync::reader::ReadStore`] (`list` and `get` only), and
//! the Google Drive client in [`drive`] never builds anything but a `GET`.

// The desktop uses far more of these files than a reader does.
#[allow(dead_code, unused_imports)]
#[path = "../../../src-tauri/src/vault_core.rs"]
pub mod vault_core;
#[allow(dead_code, unused_imports)]
#[path = "../../../src-tauri/src/vault_db.rs"]
pub mod vault_db;
#[allow(dead_code, unused_imports)]
#[path = "../../../src-tauri/src/vault_fs.rs"]
mod vault_fs;
#[allow(dead_code, unused_imports)]
#[path = "../../../src-tauri/src/vault_hlc.rs"]
pub mod vault_hlc;
#[allow(dead_code, unused_imports)]
#[path = "../../../src-tauri/src/vault_merge.rs"]
pub mod vault_merge;
#[allow(dead_code, unused_imports)]
#[path = "../../../src-tauri/src/vault_share_policy.rs"]
mod vault_share_policy;
#[allow(dead_code, unused_imports)]
#[path = "../../../src-tauri/src/vault_totp.rs"]
pub mod vault_totp;

// The two names those files know from the desktop app.
mod vault {
    pub(crate) use crate::vault_fs::atomic_write;
}
pub mod vault_share {
    pub use crate::vault_share_policy::SharePolicy;
}

pub mod drive;
pub mod icons;
pub mod session;
pub mod settings;
pub mod sync;
pub mod view;

use vault_fs::atomic_write as vault_fs_write;
