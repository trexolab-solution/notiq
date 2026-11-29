//! The phone's read-only reader (`sync::reader`) against stores written by the real sync engine.

use super::super::reader::{read_vault, ReadError, Seen, MAX_COPY_AGE_MS, MAX_DEVICES, MAX_KDF_KIB};
use super::*;

fn read(p: &InMemoryProvider, password: &str, seen: &Seen) -> Result<super::super::reader::ReadVault, ReadError> {
    block_on(read_vault(p, password, seen, crate::vault_db::now_ms()))
}

fn json(db: &Db) -> serde_json::Value {
    serde_json::to_value(&seal::strip_attachment_data(db).entries).unwrap()
}

/// Two PCs that added, edited, renamed and deleted things, so their copies differ.
fn busy_store() -> (InMemoryProvider, Device, Device) {
    let p = InMemoryProvider::new();
    let mut a = Device::create(A, "A");
    a.put("keep.nqv", "from a");
    a.put("old-name.nqv", "renamed later");
    a.put("gone.nqv", "to be deleted");
    a.put("binned.nqv", "to the recycle bin");
    ok(a.sync(&p));
    let mut b = join(&p, B, "B", PW).unwrap();
    b.put("from-b.nqv", "from b");
    b.edit(|db| db.put("keep.nqv", "md", "edited on b").unwrap());
    ok(b.sync(&p));
    ok(a.sync(&p));
    a.edit(|db| {
        db.rename("old-name.nqv", "new-name.nqv").unwrap();
        db.delete("gone.nqv").unwrap();
        db.trash("binned.nqv").unwrap();
    });
    ok(a.sync(&p)); // b hasn't synced since: its copy in the store still has the old state
    (p, a, b)
}

#[test]
fn reads_the_same_vault_the_desktop_would_download() {
    let (p, a, _b) = busy_store();
    let got = read(&p, PW, &Seen::default()).unwrap();

    let key = a.v.key.clone();
    let ctx = Ctx::new(&p, &key, &a.v.vault_id, D, "fresh PC", crate::vault_db::now_ms());
    let desktop = block_on(download_vault(&ctx, &mut SyncState::default(), &mut vec![])).unwrap();

    assert_eq!(json(&got.db), json(&desktop));
    assert_eq!(got.db.get("keep.nqv").unwrap().content, "edited on b");
    assert_eq!(got.db.get("new-name.nqv").unwrap().content, "renamed later");
    for gone in ["gone.nqv", "old-name.nqv", "binned.nqv"] {
        assert!(got.db.get(gone).is_none(), "{gone} came back");
    }
    assert_eq!(got.vault_id, a.v.vault_id);
    assert_eq!(got.seen.devices.len(), 2);
    assert!(got.seen.meta.generation >= 1);
}

#[test]
fn reading_never_writes_to_the_store() {
    let (p, _a, _b) = busy_store();
    p.reset_calls();
    let first = read(&p, PW, &Seen::default()).unwrap();
    read(&p, PW, &first.seen).unwrap(); // reading again with what was seen is fine
    let _ = read(&p, "not the password at all", &first.seen);
    assert_eq!((p.calls().put, p.calls().delete), (0, 0));
}

#[test]
fn a_wrong_password_and_an_empty_store_are_refused() {
    let (p, _a, _b) = busy_store();
    assert_eq!(read(&p, "not the password at all", &Seen::default()).err(), Some(ReadError::WrongPassword));
    assert_eq!(read(&InMemoryProvider::new(), PW, &Seen::default()).err(), Some(ReadError::NoVault));
    for dev in [A, B] {
        block_on(p.delete(&seal::device_object(dev))).unwrap();
    }
    assert_eq!(read(&p, PW, &Seen::default()).err(), Some(ReadError::NoData));
}

#[test]
fn one_damaged_copy_fails_the_whole_read() {
    let (p, _a, _b) = busy_store();
    let mut bytes = p.raw(&seal::device_object(B)).unwrap();
    let last = bytes.len() - 1;
    bytes[last] ^= 1;
    block_on(p.put(&seal::device_object(B), &bytes)).unwrap();
    assert!(matches!(read(&p, PW, &Seen::default()), Err(ReadError::Unverified(_))));
}

#[test]
fn a_copy_filed_under_another_device_is_refused() {
    let (p, _a, _b) = busy_store();
    let a_copy = p.raw(&seal::device_object(A)).unwrap();
    block_on(p.put(&seal::device_object(C), &a_copy)).unwrap();
    assert!(matches!(read(&p, PW, &Seen::default()), Err(ReadError::Unverified(_))));
}

#[test]
fn a_tampered_key_file_is_refused() {
    let (p, _a, _b) = busy_store();
    let mut bytes = p.raw(META_NAME).unwrap();
    let last = bytes.len() - 1;
    bytes[last] ^= 1;
    block_on(p.put(META_NAME, &bytes)).unwrap();
    assert!(matches!(read(&p, PW, &Seen::default()), Err(ReadError::Unverified(_))));
}

#[test]
fn an_older_device_copy_or_key_file_never_replaces_a_newer_read() {
    let (p, mut a, _b) = busy_store();
    let old_copy = p.raw(&seal::device_object(A)).unwrap();
    a.put("newer.nqv", "newer");
    ok(a.sync(&p));
    let newest = read(&p, PW, &Seen::default()).unwrap();
    block_on(p.put(&seal::device_object(A), &old_copy)).unwrap(); // the store goes back in time
    assert_eq!(read(&p, PW, &newest.seen).err(), Some(ReadError::Older));

    let (p, _a, _b) = busy_store();
    let mut seen = read(&p, PW, &Seen::default()).unwrap().seen;
    seen.meta.generation += 1;
    assert_eq!(read(&p, PW, &seen).err(), Some(ReadError::Older));
}

#[test]
fn another_vault_in_the_store_is_refused() {
    let (p, _a, _b) = busy_store();
    let seen = read(&p, PW, &Seen::default()).unwrap().seen;
    let other = InMemoryProvider::new();
    let mut x = Device::create(C, "someone else");
    x.put("x.nqv", "x");
    ok(x.sync(&other));
    assert_eq!(read(&other, PW, &seen).err(), Some(ReadError::OtherVault));
}

#[test]
fn a_flood_of_device_copies_is_refused() {
    let (p, _a, _b) = busy_store();
    let copy = p.raw(&seal::device_object(A)).unwrap();
    for i in 0..MAX_DEVICES {
        block_on(p.put(&seal::device_object(&format!("{i:032x}")), &copy)).unwrap();
    }
    assert!(matches!(read(&p, PW, &Seen::default()), Err(ReadError::Unverified(_))));
}

/// Re-seals device `id`'s copy after `change`, as only someone holding the vault key (a real PC) could.
fn reseal(p: &InMemoryProvider, d: &Device, id: &str, change: impl FnOnce(&mut seal::Snapshot)) {
    let keys = SyncKeys::derive(&d.v.key, &d.v.vault_id);
    let name = seal::device_object(id);
    let mut snap = seal::open_snapshot(&keys, id, &p.raw(&name).unwrap()).unwrap();
    change(&mut snap);
    let bytes = seal::seal_snapshot(&keys, &snap).unwrap();
    block_on(p.put(&name, &bytes)).unwrap();
}

#[test]
fn a_device_copy_that_goes_missing_stops_the_read_until_the_user_accepts_it() {
    let (p, _a, _b) = busy_store();
    let first = read(&p, PW, &Seen::default()).unwrap();
    // Without A's copy only B's old one is left, where the deleted entry is still alive.
    block_on(p.delete(&seal::device_object(A))).unwrap();
    assert_eq!(read(&p, PW, &first.seen).err(), Some(ReadError::DeviceGone(vec![A.to_string()])));

    let mut accepted = first.seen.clone();
    accepted.forget_devices(&[A.to_string()]);
    assert_eq!(accepted.devices.get(B), first.seen.devices.get(B), "the other floors stay");
    assert_eq!(accepted.meta, first.seen.meta);
    assert!(read(&p, PW, &accepted).is_ok());
}

/// Gives A's copy the time `newest` and B's a time further back than a copy may be.
fn age_b(p: &InMemoryProvider, a: &Device) {
    let newest = crate::vault_db::now_ms();
    reseal(p, a, A, |s| s.written_at_ms = newest);
    reseal(p, a, B, |s| {
        s.written_at_ms = newest - MAX_COPY_AGE_MS - 1;
        s.device_name = "Old laptop".into();
    });
}

#[test]
fn an_old_copy_that_changes_nothing_is_fine() {
    // A desktop only uploads when it has something new. B still shows what A deleted, but A remembers deleting it.
    let (p, a, _b) = busy_store();
    age_b(&p, &a);
    let got = read(&p, PW, &Seen::default()).unwrap();
    assert!(got.db.get("gone.nqv").is_none());
    assert_eq!(got.db.get("keep.nqv").unwrap().content, "edited on b");
}

#[test]
fn an_old_copy_that_brings_a_deleted_entry_back_is_refused() {
    let (p, a, _b) = busy_store();
    age_b(&p, &a);
    // As a desktop does after 180 days: A's copy no longer holds its deletion records.
    reseal(&p, &a, A, |s| s.db.entries.retain(|_, e| !e.deleted));
    assert_eq!(read(&p, PW, &Seen::default()).err(), Some(ReadError::StaleDevice("Old laptop".into())));
    assert!(MAX_COPY_AGE_MS < crate::vault_db::TOMBSTONE_KEEP_MS);
}

#[test]
fn an_old_copy_with_an_entry_nobody_else_has_is_refused() {
    let (p, a, _b) = busy_store();
    age_b(&p, &a);
    reseal(&p, &a, B, |s| s.db.put("only-on-the-old-one.nqv", "md", "x").unwrap());
    assert!(matches!(read(&p, PW, &Seen::default()), Err(ReadError::StaleDevice(_))));
}

#[test]
fn the_same_version_with_other_content_is_refused() {
    let (p, a, _b) = busy_store();
    let first = read(&p, PW, &Seen::default()).unwrap();
    reseal(&p, &a, A, |s| s.device_name = "same generation, other bytes".into());
    assert_eq!(read(&p, PW, &first.seen).err(), Some(ReadError::Older));
}

#[test]
fn a_copy_from_a_newer_notiq_is_refused() {
    let (p, a, _b) = busy_store();
    reseal(&p, &a, A, |s| s.db.v = crate::vault_db::DB_VERSION + 1);
    assert_eq!(read(&p, PW, &Seen::default()).err(), Some(ReadError::TooNew));
}

#[test]
fn the_latest_time_seen_is_remembered_so_a_clock_set_back_changes_nothing() {
    let (p, _a, _b) = busy_store();
    let later = crate::vault_db::now_ms() + 1_000_000;
    let first = block_on(read_vault(&p, PW, &Seen::default(), later)).unwrap();
    assert!(first.seen.seen_ms >= later);
    let again = block_on(read_vault(&p, PW, &first.seen, 1_000)).unwrap(); // the phone's clock went back
    assert!(again.seen.seen_ms >= later);
    assert!(again.db.effective_now(1_000) >= later);
}

#[test]
fn a_key_file_that_asks_too_much_of_the_phone_is_refused_before_any_work() {
    let (p, a, _b) = busy_store();
    let keys = SyncKeys::derive(&a.v.key, &a.v.vault_id);
    let mut meta = a.v.meta.lock().unwrap().clone();
    meta.kdf.m_kib = MAX_KDF_KIB + 1;
    block_on(p.put(META_NAME, &seal::seal_meta(&keys, &meta, 9))).unwrap();
    assert!(matches!(read(&p, PW, &Seen::default()), Err(ReadError::Unverified(_))));
}
