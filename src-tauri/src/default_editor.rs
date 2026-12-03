//! "Make Notiq the default text editor". Windows lets no app make itself the default: this only registers Notiq so it
//! appears in Settings → Default apps, tells whether `.txt` / `.md` open with it now, and opens that settings page.
//! Nothing here touches the user's recorded choice or any other program.

use serde::Serialize;

#[derive(Serialize)]
pub struct DefaultEditorStatus {
    /// Only the installed app on Windows registers itself, so only it can offer this.
    supported: bool,
    /// A double-clicked `.txt` / `.md` file opens with this Notiq.
    txt: bool,
    md: bool,
}

const SUPPORTED: bool = cfg!(windows) && !crate::profile::IS_DEV;

/// The settings page, scrolled to Notiq where Windows knows how (older versions show the Default apps page).
const SETTINGS_PAGE: &str = "ms-settings:defaultapps?registeredAppUser=Notiq";

/// Whether two paths name the same program (Windows ignores case).
fn same_program(a: &str, b: &str) -> bool {
    !a.is_empty() && a.to_lowercase() == b.to_lowercase()
}

/// The program Windows would start for files with this extension.
#[cfg(windows)]
fn opens_with(ext: &str) -> Option<String> {
    use windows_sys::Win32::UI::Shell::{AssocQueryStringW, ASSOCF_NONE, ASSOCSTR_EXECUTABLE};
    let wide: Vec<u16> = ext.encode_utf16().chain(Some(0)).collect();
    let mut out = [0u16; 1024];
    let mut len = out.len() as u32;
    // SAFETY: `wide` is NUL-terminated, `out` holds `len` units, and both outlive the call.
    let result = unsafe { AssocQueryStringW(ASSOCF_NONE, ASSOCSTR_EXECUTABLE, wide.as_ptr(), std::ptr::null(), out.as_mut_ptr(), &mut len) };
    if result != 0 { return None; }
    let end = out.iter().position(|&c| c == 0)?;
    Some(String::from_utf16_lossy(&out[..end]))
}

#[cfg(not(windows))]
fn opens_with(_ext: &str) -> Option<String> { None }

#[tauri::command]
pub fn default_editor_status() -> DefaultEditorStatus {
    let me = std::env::current_exe().ok().and_then(|p| p.to_str().map(String::from)).unwrap_or_default();
    let mine = |ext| SUPPORTED && opens_with(ext).is_some_and(|program| same_program(&program, &me));
    DefaultEditorStatus { supported: SUPPORTED, txt: mine(".txt"), md: mine(".md") }
}

/// Opens Windows' own page, where the user makes the choice.
#[tauri::command]
pub fn default_editor_open_settings(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt as _;
    if !SUPPORTED { return Err("Available in the installed app on Windows.".into()); }
    app.opener().open_url(SETTINGS_PAGE, None::<&str>).map_err(|_| "Couldn't open Windows Settings.".to_string())
}

/// Lists Notiq among the apps Windows can make a default (the uninstaller removes these).
#[cfg(windows)]
pub fn register(hkcu: &winreg::RegKey) {
    const CAPABILITIES: &str = "Software\\Notiq\\Capabilities";
    let Ok((caps, _)) = hkcu.create_subkey(CAPABILITIES) else { return };
    let _ = caps.set_value("ApplicationName", &"Notiq");
    let _ = caps.set_value("ApplicationDescription", &"Notes, text and code editor");
    if let Ok((files, _)) = caps.create_subkey("FileAssociations") {
        for ext in [".txt", ".md", ".markdown"] {
            let _ = files.set_value(ext, &"Notiq.Note");
        }
    }
    if let Ok((apps, _)) = hkcu.create_subkey("Software\\RegisteredApplications") {
        let _ = apps.set_value("Notiq", &CAPABILITIES);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_same_program_whatever_the_case_and_never_an_empty_one() {
        assert!(same_program(r"C:\Apps\Notiq\notiq.exe", r"c:\apps\notiq\Notiq.EXE"));
        assert!(!same_program(r"C:\Windows\notepad.exe", r"C:\Apps\Notiq\notiq.exe"));
        assert!(!same_program("", ""));
    }

    #[test]
    fn a_development_build_does_not_offer_it() {
        let status = default_editor_status();
        assert!(!status.supported && !status.txt && !status.md);
    }

    #[cfg(windows)]
    #[test]
    fn windows_is_asked_which_program_opens_a_text_file() {
        assert!(opens_with(".txt").is_some_and(|p| p.to_lowercase().ends_with(".exe")));
        assert!(opens_with(".notiq-no-such-extension").map_or(true, |p| !p.to_lowercase().contains("notiq")));
    }
}
