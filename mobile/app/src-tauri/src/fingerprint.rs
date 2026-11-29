//! `FingerprintPlugin.kt`. Only Rust calls it: the vault key goes from here to the phone's secure hardware and back,
//! never to the web view.

use tauri::plugin::{Builder, TauriPlugin};
use tauri::{AppHandle, Runtime};
use zeroize::Zeroizing;

#[derive(Debug, PartialEq, Eq)]
pub enum Problem {
    /// The user closed the prompt or chose the password.
    Cancelled,
    /// A fingerprint was added or removed (or the key is gone): it has to be set up again.
    Invalidated,
    /// Too many tries; Android makes the user wait.
    LockedOut,
    Failed,
}

#[cfg_attr(not(target_os = "android"), allow(dead_code))]
fn problem(error: &str) -> Problem {
    if error.contains("invalidated") {
        Problem::Invalidated
    } else if error.contains("lockout") {
        Problem::LockedOut
    } else if error.contains("cancelled") {
        Problem::Cancelled
    } else {
        Problem::Failed
    }
}

pub struct Sealed {
    pub iv: String,
    pub data: String,
}

#[cfg(target_os = "android")]
mod android {
    use tauri::plugin::PluginHandle;
    use tauri::Runtime;

    pub struct Handle<R: Runtime>(pub PluginHandle<R>);

    #[derive(serde::Serialize)]
    pub struct Seal<'a> {
        pub secret: &'a str,
    }
    #[derive(serde::Deserialize)]
    pub struct SealReply {
        pub iv: String,
        pub data: String,
    }
    #[derive(serde::Serialize)]
    pub struct Open<'a> {
        pub iv: &'a str,
        pub data: &'a str,
    }
    #[derive(serde::Deserialize)]
    pub struct OpenReply {
        pub secret: String,
    }
    #[derive(serde::Deserialize)]
    pub struct Available {
        pub available: bool,
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("fingerprint")
        .setup(|_app, _api| {
            #[cfg(target_os = "android")]
            {
                use tauri::Manager;
                let handle = _api.register_android_plugin("com.trexolab.notiq.vault", "FingerprintPlugin")?;
                _app.manage(android::Handle(handle));
            }
            Ok(())
        })
        .build()
}

pub async fn available<R: Runtime>(_app: &AppHandle<R>) -> bool {
    #[cfg(target_os = "android")]
    {
        use tauri::Manager;
        let handle = _app.state::<android::Handle<R>>();
        return handle.0.run_mobile_plugin_async::<android::Available>("available", ()).await.is_ok_and(|a| a.available);
    }
    #[allow(unreachable_code)]
    false
}

/// A prompt that never answers must not leave anything waiting.
#[cfg(target_os = "android")]
const PROMPT_LIMIT: std::time::Duration = std::time::Duration::from_secs(120);

pub async fn seal<R: Runtime>(_app: &AppHandle<R>, _key: Zeroizing<Vec<u8>>) -> Result<Sealed, Problem> {
    #[cfg(target_os = "android")]
    {
        use base64::Engine;
        use tauri::Manager;
        let secret = Zeroizing::new(base64::engine::general_purpose::STANDARD.encode(&_key[..]));
        let handle = _app.state::<android::Handle<R>>();
        let reply: android::SealReply = tokio::time::timeout(PROMPT_LIMIT, handle.0.run_mobile_plugin_async("seal", android::Seal { secret: &secret }))
            .await
            .map_err(|_| Problem::Cancelled)?
            .map_err(|e| problem(&e.to_string()))?;
        return Ok(Sealed { iv: reply.iv, data: reply.data });
    }
    #[allow(unreachable_code)]
    Err(Problem::Failed)
}

pub async fn open<R: Runtime>(_app: &AppHandle<R>, _iv: &str, _data: &str) -> Result<Zeroizing<Vec<u8>>, Problem> {
    #[cfg(target_os = "android")]
    {
        use base64::Engine;
        use tauri::Manager;
        let handle = _app.state::<android::Handle<R>>();
        let reply: android::OpenReply = tokio::time::timeout(PROMPT_LIMIT, handle.0.run_mobile_plugin_async("open", android::Open { iv: _iv, data: _data }))
            .await
            .map_err(|_| Problem::Cancelled)?
            .map_err(|e| problem(&e.to_string()))?;
        let secret = Zeroizing::new(reply.secret);
        return base64::engine::general_purpose::STANDARD.decode(secret.as_bytes()).map(Zeroizing::new).map_err(|_| Problem::Failed);
    }
    #[allow(unreachable_code)]
    Err(Problem::Failed)
}

/// Deletes the hardware key.
pub async fn forget<R: Runtime>(_app: &AppHandle<R>) {
    #[cfg(target_os = "android")]
    {
        use tauri::Manager;
        let handle = _app.state::<android::Handle<R>>();
        let _ = handle.0.run_mobile_plugin_async::<serde_json::Value>("forget", ()).await;
    }
}
