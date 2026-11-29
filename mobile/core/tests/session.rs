//! The phone's copy and lock state, against stores built with the desktop's own sealing code.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use async_trait::async_trait;
use notiq_core::session::{AppError, VaultApp};
use notiq_core::sync::provider::{ProviderError, RemoteObject};
use notiq_core::sync::reader::{ReadError, ReadStore};
use notiq_core::sync::seal::{self, SyncKeys, META_NAME};
use notiq_core::vault_core::{self as vc, KdfParams, VaultKey, VaultMeta};
use notiq_core::vault_db::{now_ms, Db};
use zeroize::Zeroizing;

const A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const FAST: KdfParams = KdfParams { m_kib: 64, t: 1, p: 1 };
/// A value that must never be readable in a file on the phone.
const MARKER: &str = "PLAINTEXT-MARKER-91f3";

/// A password made up for one test run.
fn password() -> String {
    use rand::{distributions::Alphanumeric, Rng};
    rand::thread_rng().sample_iter(&Alphanumeric).take(24).map(char::from).collect()
}

#[derive(Default)]
struct Mem(Mutex<BTreeMap<String, Vec<u8>>>);

impl Mem {
    fn set(&self, name: &str, data: Vec<u8>) {
        self.0.lock().unwrap().insert(name.into(), data);
    }
    fn remove(&self, name: &str) {
        self.0.lock().unwrap().remove(name);
    }
}

#[async_trait]
impl ReadStore for Mem {
    async fn list(&self, prefix: &str) -> Result<Vec<RemoteObject>, ProviderError> {
        Ok(self.0.lock().unwrap().iter().filter(|(n, _)| n.starts_with(prefix))
            .map(|(n, d)| RemoteObject { name: n.clone(), size: d.len() as u64, revision: "r".into(), modified_ms: None })
            .collect())
    }
    async fn get(&self, name: &str) -> Result<Vec<u8>, ProviderError> {
        self.0.lock().unwrap().get(name).cloned().ok_or(ProviderError::NotFound)
    }
}

/// A synced vault as a PC would leave it in the store.
struct Pc {
    store: Mem,
    password: String,
    meta: VaultMeta,
    key: VaultKey,
    generation: u64,
}

impl Pc {
    fn new() -> Pc {
        let password = password();
        let (meta, key, _) = vc::create_vault(&password, FAST).unwrap();
        let pc = Pc { store: Mem::default(), password, meta, key, generation: 0 };
        pc.write_meta(1);
        pc
    }

    fn keys(&self) -> SyncKeys {
        SyncKeys::derive(&self.key, &self.meta.vault_id_bytes().unwrap())
    }

    fn write_meta(&self, generation: u64) {
        self.store.set(META_NAME, seal::seal_meta(&self.keys(), &self.meta, generation));
    }

    /// Device `id` uploads a copy holding `notes`.
    fn upload(&mut self, id: &str, notes: &[(&str, &str)]) {
        self.generation += 1;
        let mut db = Db::new();
        db.device = id.into();
        for (path, text) in notes {
            db.put(path, "md", text).unwrap();
        }
        let snap = seal::new_snapshot(id, "PC", now_ms(), self.generation, db);
        self.store.set(&seal::device_object(id), seal::seal_snapshot(&self.keys(), &snap).unwrap());
    }
}

fn dir() -> PathBuf {
    static N: AtomicU64 = AtomicU64::new(0);
    let d = std::env::temp_dir().join(format!("nq-phone-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

async fn refresh(app: &mut VaultApp, pc: &Pc, password: Option<&str>) -> Result<usize, AppError> {
    let job = app.begin_refresh(password.map(|p| Zeroizing::new(p.to_string())), now_ms())?;
    let result = job.run(&pc.store, now_ms()).await;
    app.finish_refresh(job, result, now_ms()).map(|s| s.entries)
}

/// A phone that has downloaded a vault of two notes.
async fn set_up() -> (Pc, PathBuf, VaultApp) {
    let mut pc = Pc::new();
    pc.upload(A, &[("one.nqv", MARKER), ("two.nqv", "second")]);
    let d = dir();
    let mut app = VaultApp::new(d.clone());
    assert_eq!(refresh(&mut app, &pc, Some(&pc.password)).await, Ok(2));
    (pc, d, app)
}

fn copy_bytes(d: &std::path::Path) -> Vec<u8> {
    std::fs::read(d.join("vault-copy.nqp")).unwrap()
}

#[tokio::test]
async fn the_first_download_needs_the_password_and_leaves_nothing_readable_on_the_phone() {
    let mut pc = Pc::new();
    pc.upload(A, &[("one.nqv", MARKER)]);
    let d = dir();
    let mut app = VaultApp::new(d.clone());
    assert_eq!(refresh(&mut app, &pc, None).await, Err(AppError::PasswordNeeded));
    assert_eq!(refresh(&mut app, &pc, Some("")).await, Err(AppError::PasswordNeeded));
    assert_eq!(refresh(&mut app, &pc, Some("not the password at all")).await, Err(AppError::WrongPassword));
    assert!(!app.has_copy());
    assert_eq!(refresh(&mut app, &pc, Some(&pc.password)).await, Ok(1));
    for entry in std::fs::read_dir(&d).unwrap() {
        let bytes = std::fs::read(entry.unwrap().path()).unwrap();
        let text = String::from_utf8_lossy(&bytes);
        for hidden in [MARKER, pc.password.as_str(), "one.nqv"] {
            assert!(!text.contains(hidden), "{hidden} is readable on the phone");
        }
    }
}

#[tokio::test]
async fn a_locked_app_gives_nothing_and_does_not_refresh() {
    let (pc, d, mut app) = set_up().await;
    app.lock();
    assert_eq!(app.summary(), Err(AppError::Locked));
    assert_eq!(app.status(now_ms()).summary, None);
    assert_eq!(refresh(&mut app, &pc, Some(&pc.password)).await, Err(AppError::Locked));
    assert_eq!(app.accept_removed_devices(&[A.into()]), Err(AppError::Locked));
    // …also in a freshly started app.
    let mut again = VaultApp::new(d);
    assert_eq!(again.summary(), Err(AppError::Locked));
    assert_eq!(refresh(&mut again, &pc, Some(&pc.password)).await, Err(AppError::Locked));
}

#[tokio::test]
async fn the_copy_opens_offline_with_the_master_password_only() {
    let (pc, d, _app) = set_up().await;
    let mut app = VaultApp::new(d);
    assert_eq!(app.unlock("not the password at all", now_ms()), Err(AppError::WrongPassword));
    assert_eq!(app.summary(), Err(AppError::Locked));
    assert_eq!(app.unlock(&pc.password, now_ms()).unwrap().entries, 2);
}

#[tokio::test]
async fn wrong_passwords_make_you_wait_even_after_a_restart_or_a_clock_set_back() {
    let (pc, d, _app) = set_up().await;
    let now = now_ms();
    let mut app = VaultApp::new(d.clone());
    let mut waited = false;
    for _ in 0..12 {
        match app.unlock("not the password at all", now) {
            Err(AppError::WrongPassword) => {}
            Err(AppError::Wait(s)) => {
                assert!(s > 0);
                waited = true;
                break;
            }
            other => panic!("{other:?}"),
        }
    }
    assert!(waited);
    let mut restarted = VaultApp::new(d.clone());
    assert!(matches!(restarted.unlock(&pc.password, now), Err(AppError::Wait(_))), "even the right one waits");
    assert!(matches!(restarted.unlock(&pc.password, 1_000), Err(AppError::Wait(_))), "a clock set back skips nothing");
    assert_eq!(restarted.unlock(&pc.password, now + 3_600_000).unwrap().entries, 2);
    assert_eq!(restarted.status(now).wait_s, 0, "the right password clears the count");

    std::fs::write(d.join("unlock-attempts.json"), b"garbage").unwrap();
    assert!(VaultApp::new(d).status(1_000).wait_s > 0, "a damaged count is not a clean one");
}

#[tokio::test]
async fn a_refresh_that_fails_changes_nothing() {
    let (mut pc, d, mut app) = set_up().await;
    let before = copy_bytes(&d);
    pc.upload(A, &[("one.nqv", "newer")]);
    let mut broken = pc.store.0.lock().unwrap().get(&seal::device_object(A)).unwrap().clone();
    let last = broken.len() - 1;
    broken[last] ^= 1;
    pc.store.set(&seal::device_object(A), broken);
    assert!(matches!(refresh(&mut app, &pc, None).await, Err(AppError::Read(ReadError::Unverified(_)))));
    assert_eq!(copy_bytes(&d), before);
    assert_eq!(app.summary().unwrap().entries, 2);
    // A failure leaves the app free to refresh again.
    pc.upload(A, &[("one.nqv", "newer")]);
    assert_eq!(refresh(&mut app, &pc, None).await, Ok(1));
    assert_ne!(copy_bytes(&d), before);
}

#[tokio::test]
async fn one_refresh_at_a_time_and_a_lock_meanwhile_throws_the_result_away() {
    let (mut pc, d, mut app) = set_up().await;
    let before = copy_bytes(&d);
    pc.upload(A, &[("only.nqv", "x")]);
    let job = app.begin_refresh(None, now_ms()).unwrap();
    assert!(matches!(app.begin_refresh(None, now_ms()), Err(AppError::Busy)));
    let result = job.run(&pc.store, now_ms()).await;
    app.lock();
    assert_eq!(app.finish_refresh(job, result, now_ms()), Err(AppError::Interrupted));
    assert_eq!(app.summary(), Err(AppError::Locked), "the result didn't unlock it again");
    assert_eq!(copy_bytes(&d), before);
}

#[tokio::test]
async fn a_new_master_password_from_the_pc_opens_the_copy_after_a_refresh() {
    let (mut pc, d, mut app) = set_up().await;
    let old = pc.password.clone();
    pc.password = password();
    pc.meta = vc::rewrap_password(&pc.meta, &pc.key, &pc.password).unwrap();
    pc.write_meta(2);
    assert_eq!(refresh(&mut app, &pc, None).await, Ok(2));
    app.lock();
    let mut app = VaultApp::new(d);
    assert_eq!(app.unlock(&old, now_ms()), Err(AppError::WrongPassword));
    assert_eq!(app.unlock(&pc.password, now_ms()).unwrap().entries, 2);
}

#[tokio::test]
async fn a_removed_device_is_accepted_only_by_its_reported_id_and_saved_only_with_a_good_read() {
    let (mut pc, d, mut app) = set_up().await;
    // B made two entries of its own (each has its own id), so the vault now holds four.
    pc.upload(B, &[("from-b-1.nqv", "b1"), ("from-b-2.nqv", "b2")]);
    assert_eq!(refresh(&mut app, &pc, None).await, Ok(4));
    let before = copy_bytes(&d);
    pc.store.remove(&seal::device_object(B));
    assert_eq!(app.accept_removed_devices(&[B.into()]), Err(AppError::Read(ReadError::DeviceGone(vec![]))), "nothing reported yet");
    assert_eq!(refresh(&mut app, &pc, None).await, Err(AppError::Read(ReadError::DeviceGone(vec![B.into()]))));
    assert!(app.accept_removed_devices(&[A.into()]).is_err());
    assert!(app.accept_removed_devices(&[A.into(), B.into()]).is_err());
    assert_eq!(copy_bytes(&d), before);
    assert_eq!(app.accept_removed_devices(&[B.into()]), Ok(()));
    assert_eq!(copy_bytes(&d), before, "accepting alone saves nothing");
    assert_eq!(refresh(&mut app, &pc, None).await, Ok(2));
    assert_eq!(refresh(&mut app, &pc, None).await, Ok(2), "and it isn't asked again");
}

#[tokio::test]
async fn a_damaged_copy_is_reported_and_never_replaced_on_its_own() {
    let (pc, d, _app) = set_up().await;
    let mut bytes = copy_bytes(&d);
    let last = bytes.len() - 1;
    bytes[last] ^= 1;
    std::fs::write(d.join("vault-copy.nqp"), &bytes).unwrap();
    let mut app = VaultApp::new(d.clone());
    assert_eq!(app.unlock(&pc.password, now_ms()), Err(AppError::Damaged));
    assert_eq!(refresh(&mut app, &pc, Some(&pc.password)).await, Err(AppError::Locked), "no fresh start over it");
    assert_eq!(copy_bytes(&d), bytes);
    std::fs::write(d.join("vault-copy.nqp"), b"nonsense").unwrap();
    assert_eq!(app.unlock(&pc.password, now_ms()), Err(AppError::Damaged));
    assert_eq!(app.remove_copy(None, now_ms()), Ok(()), "nothing to check a password against");
    assert_eq!(refresh(&mut app, &pc, Some(&pc.password)).await, Ok(2));
}

#[tokio::test]
async fn removing_a_readable_copy_takes_the_master_password() {
    let (pc, d, mut app) = set_up().await;
    let before = copy_bytes(&d);
    assert_eq!(app.remove_copy(None, now_ms()), Err(AppError::PasswordNeeded));
    assert_eq!(app.remove_copy(Some("not the password at all"), now_ms()), Err(AppError::WrongPassword));
    assert_eq!(copy_bytes(&d), before);
    assert_eq!(app.remove_copy(Some(&pc.password), now_ms()), Ok(()));
    assert!(!app.has_copy());
    assert_eq!(app.summary(), Err(AppError::Locked));
}

#[tokio::test]
async fn an_unlock_whose_cleanup_cant_be_saved_stays_locked_and_is_tried_again() {
    let (pc, d, _app) = set_up().await;
    let before = copy_bytes(&d);
    // Something in the way of the temporary file makes every save fail.
    let blocker = d.join("vault-copy.nqp.tmp");
    std::fs::create_dir(&blocker).unwrap();
    let mut app = VaultApp::new(d.clone());
    let later = now_ms() + 2 * 3_600_000; // far enough for the time to need saving
    assert!(matches!(app.unlock(&pc.password, later), Err(AppError::Storage(_))));
    assert_eq!(app.summary(), Err(AppError::Locked));
    assert_eq!(copy_bytes(&d), before);
    std::fs::remove_dir(&blocker).unwrap();
    assert_eq!(app.unlock(&pc.password, later).unwrap().entries, 2);
    assert_ne!(copy_bytes(&d), before, "the time seen is on disk now");

    // While open, a failed save is reported every time until it works.
    std::fs::create_dir(&blocker).unwrap();
    let much_later = later + 2 * 3_600_000;
    assert!(app.tick(much_later).is_err());
    assert!(app.tick(much_later).is_err(), "not silently accepted the second time");
    std::fs::remove_dir(&blocker).unwrap();
    assert!(app.tick(much_later).is_ok());
}

#[tokio::test]
async fn a_count_from_a_clock_that_was_ahead_waits_from_now_not_for_years() {
    let (pc, d, _app) = set_up().await;
    let now = now_ms();
    let far_ahead = now + 10 * 365 * 86_400_000;
    let mut app = VaultApp::new(d.clone());
    for _ in 0..4 {
        let _ = app.unlock("not the password at all", far_ahead);
    }
    // The clock is correct again.
    let first = app.unlock(&pc.password, now);
    let wait = match first {
        Err(AppError::Wait(s)) => s,
        Ok(_) => 0,
        other => panic!("{other:?}"),
    };
    assert!(wait <= 3_600, "{wait}");
    assert_eq!(app.unlock(&pc.password, now + wait * 1000 + 1_000).map(|s| s.entries), Ok(2));

    // A damaged count: the longest wait, which then runs out.
    app.lock();
    std::fs::write(d.join("unlock-attempts.json"), b"garbage").unwrap();
    let Err(AppError::Wait(s)) = app.unlock(&pc.password, now) else { panic!("a damaged count is not a clean one") };
    assert_eq!(app.unlock(&pc.password, now + s * 1000 + 1_000).map(|s| s.entries), Ok(2));
}
