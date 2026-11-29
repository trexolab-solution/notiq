//! Copying through Android (`SecureClipboardPlugin.kt`): marked sensitive and cleared again. Only Rust calls it; the
//! web view has no permission for this plugin.

use tauri::plugin::{Builder, TauriPlugin};
use tauri::{AppHandle, Runtime};
use zeroize::Zeroizing;

#[cfg(target_os = "android")]
mod android {
    use tauri::plugin::PluginHandle;
    use tauri::Runtime;

    pub struct Handle<R: Runtime>(pub PluginHandle<R>);

    #[derive(serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct Copy<'a> {
        pub value: &'a str,
        pub clear_after_s: u32,
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("secure-clipboard")
        .setup(|_app, _api| {
            #[cfg(target_os = "android")]
            {
                use tauri::Manager;
                let handle = _api.register_android_plugin("com.trexolab.notiq.vault", "SecureClipboardPlugin")?;
                _app.manage(android::Handle(handle));
            }
            Ok(())
        })
        .build()
}

/// The error is a fixed sentence: nothing of the value can be in it.
pub async fn copy<R: Runtime>(_app: &AppHandle<R>, _value: Zeroizing<String>, _clear_after_s: u32) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        use tauri::Manager;
        let handle = _app.state::<android::Handle<R>>();
        return handle
            .0
            .run_mobile_plugin_async::<serde_json::Value>("copy", android::Copy { value: &_value, clear_after_s: _clear_after_s })
            .await
            .map(|_| ())
            .map_err(|_| "Android didn't take the copy.".into());
    }
    #[allow(unreachable_code)]
    Err("Copying works on the phone only.".into())
}

/// Takes what this app copied off the clipboard, if it is still there.
pub async fn clear<R: Runtime>(_app: &AppHandle<R>) {
    #[cfg(target_os = "android")]
    {
        use tauri::Manager;
        let handle = _app.state::<android::Handle<R>>();
        let _ = handle.0.run_mobile_plugin_async::<serde_json::Value>("clear", ()).await;
    }
}
