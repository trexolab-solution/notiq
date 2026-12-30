//! A saved switch resumes a listener, never an approval or a temporary grant.
use super::*;
use std::path::{Path, PathBuf};
use tokio::sync::watch;

pub(super) struct Run {
    pub remember: bool,
    pub paused: bool,
    // Dropping the only sender cancels connecting, following and backoff alike.
    _cancel: watch::Sender<()>,
}

impl Inner {
    fn disconnect(&mut self, entry: &str) {
        self.watched.remove(entry);
        self.failed.remove(entry);
        self.builds.remove(entry);
        self.waiting.retain(|_, w| w.entry != entry);
        self.grants.retain(|g| g.entry != entry);
    }

    pub(super) fn stop(&mut self, entry: &str) {
        self.runs.remove(entry);
        self.disconnect(entry);
    }

    fn begin(&mut self, entry: &str, remember: bool) -> watch::Receiver<()> {
        self.stop(entry);
        let (tx, rx) = watch::channel(());
        self.runs.insert(entry.into(), Run { remember, paused: false, _cancel: tx });
        rx
    }
}

fn file(app: &AppHandle) -> Result<PathBuf, String> {
    let (_, id) = app.state::<VaultState>().key_copy().ok_or(ERR_LOCKED)?;
    Ok(data_dir(app)?.join(format!("ssh_sudo_watch_{}.json", hex(&id))))
}

fn read(path: &Path) -> Result<BTreeMap<String, String>, String> {
    match std::fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| "Cannot read saved approval switches.".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
        Err(e) => Err(e.to_string()),
    }
}

// Serialized with restore and cancellation under the hub lock.
fn save(path: &Path, entry: &str, target: Option<&str>) -> Result<(), String> {
    let mut saved = read(path)?;
    match target {
        Some(value) => { saved.insert(entry.into(), value.into()); }
        None if saved.remove(entry).is_none() => return Ok(()),
        None => {}
    }
    crate::vault::atomic_write(path, &serde_json::to_vec(&saved).map_err(|e| e.to_string())?)
}

// Bind consent to this computer, vault, entry and SSH destination. Never save
// credentials or silently follow an edited entry to a different account.
fn target(app: &AppHandle, entry: &str, c: &Connect) -> Result<String, String> {
    let (key, _) = app.state::<VaultState>().key_copy().ok_or(ERR_LOCKED)?;
    let device = device_key(&data_dir(app)?, key.as_ref())?;
    let route = format!("watch {entry:?} {:?} {:?} {:?} {:?}", server_of(c), c.user, c.jump, c.pinned_fp);
    Ok(hex(derive(device.as_bytes(), route.as_bytes()).as_ref()))
}

pub(super) fn disable(app: &AppHandle, entry: &str) -> Result<(), String> {
    let state = hub(app);
    let mut inner = state.sudo.inner();
    save(&file(app)?, entry, None)?;
    inner.stop(entry);
    Ok(())
}

pub(super) fn enable(app: &AppHandle, entry: &str, remember: bool) -> Result<(), String> {
    let state = hub(app);
    let vault = app.state::<VaultState>();
    let mut inner = state.sudo.inner();
    let c = Connect::from_session(crate::ssh_connect::load_session_by_id(&vault, entry)?)?;
    let route = target(app, entry, &c)?;
    save(&file(app)?, entry, remember.then_some(route.as_str()))?;
    let cancel = inner.begin(entry, remember);
    tauri::async_runtime::spawn(run(app.clone(), entry.into(), route, cancel));
    Ok(())
}

pub(crate) fn resume(app: &AppHandle) {
    let state = hub(app);
    let mut inner = state.sudo.inner();
    let Ok(saved) = file(app).and_then(|path| read(&path)) else { return };
    for (entry, route) in saved {
        if inner.runs.contains_key(&entry) { continue; }
        let cancel = inner.begin(&entry, true);
        tauri::async_runtime::spawn(run(app.clone(), entry, route, cancel));
    }
    drop(inner);
    changed(app);
}

fn backoff(failures: u32) -> Duration {
    Duration::from_secs((3u64 << failures.min(5)).min(60))
}

fn transport_error(why: &str) -> bool {
    ["Couldn't connect to ", "Timed out connecting to ", "The jump host couldn't reach "]
        .iter().any(|prefix| why.starts_with(prefix))
}

async fn run(app: AppHandle, entry: String, route: String, mut cancel: watch::Receiver<()>) {
    let state = hub(&app);
    let mut failures = 0;
    loop {
        let started = Instant::now();
        let mut retry = false;
        let attempt = cancel.clone();
        let done = tokio::select! {
            biased;
            _ = cancel.changed() => return,
            result = listen_once(&app, &entry, &route, attempt, &mut retry) => result,
        };
        let Err(why) = done else { return };
        {
            let mut inner = state.sudo.inner();
            if cancel.has_changed().is_err() { return; }
            inner.disconnect(&entry);
            inner.failed.insert(entry.clone(), why);
            if let Some(run) = inner.runs.get_mut(&entry) { run.paused = !retry; }
        }
        changed(&app);
        if !retry { return; }
        if started.elapsed() > Duration::from_secs(90) { failures = 0; }
        tokio::select! {
            _ = cancel.changed() => return,
            _ = tokio::time::sleep(backoff(failures)) => {}
        }
        failures += 1;
    }
}

async fn listen_once(app: &AppHandle, entry: &str, route: &str, cancel: watch::Receiver<()>, retry: &mut bool) -> Result<(), String> {
    let state = hub(app);
    let vault = app.state::<VaultState>();
    let dir = data_dir(app)?;
    let known = KnownHosts::new(dir.join("ssh_known_hosts.json"));
    let load = || {
        let c = Connect::from_session(crate::ssh_connect::load_session_by_id(&vault, entry)?)?;
        if target(app, entry, &c)? != route {
            return Err("SSH destination changed. Turn approvals off and on to confirm it.".into());
        }
        if state.sudo.installing(&server_of(&c)) {
            return Err("The server helper is being installed.".into());
        }
        Ok(c)
    };
    let connect = async {
        let upstream = sign_in(load, &known,
            |_| async { Err("Connect to this server once in the terminal first, to trust its key.".to_string()) },
        ).await.map_err(|why| {
            // Do not loop on denied credentials, untrusted hosts or interactive prompts.
            *retry = transport_error(&why);
            why
        })?;
        *retry = true;
        let output = run_once(&upstream, READ_ID, None).await?;
        *retry = false;
        let server = {
            let c = load()?;
            let (key, _) = vault.key_copy().ok_or(ERR_LOCKED)?;
            learn_answer(&dir, key.as_ref(), entry, &output)?;
            identity(&dir, key.as_ref(), entry, &server_of(&c))?.0
        };
        *retry = true;
        let channel = upstream.conn.channel_open_session().await.map_err(|e| format!("Couldn't open a session: {e}"))?;
        channel.exec(true, BRIDGE).await.map_err(|e| format!("Couldn't start the helper's bridge: {e}"))?;
        Ok::<_, String>((upstream, server, channel))
    };
    let (upstream, server, channel) = tokio::time::timeout(Duration::from_secs(45), connect).await
        .map_err(|_| { *retry = true; "Timed out connecting to the server helper.".to_string() })??;
    let (answers, to_send) = mpsc::unbounded_channel();
    let weak = answers.downgrade();
    {
        let mut inner = state.sudo.inner();
        if cancel.has_changed().is_err() || vault.key_copy().is_none() { return Ok(()); }
        inner.failed.remove(entry);
        inner.watched.insert(entry.into(), answers);
    }
    changed(app);
    let approve = |request: &Request| {
        let (key, _) = vault.key_copy()?;
        let device = signer(&dir, key.as_ref(), entry, &leads_to(&vault, entry), request).ok()?;
        record(app, entry, request, "automatic");
        Some(FromClient::Approve { id: request.request_id, signature: sign(request, &device).to_vec() })
    };
    let done = follow(channel.into_stream(), &state.sudo, entry, &server, weak, to_send, approve, |new| {
        if new {
            sudo_window::open(app, |app| {
                super::super::bring_forward(app);
                changed(app);
            });
        }
        changed(app);
    }).await;
    tauri::async_runtime::spawn(async move { super::super::relay::disconnect(&upstream).await });
    done.map_err(|error| match error {
        FollowError::Disconnected(reason) => reason,
        FollowError::Refused(reason) => { *retry = false; reason }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restart_restores_only_saved_switches_and_off_survives_a_reload() {
        let path = std::env::temp_dir().join(format!("notiq-watch-{}.json", std::process::id()));
        save(&path, "one", Some("first")).unwrap();
        save(&path, "two", Some("second")).unwrap();
        save(&path, "one", None).unwrap();
        assert_eq!(read(&path).unwrap(), BTreeMap::from([("two".into(), "second".into())]));
        save(&path, "two", None).unwrap();
        assert!(read(&path).unwrap().is_empty());
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn disconnect_keeps_intent_but_stop_replacement_and_lock_cancel_old_tasks() {
        let hub = Hub::default();
        let first = hub.inner().begin("one", true);
        let other = hub.inner().begin("two", false);
        hub.inner().watched.insert("one".into(), mpsc::unbounded_channel().0);
        hub.inner().disconnect("one");
        assert!(!hub.watching("one"));
        assert!(hub.inner().runs["one"].remember);
        assert!(first.has_changed().is_ok());
        let next = hub.inner().begin("one", true);
        assert!(first.has_changed().is_err());
        hub.inner().stop("one");
        assert!(next.has_changed().is_err());
        assert!(other.has_changed().is_ok());
        hub.stop_all();
        assert!(other.has_changed().is_err());
        assert!(hub.inner().runs.is_empty());
    }

    #[test]
    fn retry_delay_is_bounded() {
        assert_eq!([0,1,2,3,4,5,90].map(|n| backoff(n).as_secs()), [3,6,12,24,48,60,60]);
    }

    #[test]
    fn retry_transport_errors_but_not_login_or_trust_failures() {
        assert!(transport_error("Couldn't connect to example.test: offline"));
        assert!(transport_error("The jump host couldn't reach example.test:22"));
        assert!(!transport_error("Permission denied (password) for user."));
        assert!(!transport_error("The server's key has CHANGED since it was trusted."));
    }
}
