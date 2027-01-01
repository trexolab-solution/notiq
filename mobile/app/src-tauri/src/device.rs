//! `DevicePlugin.kt`: leaving the screen, the system bars' room and icon colour. Only Rust calls it.

use serde::{Deserialize, Serialize};
use tauri::plugin::{Builder, TauriPlugin};
use tauri::{AppHandle, Runtime};

/// Room the system bars (or the keyboard) cover, in the page's pixels.
#[derive(Serialize, Deserialize, Default, Clone, Copy)]
pub struct Insets {
    pub top: f64,
    pub bottom: f64,
    pub left: f64,
    pub right: f64,
}

#[cfg(target_os = "android")]
mod android {
    use tauri::plugin::PluginHandle;
    use tauri::Runtime;

    pub struct Handle<R: Runtime>(pub PluginHandle<R>);

    #[derive(serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct Watch {
        pub on_background: tauri::ipc::Channel<serde_json::Value>,
    }

    #[derive(serde::Deserialize)]
    pub struct Visible {
        pub visible: bool,
    }

    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    pub struct Autofill {
        pub available: bool,
        pub on: bool,
        pub chrome_off: bool,
        pub needs_background: bool,
    }

    #[derive(serde::Serialize)]
    pub struct Bars {
        pub light: bool,
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("device")
        .setup(|_app, _api| {
            #[cfg(target_os = "android")]
            {
                use tauri::Manager;
                let handle = _api.register_android_plugin("com.trexolab.notiq.vault", "DevicePlugin")?;
                _app.manage(android::Handle(handle));
            }
            Ok(())
        })
        .build()
}

/// Calls `left` each time the app leaves the screen. False when Android couldn't be asked to tell.
pub async fn watch_background<R: Runtime>(_app: &AppHandle<R>, _left: impl Fn() + Send + Sync + 'static) -> bool {
    #[cfg(target_os = "android")]
    {
        use tauri::Manager;
        let channel = tauri::ipc::Channel::new(move |_| {
            _left();
            Ok(())
        });
        let handle = _app.state::<android::Handle<R>>();
        return handle.0.run_mobile_plugin_async::<serde_json::Value>("watch", android::Watch { on_background: channel }).await.is_ok();
    }
    #[allow(unreachable_code)]
    false
}

/// Whether the app is on the screen. False when Android can't be asked: the careful answer.
pub async fn visible<R: Runtime>(_app: &AppHandle<R>) -> bool {
    #[cfg(target_os = "android")]
    {
        use tauri::Manager;
        let handle = _app.state::<android::Handle<R>>();
        return handle.0.run_mobile_plugin_async::<android::Visible>("visible", ()).await.is_ok_and(|v| v.visible);
    }
    #[allow(unreachable_code)]
    false
}

/// How far autofill is set up.
#[derive(Clone, Copy)]
pub struct AutofillState {
    /// Notiq is the phone's autofill service.
    pub on: bool,
    /// Chrome is set to use only its own autofill.
    pub chrome_off: bool,
    /// This phone freezes background apps, and Notiq isn't exempt.
    pub needs_background: bool,
}

/// None where this build or phone has no autofill.
pub async fn autofill_state<R: Runtime>(_app: &AppHandle<R>) -> Option<AutofillState> {
    #[cfg(target_os = "android")]
    {
        use tauri::Manager;
        let handle = _app.state::<android::Handle<R>>();
        let got = handle.0.run_mobile_plugin_async::<android::Autofill>("autofill", ()).await.ok()?;
        return got.available.then_some(AutofillState { on: got.on, chrome_off: got.chrome_off, needs_background: got.needs_background });
    }
    #[allow(unreachable_code)]
    None
}

/// Opens the next setup screen (Android's, then Chrome's) and waits for the person to come back.
pub async fn autofill_settings<R: Runtime>(_app: &AppHandle<R>) {
    #[cfg(target_os = "android")]
    {
        use tauri::Manager;
        let handle = _app.state::<android::Handle<R>>();
        let _ = handle.0.run_mobile_plugin_async::<serde_json::Value>("autofillSettings", ()).await;
    }
}

/// Opens Notiq's page in the phone's settings and waits for the person to come back.
pub async fn background_settings<R: Runtime>(_app: &AppHandle<R>) -> bool {
    #[cfg(target_os = "android")]
    {
        use tauri::Manager;
        let handle = _app.state::<android::Handle<R>>();
        return handle.0.run_mobile_plugin_async::<serde_json::Value>("backgroundSettings", ()).await.is_ok();
    }
    #[allow(unreachable_code)]
    false
}

pub async fn insets<R: Runtime>(_app: &AppHandle<R>) -> Insets {
    #[cfg(target_os = "android")]
    {
        use tauri::Manager;
        let handle = _app.state::<android::Handle<R>>();
        return handle.0.run_mobile_plugin_async("insets", ()).await.unwrap_or_default();
    }
    #[allow(unreachable_code)]
    Insets::default()
}

pub async fn bars<R: Runtime>(_app: &AppHandle<R>, _light: bool) {
    #[cfg(target_os = "android")]
    {
        use tauri::Manager;
        let handle = _app.state::<android::Handle<R>>();
        let _ = handle.0.run_mobile_plugin_async::<serde_json::Value>("bars", android::Bars { light: _light }).await;
    }
}

pub(super) async fn launch<R: Runtime>(_app: &AppHandle<R>, _url: Option<&str>) -> Result<(), super::Failure> {
    #[cfg(target_os = "android")]
    {
        use tauri::Manager;
        let handle = _app.state::<android::Handle<R>>();
        let args = serde_json::json!({ "url": _url.unwrap_or_default() });
        if handle.0.run_mobile_plugin_async::<serde_json::Value>("launch", args).await.is_ok() {
            return Ok(());
        }
    }
    Err(super::Failure { code: "launch", message: "Could not open this screen.".into(), wait_s: None, ids: vec![] })
}
