//! The rules a share file carries. A file of its own so the phone's vault core (`mobile/core`) reads the database
//! with the very same type.

use serde::{Deserialize, Serialize};

/// The most imports one share file can allow.
pub const MAX_IMPORTS_LIMIT: u32 = 100;
/// How long imported items may live: at least an hour, at most a year.
pub const MIN_ITEM_LIFE_HOURS: u32 = 1;
pub const MAX_ITEM_LIFE_HOURS: u32 = 365 * 24;
pub(crate) const HOUR_MS: u64 = 3_600_000;

/// The rules of a share file, kept (sealed) inside it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct SharePolicy {
    /// 32 hex chars, random per share file: what an importing vault remembers to count imports.
    pub share_id: String,
    /// Unix ms when the file was made.
    pub created_at: u64,
    /// How many times the file may be imported.
    pub max_imports: u32,
    /// The file can't be imported after this time (Unix ms); `None` = no end.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub valid_until: Option<u64>,
    /// Imported items destroy themselves this long after the import (ms); `None` = they stay (or `item_until` applies).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub item_life_ms: Option<u64>,
    /// Imported items destroy themselves at this moment (Unix ms), whenever they were imported, instead of a length of
    /// time after the import. Never together with `item_life_ms`. A moment is the same everywhere: it is shown in the
    /// receiver's own time zone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub item_until: Option<u64>,
    /// The file is deleted after its last import.
    #[serde(default)]
    pub delete_file: bool,
}

impl SharePolicy {
    /// Checks the shape of a policy, whatever the time: what a file that was made carries must always pass it.
    pub fn validate_shape(&self) -> Result<(), String> {
        if self.share_id.len() != 32 || !self.share_id.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("The share id isn't valid.".into());
        }
        if self.max_imports == 0 || self.max_imports > MAX_IMPORTS_LIMIT {
            return Err(format!("It can be imported between 1 and {MAX_IMPORTS_LIMIT} times."));
        }
        if let Some(ms) = self.item_life_ms {
            let hours = ms / HOUR_MS;
            if ms % HOUR_MS != 0 || hours < MIN_ITEM_LIFE_HOURS as u64 || hours > MAX_ITEM_LIFE_HOURS as u64 {
                return Err("Imported items can last from 1 hour to 1 year.".into());
            }
        }
        if self.item_life_ms.is_some() && self.item_until.is_some() {
            return Err("Items are removed either after a set time or at a date and time, not both.".into());
        }
        Ok(())
    }

    /// Checks a policy made for `now` (Unix ms) before a file is written: its shape, and that the times are ahead
    /// (the end of the file, and the moment the items go: at most a year away).
    pub fn validate(&self, now: u64) -> Result<(), String> {
        self.validate_shape()?;
        if self.valid_until.is_some_and(|t| t <= now) {
            return Err("The end date has to be in the future.".into());
        }
        if let Some(t) = self.item_until {
            if t <= now {
                return Err("The time the items are removed has to be in the future.".into());
            }
            if t > now.saturating_add(MAX_ITEM_LIFE_HOURS as u64 * HOUR_MS) {
                return Err("The time the items are removed can be at most 1 year ahead.".into());
            }
        }
        Ok(())
    }
}
