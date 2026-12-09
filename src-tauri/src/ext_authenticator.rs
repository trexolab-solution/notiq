//! The extension's own authenticator: 2-step codes for sites that have no saved login in the vault.
//!
//! Unlike the Codes of a vault login, these are not in the vault and never sync. The extension keeps each one only as
//! a sealed blob in its own storage; the app is the only one that can open it, and only while the vault is unlocked:
//! the seal key comes from the vault key (HKDF-SHA256), so a blob from another vault (or a copied profile) is
//! useless. The extension never holds a seed in the clear. Nothing is stored here in the app.
//!
//! * `{op:"ext_totp_add", host, uri?|seed?, name?, digits?, period?, algo?}` → `{ok:true, sealed, title, issuer, account}`
//!   | `{error}`: checks the input, refuses a site whose login is already in the vault (`login_exists`: add the code
//!   to that login instead), and returns the sealed blob for the extension to keep.
//! * `{op:"ext_totp_codes", items:[sealed…]}` → `{ok:true, codes:[{i, title, account, code, remaining, period, digits}],
//!   bad:[i…]}` | `{error}`: the current code of each blob that opens; `bad` lists those that don't.
//! * `{op:"ext_totp_seed", sealed}` → `{ok:true, seed, uri}` | `{error}`: the seed of one blob, to take it elsewhere.
//!
//! All three need an unlocked vault (`locked` otherwise), show no window, and are rate limited.

use std::collections::VecDeque;
use std::sync::{Mutex, OnceLock};

use base64::Engine;
use hkdf::Hkdf;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::Sha256;
use zeroize::Zeroizing;

use crate::vault::VaultState;
use crate::vault_core::{self, VaultKey, KEY_LEN, VAULT_ID_LEN};

/// Most codes the extension may keep.
pub const MAX_ITEMS: usize = 50;
/// Longest sealed blob (base64url text) accepted.
const MAX_SEALED: usize = 2048;
/// Longest seed accepted (base32 characters).
const MAX_SEED: usize = 128;
const SALT: &[u8] = b"notiq-ext-authenticator-v1";
const AAD: &[u8] = b"notiq ext authenticator v1";
const RATE_WINDOW_MS: u64 = 60_000;
const CODES_RATE_MAX: usize = 30;
const EDIT_RATE_MAX: usize = 20;

fn b64() -> base64::engine::GeneralPurpose {
    base64::engine::general_purpose::URL_SAFE_NO_PAD
}

/// What a sealed blob holds.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
pub struct Secret {
    pub v: u8,
    /// Normalised base32.
    pub seed: String,
    pub digits: u32,
    pub period: u64,
    /// `SHA1`, `SHA256` or `SHA512`.
    pub algo: String,
    pub title: String,
    pub issuer: String,
    pub account: String,
}

fn algo_of(s: &str) -> Option<&'static str> {
    match s.trim().to_ascii_uppercase().replace('-', "").as_str() {
        "" | "SHA1" => Some("SHA1"),
        "SHA256" => Some("SHA256"),
        "SHA512" => Some("SHA512"),
        _ => None,
    }
}

/// A seed as the person typed or scanned it: upper case, without spaces, `-` or `=`. `None` unless it is base32 and
/// at least 16 characters (80 bits) long.
pub fn normalize_seed(s: &str) -> Option<String> {
    let t: String = s.chars().filter(|c| !c.is_whitespace() && !matches!(c, '-' | '=')).collect::<String>().to_ascii_uppercase();
    if t.len() < 16 || t.len() > MAX_SEED || !t.chars().all(|c| matches!(c, 'A'..='Z' | '2'..='7')) {
        return None;
    }
    Some(t)
}

fn digits_of(v: Option<u64>) -> Option<u32> {
    match v {
        None => Some(6),
        Some(d @ 6..=8) => Some(d as u32),
        _ => None,
    }
}

fn period_of(v: Option<u64>) -> Option<u64> {
    match v {
        None => Some(30),
        Some(p @ 10..=120) => Some(p),
        _ => None,
    }
}

/// The code at `unix_secs`, and the seconds it has left.
pub fn code_at(s: &Secret, unix_secs: u64) -> Option<(String, u64)> {
    let key = crate::vault_totp::base32_decode(&s.seed)?;
    let alg = match s.algo.as_str() {
        "SHA256" => ring::hmac::HMAC_SHA256,
        "SHA512" => ring::hmac::HMAC_SHA512,
        _ => ring::hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY,
    };
    let counter = unix_secs / s.period;
    let tag = ring::hmac::sign(&ring::hmac::Key::new(alg, &key), &counter.to_be_bytes());
    let h = tag.as_ref();
    let o = (h[h.len() - 1] & 15) as usize;
    let bin = u32::from_be_bytes([h[o] & 0x7f, h[o + 1], h[o + 2], h[o + 3]]);
    let code = format!("{:0width$}", bin % 10u32.pow(s.digits), width = s.digits as usize);
    Some((code, s.period - unix_secs % s.period))
}

fn seal_key(key: &VaultKey, vault_id: &[u8; VAULT_ID_LEN]) -> Zeroizing<[u8; KEY_LEN]> {
    let hk = Hkdf::<Sha256>::new(Some(SALT), &key[..]);
    let mut out = Zeroizing::new([0u8; KEY_LEN]);
    hk.expand(vault_id, &mut *out).expect("32 bytes is a valid HKDF-SHA256 length");
    out
}

pub fn seal(key: &VaultKey, vault_id: &[u8; VAULT_ID_LEN], s: &Secret) -> Result<String, &'static str> {
    let json = Zeroizing::new(serde_json::to_vec(s).map_err(|_| "failed")?);
    let sealed = vault_core::seal_aad(&seal_key(key, vault_id), AAD, &json).map_err(|_| "failed")?;
    Ok(b64().encode(sealed))
}

/// `None` when the blob is damaged or was made with another vault.
pub fn open(key: &VaultKey, vault_id: &[u8; VAULT_ID_LEN], sealed: &str) -> Option<Secret> {
    if sealed.len() > MAX_SEALED {
        return None;
    }
    let raw = b64().decode(sealed).ok()?;
    let plain = vault_core::open_aad(&seal_key(key, vault_id), AAD, &raw).ok()?;
    let s: Secret = serde_json::from_slice(&plain).ok()?;
    (s.v == 1 && normalize_seed(&s.seed).is_some() && digits_of(Some(s.digits as u64)).is_some() && algo_of(&s.algo).is_some() && (10..=120).contains(&s.period)).then_some(s)
}

/// The `otpauth://` link of a code, for taking it to another app.
pub fn uri_of(s: &Secret) -> String {
    let enc = |t: &str| -> String {
        t.bytes().map(|b| if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
    };
    let label = if s.issuer.is_empty() { enc(&s.account) } else { format!("{}:{}", enc(&s.issuer), enc(&s.account)) };
    let mut uri = format!("otpauth://totp/{label}?secret={}", s.seed);
    if !s.issuer.is_empty() {
        uri.push_str(&format!("&issuer={}", enc(&s.issuer)));
    }
    if s.algo != "SHA1" {
        uri.push_str(&format!("&algorithm={}", s.algo));
    }
    if s.digits != 6 {
        uri.push_str(&format!("&digits={}", s.digits));
    }
    if s.period != 30 {
        uri.push_str(&format!("&period={}", s.period));
    }
    uri
}

/// What an `otpauth://totp/…` link says.
pub fn parse_uri(uri: &str) -> Result<Secret, &'static str> {
    use crate::autofill_scan::{clean, percent_decode};
    if uri.len() > 2048 {
        return Err("not_totp");
    }
    let lower = uri.to_ascii_lowercase();
    if lower.starts_with("otpauth-migration://") {
        return Err("migration");
    }
    let prefix = "otpauth://totp/";
    if !lower.starts_with(prefix) {
        return Err("not_totp");
    }
    let rest = &uri[prefix.len()..];
    let (label, query) = rest.split_once('?').unwrap_or((rest, ""));
    let (mut seed, mut issuer_param, mut algo, mut digits, mut period) = (None, None, None, None, None);
    for pair in query.split('&') {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        let v = percent_decode(v);
        match k.to_ascii_lowercase().as_str() {
            "secret" => seed = Some(v),
            "issuer" => issuer_param = Some(v),
            "algorithm" => algo = Some(v),
            "digits" => digits = v.parse::<u64>().ok().or(Some(0)),
            "period" => period = v.parse::<u64>().ok().or(Some(0)),
            _ => {}
        }
    }
    let seed = normalize_seed(&seed.ok_or("not_totp")?).ok_or("not_totp")?;
    let label = percent_decode(label);
    let (label_issuer, account) = match label.split_once(':') {
        Some((i, a)) => (Some(i.to_string()), a.to_string()),
        None => (None, label),
    };
    let issuer = clean(&issuer_param.filter(|i| !i.trim().is_empty()).or(label_issuer).unwrap_or_default());
    let account = clean(&account);
    Ok(Secret {
        v: 1,
        seed,
        digits: digits_of(digits).ok_or("unsupported")?,
        period: period_of(period).ok_or("unsupported")?,
        algo: algo_of(algo.as_deref().unwrap_or("")).ok_or("unsupported")?.to_string(),
        title: String::new(),
        issuer,
        account,
    })
}

/// The name shown for a code: what the person typed, else the issuer, else the account, else the site.
fn title_for(typed: &str, s: &Secret, host: &str) -> String {
    use crate::autofill_scan::clean;
    [clean(typed), s.issuer.clone(), s.account.clone(), host.to_string()].into_iter().find(|t| !t.is_empty()).unwrap_or_else(|| "2-step code".into())
}

/// Does a live login in the vault belong to this site (the same host, or one is a subdomain of the other)?
pub fn site_has_login<'a>(entries: impl Iterator<Item = &'a crate::vault_db::Entry>, host: &str) -> bool {
    let host = host.trim().trim_end_matches('.').to_ascii_lowercase();
    if host.is_empty() {
        return false;
    }
    let same = |h: &str| !h.is_empty() && (h == host || host.ends_with(&format!(".{h}")) || h.ends_with(&format!(".{host}")));
    entries.filter(|e| e.is_live() && !e.dir && e.ext == "login").any(|e| {
        let (_, urls) = crate::quick_search::index_fields(&e.ext, &e.content);
        urls.iter().any(|u| same(&crate::quick_search::host_of(u)))
    })
}

fn limiter(max: usize, which: &'static OnceLock<Mutex<VecDeque<u64>>>, now: u64) -> bool {
    let log = which.get_or_init(Default::default);
    crate::autofill_reuse::rate_ok(&mut log.lock().unwrap_or_else(|e| e.into_inner()), now, RATE_WINDOW_MS, max)
}
static CODES_LOG: OnceLock<Mutex<VecDeque<u64>>> = OnceLock::new();
static EDIT_LOG: OnceLock<Mutex<VecDeque<u64>>> = OnceLock::new();

fn str_of<'a>(req: &'a Value, k: &str, max: usize) -> Result<&'a str, &'static str> {
    match req.get(k) {
        None | Some(Value::Null) => Ok(""),
        Some(Value::String(s)) if s.len() <= max => Ok(s),
        _ => Err("bad_request"),
    }
}

/// Adds a code from a link (a scanned QR code) or from a typed seed, for the site `host`.
pub fn add(vault: &VaultState, req: &Value, now_ms: u64) -> Value {
    let Some((key, vid)) = vault.key_copy() else { return json!({ "error": "locked" }) };
    if !limiter(EDIT_RATE_MAX, &EDIT_LOG, now_ms) {
        return json!({ "error": "rate_limited" });
    }
    let run = || -> Result<Value, &'static str> {
        let host = str_of(req, "host", 253)?.to_string();
        let name = str_of(req, "name", 200)?;
        let uri = str_of(req, "uri", 2048)?;
        let seed = str_of(req, "seed", 512)?;
        let mut s = if !uri.trim().is_empty() {
            parse_uri(uri.trim())?
        } else {
            let seed = normalize_seed(seed).ok_or("bad_seed")?;
            let num = |k: &str| req.get(k).and_then(|v| v.as_u64());
            Secret {
                v: 1,
                seed,
                digits: digits_of(num("digits")).ok_or("unsupported")?,
                period: period_of(num("period")).ok_or("unsupported")?,
                algo: algo_of(str_of(req, "algo", 16)?).ok_or("unsupported")?.to_string(),
                title: String::new(),
                issuer: String::new(),
                account: String::new(),
            }
        };
        let taken = vault.with_db_quiet(|db, _, _, _| Ok((site_has_login(db.entries.values(), &host), false))).map_err(|_| "locked")?;
        if taken {
            return Err("login_exists");
        }
        s.title = title_for(name, &s, &host);
        let sealed = seal(&key, &vid, &s)?;
        Ok(json!({ "ok": true, "sealed": sealed, "title": s.title, "issuer": s.issuer, "account": s.account }))
    };
    run().unwrap_or_else(|e| json!({ "error": e }))
}

/// The current code of each sealed blob the extension sent.
pub fn codes(vault: &VaultState, req: &Value, now_ms: u64) -> Value {
    let Some((key, vid)) = vault.key_copy() else { return json!({ "error": "locked" }) };
    let Some(items) = req.get("items").and_then(|v| v.as_array()).filter(|a| a.len() <= MAX_ITEMS) else {
        return json!({ "error": "bad_request" });
    };
    if !limiter(CODES_RATE_MAX, &CODES_LOG, now_ms) {
        return json!({ "error": "rate_limited" });
    }
    let (mut rows, mut bad) = (vec![], vec![]);
    for (i, it) in items.iter().enumerate() {
        let shown = it.as_str().and_then(|t| open(&key, &vid, t)).and_then(|s| code_at(&s, now_ms / 1000).map(|(code, left)| (s, code, left)));
        match shown {
            Some((s, code, remaining)) => rows.push(json!({
                "i": i, "title": s.title, "account": s.account, "code": code, "remaining": remaining, "period": s.period, "digits": s.digits,
            })),
            None => bad.push(i),
        }
    }
    json!({ "ok": true, "codes": rows, "bad": bad })
}

/// The seed (and link) of one sealed blob.
pub fn seed(vault: &VaultState, req: &Value, now_ms: u64) -> Value {
    let Some((key, vid)) = vault.key_copy() else { return json!({ "error": "locked" }) };
    if !limiter(EDIT_RATE_MAX, &EDIT_LOG, now_ms) {
        return json!({ "error": "rate_limited" });
    }
    match req.get("sealed").and_then(|v| v.as_str()).and_then(|t| open(&key, &vid, t)) {
        Some(s) => json!({ "ok": true, "seed": s.seed, "uri": uri_of(&s) }),
        None => json!({ "error": "unreadable" }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key() -> (VaultKey, [u8; VAULT_ID_LEN]) {
        (Zeroizing::new([7u8; KEY_LEN]), [3u8; VAULT_ID_LEN])
    }

    fn secret() -> Secret {
        Secret { v: 1, seed: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ".into(), digits: 6, period: 30, algo: "SHA1".into(), title: "Acme".into(), issuer: "Acme".into(), account: "me@x.com".into() }
    }

    #[test]
    fn gives_the_rfc_6238_codes() {
        // RFC 6238 test seed "12345678901234567890" for SHA1, 8 digits.
        let mut s = secret();
        s.digits = 8;
        assert_eq!(code_at(&s, 59).unwrap().0, "94287082");
        assert_eq!(code_at(&s, 1111111109).unwrap().0, "07081804");
        assert_eq!(code_at(&s, 59).unwrap().1, 1);
        // The SHA256 and SHA512 seeds of the RFC are longer ("…1234567890123456789012" and 64 bytes).
        let sha256 = Secret { seed: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA".into(), algo: "SHA256".into(), digits: 8, ..secret() };
        assert_eq!(code_at(&sha256, 59).unwrap().0, "46119246");
        let sha512 = Secret { seed: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNA".into(), algo: "SHA512".into(), digits: 8, ..secret() };
        assert_eq!(code_at(&sha512, 59).unwrap().0, "90693936");
    }

    #[test]
    fn seals_and_opens_only_with_the_same_vault() {
        let (k, id) = key();
        let sealed = seal(&k, &id, &secret()).unwrap();
        assert!(!sealed.contains("GEZDGNBV"), "the seed is not in the clear");
        assert_eq!(open(&k, &id, &sealed), Some(secret()));
        assert_eq!(open(&Zeroizing::new([8u8; KEY_LEN]), &id, &sealed), None, "another key");
        assert_eq!(open(&k, &[4u8; VAULT_ID_LEN], &sealed), None, "another vault");
        let mut cut = sealed.clone();
        cut.pop();
        assert_eq!(open(&k, &id, &cut), None, "damaged");
        assert_eq!(open(&k, &id, "AAAA"), None);
        assert_eq!(open(&k, &id, &"A".repeat(5000)), None, "too long");
    }

    #[test]
    fn tidies_a_typed_seed() {
        assert_eq!(normalize_seed("gezd gnbv-gy3t qojq gezd gnbv gy3t qojq=").as_deref(), Some("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"));
        assert_eq!(normalize_seed("short"), None);
        assert_eq!(normalize_seed("0189018901890189"), None, "not base32");
        assert_eq!(normalize_seed(&"A".repeat(200)), None);
    }

    #[test]
    fn reads_otpauth_links_with_their_options() {
        let s = parse_uri("otpauth://totp/Acme:me%40x.com?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=Acme&digits=8&period=60&algorithm=SHA256").unwrap();
        assert_eq!((s.issuer.as_str(), s.account.as_str(), s.digits, s.period, s.algo.as_str()), ("Acme", "me@x.com", 8, 60, "SHA256"));
        assert_eq!(parse_uri("otpauth://totp/A:b?secret=GEZDGNBVGY3TQOJQ&digits=12"), Err("unsupported"));
        assert_eq!(parse_uri("otpauth://totp/A:b?secret=GEZDGNBVGY3TQOJQ&algorithm=MD5"), Err("unsupported"));
        assert_eq!(parse_uri("otpauth://hotp/A:b?secret=GEZDGNBVGY3TQOJQ"), Err("not_totp"));
        assert_eq!(parse_uri("otpauth://totp/A:b?secret=short"), Err("not_totp"));
        assert_eq!(parse_uri("otpauth-migration://offline?data=x"), Err("migration"));
        // A link made for taking a code elsewhere reads back the same.
        let back = parse_uri(&uri_of(&s)).unwrap();
        assert_eq!((back.seed, back.digits, back.period, back.algo), (s.seed, 8, 60, "SHA256".to_string()));
    }

    #[test]
    fn a_site_with_a_saved_login_is_not_taken() {
        let entry = |url: &str| -> crate::vault_db::Entry {
            let content = json!({ "title": "t", "url": url, "username": "u", "password": "p" }).to_string();
            serde_json::from_value(json!({ "id": "1", "path": "L/a.nqv", "ext": "login", "content": content, "updated": 1 })).unwrap()
        };
        let e = [entry("https://accounts.example.com/login")];
        assert!(site_has_login(e.iter(), "accounts.example.com"));
        assert!(site_has_login(e.iter(), "example.com"), "the site's parent");
        assert!(site_has_login(e.iter(), "www.accounts.example.com"), "a subdomain");
        assert!(!site_has_login(e.iter(), "other.org"));
        assert!(!site_has_login(e.iter(), "badexample.com"), "a longer name is not the same site");
        assert!(!site_has_login(e.iter(), ""));
    }
}
