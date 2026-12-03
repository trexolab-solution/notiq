//! Android's Google authorization (`DriveAuthPlugin.kt`). Only Rust calls it: the web view has no permission for
//! this plugin, so it can't ask for the token itself.

use tauri::plugin::{Builder, TauriPlugin};
use tauri::{AppHandle, Runtime};
use zeroize::Zeroizing;

#[cfg(target_os = "android")]
mod android {
    use tauri::plugin::PluginHandle;
    use tauri::Runtime;

    pub struct Handle<R: Runtime>(pub PluginHandle<R>);

    #[derive(serde::Deserialize)]
    pub struct Token {
        pub token: String,
    }

    #[derive(serde::Serialize)]
    pub struct Authorize<'a> {
        pub account: Option<&'a str>,
        pub silent: bool,
    }

    #[derive(serde::Deserialize)]
    pub struct Chosen {
        pub account: String,
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("drive-auth")
        .setup(|_app, _api| {
            #[cfg(target_os = "android")]
            {
                use tauri::Manager;
                let handle = _api.register_android_plugin("com.trexolab.notiq.vault", "DriveAuthPlugin")?;
                _app.manage(android::Handle(handle));
            }
            Ok(())
        })
        .build()
}

/// How long the user gets for Google's screen.
#[cfg(target_os = "android")]
const CONSENT_LIMIT: std::time::Duration = std::time::Duration::from_secs(180);

/// What went wrong, in words made here: of the plugin's error only Google's numeric status code is kept, so nothing
/// else from the exchange can end up on screen or in a log.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
fn describe(error: &str) -> String {
    let step = if error.contains("authorization was not given") {
        "Google didn't give the permission"
    } else if error.contains("authorization failed") {
        "Google refused the request"
    } else if error.contains("no access token") {
        "Google returned no access token"
    } else {
        return "Android's Google sign-in couldn't be started".into();
    };
    let after = ["authorization was not given ", "authorization failed "]
        .iter()
        .find_map(|marker| error.split_once(marker).map(|(_, rest)| rest))
        .unwrap_or("");
    let code: String = after.chars().take_while(char::is_ascii_digit).take(6).collect();
    if code.is_empty() { step.into() } else { format!("{step} (code {code})") }
}

/// The user picks a Google account in Android's own list. `None`: they closed it. The error is a sentence for them.
pub async fn choose_account<R: Runtime>(_app: &AppHandle<R>) -> Result<Option<String>, String> {
    #[cfg(target_os = "android")]
    {
        use tauri::Manager;
        let handle = _app.state::<android::Handle<R>>();
        let reply: android::Chosen = tokio::time::timeout(CONSENT_LIMIT, handle.0.run_mobile_plugin_async("chooseAccount", ()))
            .await
            .map_err(|_| "Google's screen didn't answer within 3 minutes".to_string())?
            .map_err(|_| "Android's account list couldn't be opened".to_string())?;
        return Ok(Some(reply.account).filter(|a| !a.is_empty()));
    }
    #[allow(unreachable_code)]
    Err("Google sign-in works on the phone only".into())
}

/// A short-lived access token for the hidden app folder of `account`. Android may show Google's consent screen first,
/// unless `silent`: then that is an error. The error is a sentence for the user.
pub async fn token<R: Runtime>(_app: &AppHandle<R>, _account: Option<&str>, _silent: bool) -> Result<Zeroizing<String>, String> {
    #[cfg(target_os = "android")]
    {
        use tauri::Manager;
        let handle = _app.state::<android::Handle<R>>();
        // A consent screen whose answer never comes back must not leave the refresh waiting for ever.
        let reply: android::Token = tokio::time::timeout(CONSENT_LIMIT, handle.0.run_mobile_plugin_async("authorize", android::Authorize { account: _account, silent: _silent }))
            .await
            .map_err(|_| "Google's screen didn't answer within 3 minutes".to_string())?
            .map_err(|e| describe(&e.to_string()))?;
        return Ok(Zeroizing::new(reply.token));
    }
    #[allow(unreachable_code)]
    Err("Google sign-in works on the phone only".into())
}
