//! 2-step codes (RFC 6238). A file of its own so the phone's vault core (`mobile/core`) compiles the same code.

use serde::{Deserialize, Serialize};

/// TOTP step in seconds (RFC 6238 default; the same as `totpCode` in src/lib/loginEntry.ts).
pub const TOTP_PERIOD: u64 = 30;
const TOTP_DIGITS: u32 = 6;

/// RFC 4648 base32, case-insensitive; whitespace, `-` and `=` are ignored (same rules as the
/// frontend's `base32Decode`). `None` for an empty or invalid secret.
pub fn base32_decode(s: &str) -> Option<zeroize::Zeroizing<Vec<u8>>> {
    const A: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let mut out = zeroize::Zeroizing::new(Vec::with_capacity(s.len() * 5 / 8));
    let (mut bits, mut val) = (0u32, 0u32);
    for ch in s.chars().filter(|c| !c.is_whitespace() && *c != '-' && *c != '=') {
        let up = ch.to_ascii_uppercase();
        let i = A.iter().position(|&a| a as char == up)? as u32;
        val = ((val << 5) | i) & 0xffff;
        bits += 5;
        if bits >= 8 {
            out.push(((val >> (bits - 8)) & 0xff) as u8);
            bits -= 8;
        }
    }
    if out.is_empty() { None } else { Some(out) }
}

/// RFC 6238 code (HMAC-SHA1, 6 digits, 30 s) for `secret` at `unix_secs`. `None` if the secret is invalid.
pub fn totp_at(secret: &str, unix_secs: u64) -> Option<String> {
    let key = base32_decode(secret)?;
    let counter = unix_secs / TOTP_PERIOD;
    let k = ring::hmac::Key::new(ring::hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY, &key);
    let tag = ring::hmac::sign(&k, &counter.to_be_bytes());
    let h = tag.as_ref();
    let o = (h[h.len() - 1] & 15) as usize;
    let bin = u32::from_be_bytes([h[o] & 0x7f, h[o + 1], h[o + 2], h[o + 3]]);
    Some(format!("{:0width$}", bin % 10u32.pow(TOTP_DIGITS), width = TOTP_DIGITS as usize))
}

/// Whole seconds left in the TOTP step that contains `unix_secs` (1..=30).
pub fn totp_remaining(unix_secs: u64) -> u64 {
    TOTP_PERIOD - unix_secs % TOTP_PERIOD
}

/// Reads only the `totp` field of a login's JSON (password, notes, … are skipped by serde).
fn login_totp_secret(content: &str) -> Option<zeroize::Zeroizing<String>> {
    #[derive(Deserialize, Default)]
    struct Login {
        #[serde(default)]
        totp: String,
    }
    let l: Login = serde_json::from_str(content).ok()?;
    let s = zeroize::Zeroizing::new(l.totp);
    if s.trim().is_empty() { None } else { Some(s) }
}

/// Does this entry have a usable 2FA secret? (For the index flag; never returns the secret.)
pub fn has_totp(ext: &str, content: &str) -> bool {
    ext == "login" && login_totp_secret(content).is_some_and(|s| base32_decode(&s).is_some())
}

/// The current code of one login: what `quick_search_totp` returns.
#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct TotpNow {
    pub code: String,
    /// Seconds the code is still valid (1..=30).
    pub remaining: u64,
    pub period: u64,
}

/// The code of a login's 2FA secret at `unix_ms`, or `None` (not a login / no or bad secret).
pub fn totp_now(ext: &str, content: &str, unix_ms: u64) -> Option<TotpNow> {
    if ext != "login" {
        return None;
    }
    let secs = unix_ms / 1000;
    let code = totp_at(&login_totp_secret(content)?, secs)?;
    Some(TotpNow { code, remaining: totp_remaining(secs), period: TOTP_PERIOD })
}
