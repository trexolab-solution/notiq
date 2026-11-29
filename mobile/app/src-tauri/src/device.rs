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
