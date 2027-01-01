//! The phone's copy and lock state, against stores built with the desktop's own sealing code.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use async_trait::async_trait;
use notiq_core::autofill::Autofill;
use notiq_core::drive::Cloud;
use notiq_core::session::{find_vault, AppError, Moment, VaultApp};
use notiq_core::settings::Settings;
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
async fn the_connected_account_stays_inside_the_sealed_copy_across_refreshes_and_goes_with_it() {
    let (pc, d, mut app) = set_up().await;
    assert_eq!(app.account(), None);
    app.note_account("chosen-account@example.com".into()).unwrap();
    assert!(!String::from_utf8_lossy(&copy_bytes(&d)).contains("chosen-account"));
    refresh(&mut app, &pc, None).await.unwrap();
    app.lock();
    assert_eq!(app.account(), None, "a locked app names no account");
    app.unlock(&pc.password, now_ms()).unwrap();
    assert_eq!(app.account().as_deref(), Some("chosen-account@example.com"));
    app.remove_copy(Some(&pc.password), now_ms()).unwrap();
    assert_eq!(refresh(&mut app, &pc, Some(&pc.password)).await, Ok(2));
    assert_eq!(app.account(), None);
}

#[tokio::test]
async fn an_older_copy_refreshes_with_the_address_google_gave() {
    let (_pc, _d, mut app) = set_up().await;
    app.note_cloud(Cloud { email: Some("from-google@example.com".into()), ..Cloud::default() }).unwrap();
    assert_eq!(app.account().as_deref(), Some("from-google@example.com"));
}

#[tokio::test]
async fn connecting_says_whether_the_drive_holds_a_vault_without_any_password() {
    assert_eq!(find_vault(&Mem::default()).await, Err(ReadError::NoVault));
    assert_eq!(find_vault(&Pc::new().store).await, Ok(()));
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

fn at(wall_ms: u64, steady_ms: u64) -> Moment {
    Moment { wall_ms, steady_ms }
}

#[tokio::test]
async fn it_locks_after_the_chosen_time_without_a_touch() {
    let (_pc, _d, mut app) = set_up().await;
    let w = now_ms();
    assert!(!app.enforce(at(w, 0)), "the first look starts the time");
    assert!(!app.enforce(at(w + 59_000, 59_000)));
    app.touch(at(w + 59_000, 59_000));
    assert!(!app.enforce(at(w + 118_000, 118_000)), "a touch starts it again");
    assert!(app.enforce(at(w + 119_000, 119_000)));
    assert_eq!(app.summary(), Err(AppError::Locked));
}

#[tokio::test]
async fn either_clock_alone_is_enough_and_a_clock_set_back_locks() {
    for later in [at(100_000_000 + 60_000, 1_000), at(100_000_000 + 1_000, 60_000), at(100_000_000 - 120_000, 2_000)] {
        let (_pc, _d, mut app) = set_up().await;
        app.enforce(at(100_000_000, 0));
        assert!(app.enforce(later), "{later:?}");
        assert_eq!(app.summary(), Err(AppError::Locked));
    }
}

#[tokio::test]
async fn a_touch_after_the_time_is_up_does_not_keep_it_open() {
    let (_pc, _d, mut app) = set_up().await;
    app.enforce(at(1_000_000, 0));
    app.touch(at(1_000_000 + 61_000, 61_000));
    assert_eq!(app.summary(), Err(AppError::Locked));
}

#[tokio::test]
async fn settings_change_only_while_unlocked_and_only_to_offered_values() {
    let (_pc, d, mut app) = set_up().await;
    assert_eq!(app.settings(), Settings::default());
    let loose = Settings { verify_secrets: false, auto_lock_s: 900, lock_on_background: false, clipboard_s: 60, theme: "dark".into() , site_icons: false};
    assert_eq!(app.set_settings(loose.clone()), Ok(()));
    assert_eq!(VaultApp::new(d.clone()).settings(), loose, "kept across restarts");
    assert!(!app.backgrounded(), "chosen off");
    for bad in [Settings { auto_lock_s: 0, ..loose.clone() }, Settings { auto_lock_s: 86_400, ..loose.clone() },
                Settings { clipboard_s: 0, ..loose.clone() }, Settings { theme: "x".into(), ..loose.clone() }] {
        assert_eq!(app.set_settings(bad), Err(AppError::BadSetting));
    }
    app.lock();
    assert_eq!(app.set_settings(Settings::default()), Err(AppError::Locked));
    std::fs::write(d.join("settings.json"), b"{\"autoLockS\":999999,\"lockOnBackground\":false}").unwrap();
    let read = app.settings();
    assert_eq!((read.auto_lock_s, read.lock_on_background, read.clipboard_s), (60, false, 30));
    std::fs::write(d.join("settings.json"), b"garbage").unwrap();
    assert_eq!(app.settings(), Settings::default(), "the strict ones");
}

#[tokio::test]
async fn leaving_the_screen_locks_unless_that_is_turned_off() {
    let (_pc, _d, mut app) = set_up().await;
    assert!(app.backgrounded());
    assert_eq!(app.summary(), Err(AppError::Locked));
    assert!(!app.backgrounded(), "already locked");
}

/// The vault key, as the secure hardware would give it back.
fn turn_on(app: &mut VaultApp, password: &str) -> Vec<u8> {
    let key = app.key_for_fingerprint(password, now_ms()).unwrap();
    app.enable_fingerprint("aXY=".into(), "c2VhbGVk".into()).unwrap();
    key.to_vec()
}

#[tokio::test]
async fn fingerprint_unlock_takes_the_password_to_turn_on_and_then_opens_the_copy() {
    let (pc, d, mut app) = set_up().await;
    assert!(!app.status(now_ms()).fingerprint);
    assert_eq!(app.key_for_fingerprint("not the password at all", now_ms()).err(), Some(AppError::WrongPassword));
    let key = turn_on(&mut app, &pc.password);
    assert!(app.status(now_ms()).fingerprint);
    let stored = std::fs::read_to_string(d.join("fingerprint.json")).unwrap();
    assert!(!stored.contains(&key.iter().map(|b| format!("{b:02x}")).collect::<String>()));
    app.lock();
    assert_eq!(app.key_for_fingerprint(&pc.password, now_ms()).err(), Some(AppError::Locked));
    assert_eq!(app.enable_fingerprint("a".into(), "b".into()), Err(AppError::Locked));
    let mut app = VaultApp::new(d.clone());
    let since = app.epoch();
    assert_eq!(app.unlock_with_key(&[7u8; 32], since, now_ms()).err(), Some(AppError::Damaged), "another key opens nothing");
    let since = app.epoch();
    assert_eq!(app.unlock_with_key(&[7u8; 5], since, now_ms()).err(), Some(AppError::NoFingerprint));
    assert_eq!(app.summary(), Err(AppError::Locked));
    let since = app.epoch();
    assert_eq!(app.unlock_with_key(&key, since, now_ms()).unwrap().entries, 2);
    app.disable_fingerprint().unwrap();
    app.lock();
    let since = app.epoch();
    assert_eq!(app.unlock_with_key(&key, since, now_ms()).err(), Some(AppError::NoFingerprint), "off means off");
}

#[tokio::test]
async fn a_new_master_password_or_removing_the_copy_turns_fingerprint_unlock_off() {
    let (mut pc, d, mut app) = set_up().await;
    let key = turn_on(&mut app, &pc.password);
    assert_eq!(refresh(&mut app, &pc, None).await, Ok(2));
    assert!(app.status(now_ms()).fingerprint, "a refresh alone leaves it on");
    pc.password = password();
    pc.meta = vc::rewrap_password(&pc.meta, &pc.key, &pc.password).unwrap();
    pc.write_meta(2);
    assert_eq!(refresh(&mut app, &pc, None).await, Ok(2));
    assert!(!app.status(now_ms()).fingerprint);
    assert!(!d.join("fingerprint.json").exists());
    app.lock();
    let since = app.epoch();
    assert_eq!(app.unlock_with_key(&key, since, now_ms()).err(), Some(AppError::NoFingerprint));

    app.unlock(&pc.password, now_ms()).unwrap();
    turn_on(&mut app, &pc.password);
    app.remove_copy(Some(&pc.password), now_ms()).unwrap();
    assert!(!d.join("fingerprint.json").exists());
}

#[tokio::test]
async fn leaving_during_a_first_download_does_not_let_it_open_the_vault() {
    let mut pc = Pc::new();
    pc.upload(A, &[("one.nqv", "x")]);
    let d = dir();
    let mut app = VaultApp::new(d);
    let job = app.begin_refresh(Some(Zeroizing::new(pc.password.clone())), now_ms()).unwrap();
    let result = job.run(&pc.store, now_ms()).await;
    assert!(!app.backgrounded(), "nothing was open yet");
    assert_eq!(app.finish_refresh(job, result, now_ms()), Err(AppError::Interrupted));
    assert_eq!(app.summary(), Err(AppError::Locked));
    assert!(!app.has_copy());
}

#[tokio::test]
async fn a_fingerprint_given_before_the_app_was_left_opens_nothing() {
    let (pc, _d, mut app) = set_up().await;
    let key = turn_on(&mut app, &pc.password);
    app.lock();
    let since = app.epoch();
    app.backgrounded();
    assert_eq!(app.unlock_with_key(&key, since, now_ms()).err(), Some(AppError::Interrupted));
    assert_eq!(app.summary(), Err(AppError::Locked));
    let since = app.epoch();
    assert!(app.unlock_with_key(&key, since, now_ms()).is_ok());
}

#[tokio::test]
async fn the_drive_details_stay_inside_the_sealed_copy_and_show_only_while_unlocked() {
    let (pc, d, mut app) = set_up().await;
    assert_eq!(app.drive().unwrap().cloud, None);
    assert_eq!(app.drive().unwrap().devices.iter().map(|d| d.name.as_str()).collect::<Vec<_>>(), vec!["PC"]);
    let cloud = Cloud { email: Some("demo-account@example.com".into()), used: Some(5), ..Cloud::default() };
    app.note_cloud(cloud.clone()).unwrap();
    assert!(!String::from_utf8_lossy(&copy_bytes(&d)).contains("demo-account"));
    app.lock();
    assert_eq!(app.drive().err(), Some(AppError::Locked));
    assert_eq!(app.note_cloud(Cloud::default()), Err(AppError::Locked));
    app.unlock(&pc.password, now_ms()).unwrap();
    assert_eq!(app.drive().unwrap().cloud, Some(cloud));
    // A refresh that brings no answer from Google does not show an older one as current.
    refresh(&mut app, &pc, None).await.unwrap();
    assert_eq!(app.drive().unwrap().cloud, None);
}

#[tokio::test]
async fn website_icons_are_off_until_turned_on_sealed_on_the_phone_and_gone_when_turned_off() {
    let mut pc = Pc::new();
    pc.generation += 1;
    let mut db = Db::new();
    db.device = A.into();
    for (path, url) in [("a.nqv", "https://icons-marker.example.com/login"), ("b.nqv", "http://192.168.1.1/"), ("c.nqv", "https://nas.local")] {
        db.put(path, "login", &format!(r#"{{"v":1,"kind":"login","url":"{url}"}}"#)).unwrap();
    }
    let snap = seal::new_snapshot(A, "PC", now_ms(), pc.generation, db);
    pc.store.set(&seal::device_object(A), seal::seal_snapshot(&pc.keys(), &snap).unwrap());
    let d = dir();
    let mut app = VaultApp::new(d.clone());
    refresh(&mut app, &pc, Some(&pc.password)).await.unwrap();
    let file = d.join("site-icons.nqp");

    assert!(!app.settings().site_icons);
    assert!(app.icons_wanted(now_ms()).unwrap().0.is_empty(), "nothing is asked for while off");
    app.set_settings(Settings { site_icons: true, ..app.settings() }).unwrap();
    let (hosts, since) = app.icons_wanted(now_ms()).unwrap();
    assert_eq!(hosts, ["icons-marker.example.com"], "no addresses of a home network");

    app.keep_icons(vec![(hosts[0].clone(), Some("data:image/png;base64,AAAA".into()))], since, now_ms()).unwrap();
    assert!(!String::from_utf8_lossy(&std::fs::read(&file).unwrap()).contains("icons-marker"), "sealed");
    assert_eq!(app.site_icons().unwrap().len(), 1);
    assert!(app.icons_wanted(now_ms()).unwrap().0.is_empty(), "not asked again for a week");
    assert_eq!(app.icons_wanted(now_ms() + 8 * 86_400_000).unwrap().0.len(), 1);

    app.lock();
    assert!(app.site_icons().is_err() && app.icons_wanted(now_ms()).is_err());
    app.unlock(&pc.password, now_ms()).unwrap();
    assert_eq!(app.keep_icons(Vec::new(), since, now_ms()), Err(AppError::Locked), "an answer from before the lock is not kept");

    app.set_settings(Settings { site_icons: false, ..app.settings() }).unwrap();
    assert!(!file.exists());
    app.set_settings(Settings { site_icons: true, ..app.settings() }).unwrap();
    let since = app.icons_wanted(now_ms()).unwrap().1;
    app.keep_icons(vec![("icons-marker.example.com".into(), None)], since, now_ms()).unwrap();
    assert!(file.exists());
    app.keep_icons(vec![("not-in-the-vault.example.com".into(), Some("data:image/png;base64,AAAA".into()))], since, now_ms()).unwrap();
    assert!(!app.site_icons().unwrap().contains_key("not-in-the-vault.example.com"));
    app.remove_copy(Some(&pc.password), now_ms()).unwrap();
    assert!(!file.exists(), "disconnecting removes them");
    assert!(!app.settings().site_icons, "and the switch is off for the next vault");
}

/// A phone whose copy holds one login and one note.
async fn with_a_login() -> (Pc, PathBuf) {
    let mut pc = Pc::new();
    pc.generation += 1;
    let mut db = Db::new();
    db.device = A.into();
    db.put("Mail.nqv", "login", r#"{"username":"me","password":"PLAINTEXT-MARKER-91f3","url":"example.com"}"#).unwrap();
    db.put("note.nqv", "md", "dear diary").unwrap();
    let snap = seal::new_snapshot(A, "PC", now_ms(), pc.generation, db);
    pc.store.set(&seal::device_object(A), seal::seal_snapshot(&pc.keys(), &snap).unwrap());
    let d = dir();
    let mut app = VaultApp::new(d.clone());
    assert_eq!(refresh(&mut app, &pc, Some(&pc.password)).await, Ok(2));
    (pc, d)
}

#[tokio::test]
async fn autofill_gives_nothing_locked_and_only_logins_unlocked_without_rewriting_the_copy() {
    let (pc, d) = with_a_login().await;
    let mut fill = Autofill::new(d.clone());
    assert_eq!(fill.logins(), Err(AppError::Locked));
    assert!(fill.value("anything", "password").is_err());

    let before = copy_bytes(&d);
    // Hours later, when the app itself would write the time down.
    fill.unlock_password(&pc.password, now_ms() + 3 * 3_600_000).unwrap();
    let logins = fill.logins().unwrap();
    assert_eq!(logins.iter().map(|l| (l.title.as_str(), l.username.as_str())).collect::<Vec<_>>(), [("Mail", "me")]);
    assert_eq!(fill.value(&logins[0].id, "password").unwrap().as_str(), MARKER);
    assert!(fill.value(&logins[0].id, "url").is_err(), "only the username and password");
    assert_eq!(fill.logins_for("example.com").unwrap(), logins);
    assert!(fill.logins_for("evil.com").unwrap().is_empty());
    assert_eq!(copy_bytes(&d), before);

    let mut app = VaultApp::new(d);
    app.unlock(&pc.password, now_ms()).unwrap();
    let note = app.items().unwrap().into_iter().find(|i| i.title == "note.md" || i.kind == "md").unwrap().id;
    assert!(fill.value(&note, "password").is_err() && fill.value(&note, "username").is_err(), "only logins");
}

#[tokio::test]
async fn wrong_passwords_in_autofill_make_the_app_wait_too() {
    let (pc, d) = with_a_login().await;
    let mut fill = Autofill::new(d.clone());
    let now = now_ms();
    let mut waited = false;
    for _ in 0..10 {
        match fill.unlock_password("wrong", now) {
            Err(AppError::Wait(_)) => {
                waited = true;
                break;
            }
            other => assert_eq!(other, Err(AppError::WrongPassword)),
        }
    }
    assert!(waited);
    assert!(matches!(VaultApp::new(d).unlock(&pc.password, now), Err(AppError::Wait(_))));
}


#[tokio::test]
async fn health_counts_only_live_logins_and_requires_unlock() {
    let pc = Pc::new();
    let mut db = Db::new();
    db.device = A.into();
    for (path, password) in [("one.nqv", "demo"), ("two.nqv", "demo"), ("three.nqv", "long-demo-only")] {
        db.put(path, "login", &format!(r#"{{"v":1,"kind":"login","password":"{password}"}}"#)).unwrap();
    }
    db.put("ignored.nqv", "md", "demo").unwrap();
    let snap = seal::new_snapshot(A, "PC", now_ms(), 1, db);
    pc.store.set(&seal::device_object(A), seal::seal_snapshot(&pc.keys(), &snap).unwrap());
    let mut app = VaultApp::new(dir());
    refresh(&mut app, &pc, Some(&pc.password)).await.unwrap();
    assert_eq!(app.login_health().unwrap(), [3, 3, 2, 2]);
    app.lock();
    assert_eq!(app.login_health(), Err(AppError::Locked));
}
