//! What the phone shows of an unlocked vault.
//!
//! One function turns an entry into its fields ([`fields_of`]); what leaves this module is made from it:
//!  * [`items`]: the list. Names and the non-secret line under them. No secret, no note text.
//!  * [`detail`]: one entry. A secret field is there **without** its value.
//!  * [`value_of`]: one field's value, asked for by name: to show it, or to copy it.
//!
//! Entries are known by their id: after a merge two entries can share a path. The entry formats are the desktop's
//! (`src/lib/loginEntry.ts`, `secretEntry.ts`); anything that can't be understood is shown as nothing, never as raw
//! text, since the raw text holds the secrets.

use serde::Serialize;
use serde_json::Value;
use zeroize::Zeroizing;

use crate::vault_db::{Db, Entry};

/// A row of the list.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub id: String,
    pub kind: String,
    pub title: String,
    /// The line under the title: user name, host, … Never a secret.
    pub subtitle: String,
    pub folder: String,
    /// The host of a login's main website ("" without one), to group the logins of one site.
    pub site: String,
    /// What the search looks through, lower case. Never a secret.
    pub search: String,
    pub has_totp: bool,
    pub has_passkey: bool,
    pub starred: bool,
}

/// What is said about a login's passkey. Never its private key, nor the ids a site knows it by.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Passkey {
    /// The website it signs in to.
    pub site: String,
    pub user: String,
    /// `YYYY-MM-DD`, or "" when not known.
    pub created: String,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Field {
    /// What [`value_of`] is asked with.
    pub key: String,
    pub label: String,
    pub secret: bool,
    pub multiline: bool,
    /// `None` for a secret field: ask [`value_of`] when the user wants to see it.
    pub value: Option<String>,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Detail {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub folder: String,
    pub fields: Vec<Field>,
    pub passkeys: Vec<Passkey>,
    pub has_totp: bool,
    pub updated_ms: u64,
    /// Said instead of, or besides, the fields: what the phone doesn't show.
    pub notice: Option<String>,
}

/// A field with its value, secret or not. Never leaves this module as it is.
struct Raw {
    key: String,
    label: String,
    secret: bool,
    multiline: bool,
    value: Zeroizing<String>,
}

const MAX_CUSTOM: usize = 100;
const MAX_CODES: usize = 200;
const MAX_PASSKEYS: usize = 50;
const MAX_PASSKEY_TEXT: usize = 256;

/// The passkeys of a login that name a website, as the desktop keeps them (`src/lib/passkeyEntry.ts`).
fn passkeys_of(e: &Entry) -> Vec<Passkey> {
    if !e.ext.eq_ignore_ascii_case("login") {
        return Vec::new();
    }
    let Some(v) = json_of(e) else { return Vec::new() };
    let Some(list) = v.get("passkeys").and_then(Value::as_array) else { return Vec::new() };
    let clean = |p: &Value, key: &str| plain(p, key).chars().filter(|c| !c.is_control()).take(MAX_PASSKEY_TEXT).collect::<String>();
    list.iter()
        .filter_map(|p| {
            let site = clean(p, "rpId");
            let created = p.get("created").and_then(Value::as_i64).filter(|ms| *ms > 0).and_then(day_of).unwrap_or_default();
            (!site.is_empty()).then(|| Passkey { site, user: clean(p, "userName"), created })
        })
        .take(MAX_PASSKEYS)
        .collect()
}

/// (field, label, secret, more than one line) of the structured kinds, in the desktop's order. `notes` is added to all.
type Schema = &'static [(&'static str, &'static str, bool, bool)];

fn schema(kind: &str) -> Option<Schema> {
    Some(match kind {
        "ssh" => &[
            ("host", "Host or IP", false, false),
            ("port", "Port", false, false),
            ("username", "Username", false, false),
            ("password", "Password", true, false),
            ("privateKey", "Private key", true, true),
            ("passphrase", "Key passphrase", true, false),
            ("publicKey", "Public key", false, true),
            ("jump", "Jump host", false, false),
            ("fingerprint", "Host key fingerprint", false, false),
        ],
        "secret" => &[
            ("service", "Service", false, false),
            ("key", "Key / token", true, true),
            ("env", "Env variable name", false, false),
        ],
        "card" => &[
            ("cardholder", "Cardholder name", false, false),
            ("number", "Card number", true, false),
            ("expiry", "Expiry (MM/YY)", false, false),
            ("cvv", "Security code (CVV)", true, false),
            ("pin", "PIN", true, false),
            ("zip", "Billing ZIP / postcode", false, false),
        ],
        "wifi" => &[
            ("ssid", "Network name (SSID)", false, false),
            ("security", "Security", false, false),
            ("password", "Password", true, false),
            ("hidden", "Hidden network", false, false),
        ],
        "database" => &[
            ("type", "Type", false, false),
            ("database", "Database name", false, false),
            ("host", "Host or IP", false, false),
            ("port", "Port", false, false),
            ("username", "Username", false, false),
            ("password", "Password", true, false),
            ("connectionString", "Connection string", true, true),
        ],
        "cloud" => &[
            ("provider", "Provider", false, false),
            ("account", "Account or project ID", false, false),
            ("console", "Console address", false, false),
            ("region", "Region", false, false),
            ("username", "Username or email", false, false),
            ("password", "Password", true, false),
            ("accessKeyId", "Access key ID", false, false),
            ("secretAccessKey", "Secret access key", true, true),
        ],
        "license" => &[
            ("product", "Product", false, false),
            ("version", "Version or plan", false, false),
            ("licenseKey", "License key", true, true),
            ("licensedTo", "Licensed to", false, false),
            ("email", "Registered email", false, false),
            ("purchased", "Bought on", false, false),
            ("renews", "Renews or ends on", false, false),
            ("website", "Website", false, false),
        ],
        "wallet" => &[
            ("network", "Network or coin", false, false),
            ("app", "Wallet app or device", false, false),
            ("address", "Public address", false, false),
            ("seedPhrase", "Recovery phrase", true, true),
            ("privateKey", "Private key", true, true),
            ("password", "Wallet password or PIN", true, false),
            ("passphrase", "Extra passphrase", true, false),
        ],
        // Certificate and key files: the phone shows the entry's fields; the files themselves stay on the PCs.
        "cert" => &[
            ("password", "File password", true, false),
            ("alias", "Alias name", false, false),
            ("keyPassword", "Key password", true, false),
            ("usedFor", "Used for", false, false),
        ],
        "identity" => &[
            ("name", "Full name", false, false),
            ("email", "Email", false, false),
            ("phone", "Phone", false, false),
            ("address1", "Address line 1", false, false),
            ("address2", "Address line 2", false, false),
            ("city", "City", false, false),
            ("state", "State / province", false, false),
            ("postal", "PIN / ZIP code", false, false),
            ("country", "Country", false, false),
        ],
        _ => return None,
    })
}

/// Kinds whose content is JSON made by Notiq.
fn structured(kind: &str) -> bool {
    kind == "login" || kind == "codes" || schema(kind).is_some()
}

/// Kinds the phone can't show; their content is never turned into fields.
fn unsupported(kind: &str) -> bool {
    matches!(kind, "excalidraw" | "whiteboard")
}

fn text(v: &Value, key: &str) -> Zeroizing<String> {
    Zeroizing::new(v.get(key).and_then(Value::as_str).unwrap_or("").to_string())
}

fn plain(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or("").trim().to_string()
}

struct Fields(Vec<Raw>);

impl Fields {
    fn push(&mut self, key: impl Into<String>, label: impl Into<String>, secret: bool, multiline: bool, value: Zeroizing<String>) {
        if !value.trim().is_empty() {
            self.0.push(Raw { key: key.into(), label: label.into(), secret, multiline, value });
        }
    }
}

fn custom_fields(out: &mut Fields, v: &Value) {
    let Some(list) = v.get("custom").and_then(Value::as_array) else { return };
    for (i, f) in list.iter().take(MAX_CUSTOM).enumerate() {
        let label = plain(f, "label");
        let label = if label.is_empty() { format!("Field {}", i + 1) } else { label };
        let secret = f.get("secret").and_then(Value::as_bool).unwrap_or(false);
        let value = text(f, "value");
        let multiline = value.contains('\n');
        out.push(format!("custom-{i}"), label, secret, multiline, value);
    }
}

/// Backup codes: a list of `{code, used}`, or of plain strings.
fn code_fields(out: &mut Fields, list: Option<&Value>) {
    let Some(list) = list.and_then(Value::as_array) else { return };
    for (i, c) in list.iter().take(MAX_CODES).enumerate() {
        let code = c.as_str().map(|s| Zeroizing::new(s.to_string())).unwrap_or_else(|| text(c, "code"));
        let used = c.get("used").and_then(Value::as_bool).unwrap_or(false);
        let label = format!("Backup code {}{}", i + 1, if used { " (used)" } else { "" });
        out.push(format!("code-{i}"), label, true, false, code);
    }
}

/// The parsed JSON of a structured entry, or `None` when it can't be understood.
fn json_of(e: &Entry) -> Option<Value> {
    serde_json::from_str::<Value>(&e.content).ok().filter(Value::is_object)
}

/// Looks like one of Notiq's structured entries: a JSON object with a `kind`, or with `fields` or a version. A kind
/// this app doesn't know (from a newer desktop) must not come out as a "note", secrets and all.
fn looks_structured(content: &str) -> bool {
    let Ok(Value::Object(o)) = serde_json::from_str::<Value>(content) else { return false };
    o.get("kind").is_some_and(Value::is_string) || o.contains_key("fields") || (o.contains_key("v") && o.contains_key("title"))
}

fn fields_of(e: &Entry) -> (Vec<Raw>, Option<String>) {
    let mut out = Fields(Vec::new());
    let lower = e.ext.to_ascii_lowercase();
    let kind = lower.as_str();
    if unsupported(kind) {
        return (out.0, Some("This kind of item opens in Notiq on a PC.".into()));
    }
    if !structured(kind) {
        if looks_structured(&e.content) {
            return (out.0, Some("This kind of item is newer than the phone app. Open it in Notiq on a PC.".into()));
        }
        out.push("text", "Note", false, true, Zeroizing::new(e.content.clone()));
        let notice = out.0.is_empty().then(|| "This note is empty.".to_string());
        return (out.0, notice);
    }
    let Some(v) = json_of(e) else {
        return (out.0, Some("This entry couldn't be read on the phone. Open it in Notiq on a PC.".into()));
    };
    let mut notice = None;
    if kind == "login" {
        out.push("username", "Username", false, false, text(&v, "username"));
        out.push("password", "Password", true, false, text(&v, "password"));
        out.push("url", "Website", false, false, text(&v, "url"));
        if let Some(urls) = v.get("urls").and_then(Value::as_array) {
            for (i, u) in urls.iter().take(20).enumerate() {
                out.push(format!("url-{i}"), "Other website", false, false, Zeroizing::new(u.as_str().unwrap_or("").to_string()));
            }
        }
        custom_fields(&mut out, &v);
        code_fields(&mut out, v.get("recovery"));
        out.push("notes", "Notes", false, true, text(&v, "notes"));
        if v.get("passkeys").and_then(Value::as_array).is_some_and(|p| !p.is_empty()) {
            notice = Some("This login has a passkey. Signing in with a passkey works on a PC only.".into());
        }
    } else if kind == "codes" {
        out.push("service", "Service", false, false, text(&v, "service"));
        code_fields(&mut out, v.get("codes"));
        out.push("notes", "Notes", false, true, text(&v, "notes"));
    } else {
        let empty = Value::Null;
        let fields = v.get("fields").unwrap_or(&empty);
        for (key, label, secret, multiline) in schema(kind).unwrap_or(&[]) {
            let value = if *key == "hidden" {
                Zeroizing::new(if plain(fields, key) == "true" { "Yes".into() } else { String::new() })
            } else {
                text(fields, key)
            };
            out.push(*key, *label, *secret, *multiline, value);
        }
        if kind == "ssh" {
            // Extra key files: a JSON list kept as text.
            let files = text(fields, "keyFiles");
            if let Ok(Value::Array(list)) = serde_json::from_str::<Value>(&files) {
                for (i, f) in list.iter().take(20).enumerate() {
                    let name = plain(f, "name");
                    let name = if name.is_empty() { format!("Key file {}", i + 1) } else { name };
                    out.push(format!("keyfile-{i}"), name, true, true, text(f, "value"));
                }
            }
        }
        if kind == "cert" {
            cert_fields(&mut out, &text(fields, "certDetails"));
            notice = Some("The files of this entry open in Notiq on a PC.".into());
        }
        custom_fields(&mut out, &v);
        out.push("notes", "Notes", false, true, text(fields, "notes"));
    }
    (out.0, notice)
}

/// What a PC read from the entry's certificate files: a JSON list kept as text.
fn cert_fields(out: &mut Fields, details: &str) {
    let Ok(Value::Array(files)) = serde_json::from_str::<Value>(details) else { return };
    let certs = files.iter().take(20).filter_map(|f| f.get("certs").and_then(Value::as_array)).flatten();
    for (i, cert) in certs.take(20).enumerate() {
        let n = if i == 0 { String::new() } else { format!(" ({})", i + 1) };
        for (key, label) in [("subject", "Issued to"), ("sha1", "SHA-1"), ("sha256", "SHA-256")] {
            out.push(format!("cert-{i}-{key}"), format!("{label}{n}"), false, true, text(cert, key));
        }
        if let Some(until) = cert.get("notAfterMs").and_then(Value::as_i64).and_then(day_of) {
            out.push(format!("cert-{i}-until"), format!("Valid until{n}"), false, false, Zeroizing::new(until));
        }
    }
}

/// The UTC date of a time in milliseconds, as `YYYY-MM-DD` (Howard Hinnant's days-to-date arithmetic).
fn day_of(ms: i64) -> Option<String> {
    if !(0..=253_402_300_799_000).contains(&ms) {
        return None;
    }
    let z = ms / 86_400_000 + 719_468;
    let era = z / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    Some(format!("{year:04}-{month:02}-{day:02}"))
}

/// The secret of a login's 2-step codes, if it has a usable one.
pub(crate) fn has_totp(e: &Entry) -> bool {
    crate::vault_totp::has_totp(&e.ext, &e.content)
}

fn split_path(path: &str) -> (String, String) {
    let (folder, file) = path.rsplit_once('/').unwrap_or(("", path));
    let name = file.strip_suffix(".nqv").unwrap_or(file);
    (folder.to_string(), name.to_string())
}

fn host_of(url: &str) -> String {
    let rest = url.trim().split_once("://").map_or(url.trim(), |(_, r)| r);
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    authority.rsplit_once('@').map_or(authority, |(_, h)| h).to_lowercase()
}

/// The line under a title, and extra words the search should find. Only fields that are not secret.
fn subtitle_of(e: &Entry) -> (String, String) {
    let Some(v) = structured(&e.ext).then(|| json_of(e)).flatten() else { return Default::default() };
    let empty = Value::Null;
    let f = v.get("fields").unwrap_or(&empty);
    let join = |parts: &[String]| parts.iter().filter(|p| !p.is_empty()).cloned().collect::<Vec<_>>().join(" ");
    match e.ext.as_str() {
        "login" => {
            let user = plain(&v, "username");
            let mut hosts = vec![host_of(&plain(&v, "url"))];
            if let Some(urls) = v.get("urls").and_then(Value::as_array) {
                hosts.extend(urls.iter().filter_map(Value::as_str).take(20).map(host_of));
            }
            let shown = if user.is_empty() { hosts[0].clone() } else { user.clone() };
            (shown, join(&[user, join(&hosts)]))
        }
        "ssh" => {
            let (user, host) = (plain(f, "username"), plain(f, "host"));
            let shown = if user.is_empty() { host.clone() } else if host.is_empty() { user.clone() } else { format!("{user}@{host}") };
            (shown.clone(), shown)
        }
        "card" => {
            // The last four digits, as on a receipt.
            let digits: Vec<char> = plain(f, "number").chars().filter(char::is_ascii_digit).collect();
            let last = if digits.len() >= 8 { format!("ending {}", digits[digits.len() - 4..].iter().collect::<String>()) } else { String::new() };
            let holder = plain(f, "cardholder");
            (if last.is_empty() { holder.clone() } else { last.clone() }, join(&[holder, last]))
        }
        "wifi" => (plain(f, "ssid"), plain(f, "ssid")),
        "database" => {
            let (host, name) = (plain(f, "host"), plain(f, "database"));
            let shown = if host.is_empty() { name.clone() } else { host.clone() };
            (shown, join(&[host, name]))
        }
        "cloud" => (plain(f, "provider"), join(&[plain(f, "provider"), plain(f, "account")])),
        "license" => (plain(f, "product"), join(&[plain(f, "product"), plain(f, "licensedTo")])),
        "wallet" => (plain(f, "network"), join(&[plain(f, "network"), plain(f, "app")])),
        "cert" => (plain(f, "usedFor"), join(&[plain(f, "usedFor"), plain(f, "alias")])),
        "identity" => {
            let (name, email) = (plain(f, "name"), plain(f, "email"));
            (if email.is_empty() { name.clone() } else { email.clone() }, join(&[name, email]))
        }
        "secret" => (plain(f, "service"), plain(f, "service")),
        "codes" => (plain(&v, "service"), plain(&v, "service")),
        _ => Default::default(),
    }
}

fn site_of(e: &Entry) -> String {
    if e.ext != "login" {
        return String::new();
    }
    json_of(e).map(|v| host_of(&plain(&v, "url"))).unwrap_or_default()
}

/// A live entry that is a file, by id.
pub(crate) fn entry<'a>(db: &'a Db, id: &str) -> Option<&'a Entry> {
    db.entries.get(id).filter(|e| e.is_live() && !e.dir)
}

/// Everything the vault shows, sorted by title. Folders, deleted entries and the recycle bin are left out.
pub fn items(db: &Db) -> Vec<Item> {
    let mut out: Vec<Item> = db
        .entries
        .values()
        .filter(|e| e.is_live() && !e.dir)
        .map(|e| {
            let (folder, title) = split_path(&e.path);
            let (subtitle, words) = subtitle_of(e);
            let search = format!("{title} {folder} {words} {}", e.tags.join(" ")).to_lowercase();
            Item { id: e.id.clone(), kind: e.ext.clone(), title, subtitle, folder, site: site_of(e), search, has_totp: has_totp(e), has_passkey: !passkeys_of(e).is_empty(), starred: e.starred }
        })
        .collect();
    out.sort_by(|a, b| a.title.to_lowercase().cmp(&b.title.to_lowercase()).then_with(|| a.id.cmp(&b.id)));
    out
}

pub fn detail(db: &Db, id: &str) -> Option<Detail> {
    let e = entry(db, id)?;
    let (folder, title) = split_path(&e.path);
    let (raw, notice) = fields_of(e);
    let fields = raw
        .into_iter()
        .map(|r| Field { value: (!r.secret).then(|| r.value.to_string()), key: r.key, label: r.label, secret: r.secret, multiline: r.multiline })
        .collect();
    Some(Detail { id: e.id.clone(), kind: e.ext.clone(), title, folder, fields, passkeys: passkeys_of(e), has_totp: has_totp(e), updated_ms: e.updated, notice })
}

/// One field's value.
pub fn value_of(db: &Db, id: &str, key: &str) -> Option<Zeroizing<String>> {
    fields_of(entry(db, id)?).0.into_iter().find(|r| r.key == key).map(|r| r.value)
}
