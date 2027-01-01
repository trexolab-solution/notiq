//! The app's own settings. No secrets. A file that is missing, damaged or holds a value that isn't offered gives the
//! default for it, and every default is the stricter choice.

use serde::{Deserialize, Serialize};

pub const AUTO_LOCK_CHOICES: [u32; 4] = [30, 60, 300, 900];
pub const CLIPBOARD_CHOICES: [u32; 3] = [15, 30, 60];
pub const THEMES: [&str; 3] = ["system", "light", "dark"];

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// Seconds without a touch after which the vault locks.
    pub auto_lock_s: u32,
    /// Lock as soon as the app leaves the screen (another app, home, screen off).
    pub lock_on_background: bool,
    /// Seconds after which a copied value is taken off the clipboard.
    pub clipboard_s: u32,
    pub verify_secrets: bool,
    pub theme: String,
    /// Fetch website icons for the list. Each site asked learns this phone's address.
    pub site_icons: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Settings { verify_secrets: false, auto_lock_s: 60, lock_on_background: true, clipboard_s: 30, theme: "system".into(), site_icons: false }
    }
}

impl Settings {
    pub fn is_offered(&self) -> bool {
        AUTO_LOCK_CHOICES.contains(&self.auto_lock_s) && CLIPBOARD_CHOICES.contains(&self.clipboard_s) && THEMES.contains(&self.theme.as_str())
    }

    /// What is stored, with anything not offered replaced by its default.
    pub fn parse(bytes: &[u8]) -> Settings {
        let mut s: Settings = serde_json::from_slice(bytes).unwrap_or_default();
        let d = Settings::default();
        if !AUTO_LOCK_CHOICES.contains(&s.auto_lock_s) {
            s.auto_lock_s = d.auto_lock_s;
        }
        if !CLIPBOARD_CHOICES.contains(&s.clipboard_s) {
            s.clipboard_s = d.clipboard_s;
        }
        if !THEMES.contains(&s.theme.as_str()) {
            s.theme = d.theme;
        }
        s
    }
}
