//! Website icons for the list, used by the phone and (compiled a second time) by the desktop app. Off unless the user
//! turns them on: fetching one tells that site this device's address.
//!
//! Rules kept here:
//!  * the login's own site is asked, over HTTPS. Like a browser, the app then goes where that site sends it: a
//!    redirect, or the icon its home page names (often on the site's own file server under another domain). It never
//!    picks a third party itself, so no icon service learns the sites;
//!  * nothing is sent about the vault: no cookie, no user name, no referrer;
//!  * no address reserved for a home or company network, whether written as a number or reached through a name
//!    (a network that gives its own devices public IPv6 addresses can't be told apart; HTTPS still guards those);
//!  * only a small PNG, ICO or JPEG of sensible size is kept (never SVG, which can carry script).

use std::collections::BTreeMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use base64::Engine as _;
use futures_util::StreamExt as _;
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use serde::{Deserialize, Serialize};

/// Bytes an icon may have.
const MAX_BYTES: usize = 100 * 1024;
/// Pixels along an edge.
const MAX_EDGE: u32 = 1024;
/// Sites kept at most.
pub const MAX_SITES: usize = 500;
/// A site that gave an icon is asked again after this long; one that gave nothing (perhaps there was no network), sooner.
pub const AGAIN_AFTER_MS: u64 = 7 * 24 * 60 * 60 * 1000;
pub const RETRY_AFTER_MS: u64 = 24 * 60 * 60 * 1000;
/// All kept icons together, so the file stays small.
pub const MAX_TOTAL: usize = 4 * 1024 * 1024;
const PATHS: [&str; 2] = ["/apple-touch-icon.png", "/favicon.ico"];
/// How much of a home page is read to find the icon it names, and how many of those are tried.
const MAX_PAGE: usize = 200 * 1024;
const MAX_NAMED: usize = 3;
/// A site chooses its addresses and its links: both are bounded, so reading a page stays quick and small.
const MAX_ADDRESS: usize = 2048;
const MAX_LINKS_READ: usize = 20;
/// Everything asked for one site together.
const SITE_TIMEOUT: Duration = Duration::from_secs(12);
const TIMEOUT: Duration = Duration::from_secs(5);
const MAX_REDIRECTS: usize = 3;

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
pub struct SiteIcon {
    pub at_ms: u64,
    /// A `data:` address ready for the page; `None` when the site gave nothing usable.
    pub data: Option<String>,
}

/// By host name.
pub type SiteIcons = BTreeMap<String, SiteIcon>;

/// The host of a login's website address as kept in the entry ("" without one). A port stays on, and so is refused.
pub fn host_of(url: &str) -> String {
    let rest = url.trim().split_once("://").map_or(url.trim(), |(_, r)| r);
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    authority.rsplit_once('@').map_or(authority, |(_, h)| h).to_lowercase()
}

/// The sites that may have an icon, from the logins' hosts: allowed names, once each, at most as many as are kept.
pub fn known_hosts(hosts: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut known: Vec<String> = hosts.into_iter().filter(|h| host_allowed(h)).collect();
    known.sort();
    known.dedup();
    known.truncate(MAX_SITES);
    known
}

/// Which of the known sites should be asked now.
pub fn wanted(kept: &SiteIcons, known: Vec<String>, now_ms: u64) -> Vec<String> {
    known
        .into_iter()
        .filter(|h| {
            kept.get(h).is_none_or(|k| {
                let wait = if k.data.is_some() { AGAIN_AFTER_MS } else { RETRY_AFTER_MS };
                now_ms.saturating_sub(k.at_ms) >= wait
            })
        })
        .collect()
}

/// Adds what was fetched. `known` is sorted: sites whose logins are gone are forgotten, and the total stays bounded.
pub fn merge(kept: &mut SiteIcons, known: &[String], found: Vec<(String, Option<String>)>, now_ms: u64) {
    let is_known = |h: &String| known.binary_search(h).is_ok();
    kept.retain(|host, _| is_known(host));
    let mut total: usize = kept.values().filter_map(|k| k.data.as_ref().map(String::len)).sum();
    for (host, data) in found {
        if !is_known(&host) {
            continue;
        }
        // A site that gives nothing now keeps the icon it gave before.
        let old = kept.get(&host).and_then(|k| k.data.clone());
        total = total.saturating_sub(old.as_ref().map_or(0, String::len));
        let data = data.or(old).filter(|d| total + d.len() <= MAX_TOTAL);
        total += data.as_ref().map_or(0, String::len);
        kept.insert(host, SiteIcon { at_ms: now_ms, data });
    }
}

/// A public website's name: no numbers-only address, no port, nothing meant for a local network.
pub fn host_allowed(host: &str) -> bool {
    const LOCAL: [&str; 8] = ["local", "localhost", "internal", "lan", "home", "arpa", "test", "onion"];
    if host.len() > 253 || !host.contains('.') {
        return false;
    }
    let labels: Vec<&str> = host.split('.').collect();
    let well_formed = labels.iter().all(|l| {
        !l.is_empty() && l.len() <= 63 && !l.starts_with('-') && !l.ends_with('-') && l.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    });
    let last = labels.last().copied().unwrap_or("");
    // A last label with a letter in it also rules out every written-out IPv4 address.
    well_formed && last.bytes().any(|b| b.is_ascii_lowercase()) && !last.starts_with("0x") && !LOCAL.contains(&last)
}

/// An address that may be asked: HTTPS, the usual port, a public website's name, and no user name in it.
fn url_allowed(url: &reqwest::Url) -> bool {
    url.as_str().len() <= MAX_ADDRESS && url.scheme() == "https" && url.port().is_none() && url.username().is_empty() && url.password().is_none() && url.host_str().is_some_and(host_allowed)
}

/// An address on the open internet.
pub fn public_address(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, c, _] = v4.octets();
            !(v4.is_private() || v4.is_loopback() || v4.is_link_local() || v4.is_broadcast() || v4.is_documentation() || v4.is_multicast()
                || a == 0 || a >= 240 || (a == 100 && (64..128).contains(&b)) || (a == 198 && (b == 18 || b == 19)) || (a == 192 && b == 0 && c == 0) || (a == 192 && b == 88 && c == 99))
        }
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => public_address(IpAddr::V4(v4)),
            // Global unicast is 2000::/3; documentation and 6to4 (which wraps any IPv4) are left out.
            None => {
                let s = v6.segments();
                (s[0] & 0xe000) == 0x2000 && s[0] != 0x2002 && !(s[0] == 0x2001 && (s[1] == 0x0db8 || s[1] == 0)) && (s[0] & 0xfff0) != 0x3ff0
            }
        },
    }
}

/// Looks a name up and keeps only public addresses, so a name pointing into the local network is never connected to.
struct PublicOnly;

impl Resolve for PublicOnly {
    fn resolve(&self, name: Name) -> Resolving {
        Box::pin(async move {
            let found: Vec<SocketAddr> = tokio::net::lookup_host((name.as_str(), 0)).await?.filter(|a| public_address(a.ip())).collect();
            if found.is_empty() {
                return Err("no public address".into());
            }
            Ok(Box::new(found.into_iter()) as Addrs)
        })
    }
}

fn be32(b: &[u8]) -> u32 {
    u32::from_be_bytes([b[0], b[1], b[2], b[3]])
}

fn png_fits(b: &[u8]) -> bool {
    b.len() >= 24 && &b[12..16] == b"IHDR" && (1..=MAX_EDGE).contains(&be32(&b[16..20])) && (1..=MAX_EDGE).contains(&be32(&b[20..24]))
}

const PNG: &[u8] = b"\x89PNG\r\n\x1a\n";

/// The size written in a JPEG's frame header, read the way a decoder walks the file.
fn jpeg_fits(b: &[u8]) -> bool {
    let mut at = 2;
    while at + 1 < b.len() {
        if b[at] != 0xff {
            return false;
        }
        // Any number of fill bytes may stand before a marker.
        while at + 1 < b.len() && b[at + 1] == 0xff {
            at += 1;
        }
        let Some(&marker) = b.get(at + 1) else { return false };
        // Markers that stand alone have no length.
        if marker == 0x01 || (0xd0..=0xd9).contains(&marker) {
            at += 2;
            continue;
        }
        if marker == 0x00 || at + 4 > b.len() {
            return false;
        }
        let size = usize::from(u16::from_be_bytes([b[at + 2], b[at + 3]]));
        if size < 2 {
            return false;
        }
        if (0xc0..=0xcf).contains(&marker) && ![0xc4, 0xc8, 0xcc].contains(&marker) {
            let Some(frame) = b.get(at + 5..at + 9) else { return false };
            let height = u32::from(u16::from_be_bytes([frame[0], frame[1]]));
            let width = u32::from(u16::from_be_bytes([frame[2], frame[3]]));
            return (1..=MAX_EDGE).contains(&width) && (1..=MAX_EDGE).contains(&height);
        }
        at += 2 + size;
    }
    false
}

/// An ICO file's pictures; those stored as PNG must have a sensible size too (the others can't exceed 256).
fn ico_fits(b: &[u8]) -> bool {
    let count = usize::from(u16::from_le_bytes([b[4], b[5]]));
    if count == 0 || count > 32 || b.len() < 6 + count * 16 {
        return false;
    }
    (0..count).all(|i| {
        let entry = &b[6 + i * 16..22 + i * 16];
        let size = u32::from_le_bytes([entry[8], entry[9], entry[10], entry[11]]) as usize;
        let offset = u32::from_le_bytes([entry[12], entry[13], entry[14], entry[15]]) as usize;
        match offset.checked_add(size).and_then(|end| b.get(offset..end)) {
            Some(picture) if picture.starts_with(PNG) => png_fits(picture),
            // A bitmap: its header says its width, and twice its height.
            Some(picture) if picture.len() >= 12 => {
                let width = i32::from_le_bytes([picture[4], picture[5], picture[6], picture[7]]);
                let height = i32::from_le_bytes([picture[8], picture[9], picture[10], picture[11]]);
                (1..=256).contains(&width) && (1..=512).contains(&height.unsigned_abs())
            }
            _ => false,
        }
    })
}

/// What kind of picture the bytes are, if it is one that is kept.
pub fn picture_kind(b: &[u8]) -> Option<&'static str> {
    if b.len() > MAX_BYTES || b.len() < 12 {
        return None;
    }
    if b.starts_with(PNG) {
        return png_fits(b).then_some("image/png");
    }
    if b.starts_with(&[0xff, 0xd8, 0xff]) {
        return jpeg_fits(b).then_some("image/jpeg");
    }
    if b.starts_with(&[0, 0, 1, 0]) {
        return ico_fits(b).then_some("image/x-icon");
    }
    None
}

fn data_address(bytes: &[u8]) -> Option<String> {
    let kind = picture_kind(bytes)?;
    Some(format!("data:{kind};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

fn client() -> Option<reqwest::Client> {
    reqwest::Client::builder()
        .https_only(true)
        .timeout(TIMEOUT)
        // Nothing that says which app is asking.
        .user_agent("Mozilla/5.0 (Linux; Android)")
        .referer(false)
        // A proxy would do its own name lookup, past the check below.
        .no_proxy()
        .dns_resolver(Arc::new(PublicOnly))
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            let follow = attempt.previous().len() <= MAX_REDIRECTS && url_allowed(attempt.url());
            if follow { attempt.follow() } else { attempt.stop() }
        }))
        .build()
        .ok()
}

/// A successful answer's bytes, at most `limit` of them. `whole`: a longer answer counts as no answer.
async fn download(client: &reqwest::Client, url: reqwest::Url, limit: usize, whole: bool) -> Option<(reqwest::Url, Vec<u8>)> {
    if !url_allowed(&url) {
        return None;
    }
    let response = client.get(url).send().await.ok()?;
    if !response.status().is_success() || (whole && response.content_length().is_some_and(|n| n > limit as u64)) {
        return None;
    }
    let at = response.url().clone();
    let mut body = Vec::new();
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        body.extend_from_slice(&chunk.ok()?);
        if body.len() > limit {
            if whole {
                return None;
            }
            body.truncate(limit);
            break;
        }
    }
    Some((at, body))
}

/// One attribute of a tag's inside, such as `href`; names in any case, the value quoted or not.
fn attribute(tag: &str, name: &str) -> Option<String> {
    let mut rest = tag;
    while !rest.is_empty() {
        rest = rest.trim_start_matches(|c: char| c.is_ascii_whitespace() || c == '/');
        let end = rest.find(|c: char| c.is_ascii_whitespace() || c == '=' || c == '/').unwrap_or(rest.len());
        let (key, after) = rest.split_at(end);
        let after = after.trim_start();
        let Some(value) = after.strip_prefix('=').map(str::trim_start) else {
            if key.is_empty() {
                return None;
            }
            rest = after;
            continue;
        };
        let (found, next) = match value.chars().next() {
            Some(quote @ ('"' | '\'')) => value[1..].split_once(quote)?,
            _ => value.split_at(value.find(|c: char| c.is_ascii_whitespace()).unwrap_or(value.len())),
        };
        if key.eq_ignore_ascii_case(name) {
            return Some(found.replace("&amp;", "&"));
        }
        rest = next;
    }
    None
}

/// The icons a page names (`<link rel="… icon …">`), the larger "touch" ones first. SVG is not kept, so not asked.
fn named_icons(page: &str, at: &reqwest::Url) -> Vec<reqwest::Url> {
    let lower = page.to_ascii_lowercase();
    let mut found: Vec<(bool, reqwest::Url)> = Vec::new();
    let mut from = 0;
    let mut read = 0;
    while let Some(start) = lower[from..].find("<link").map(|i| from + i + 5) {
        let Some(end) = lower[start..].find('>').map(|i| start + i) else { break };
        from = end;
        let tag = &page[start..end];
        let Some(rel) = attribute(tag, "rel").map(|r| r.to_ascii_lowercase()) else { continue };
        if !rel.split_ascii_whitespace().any(|w| w == "icon" || w == "apple-touch-icon" || w == "apple-touch-icon-precomposed") {
            continue;
        }
        read += 1;
        if read > MAX_LINKS_READ {
            break;
        }
        let Some(url) = attribute(tag, "href").filter(|h| h.len() <= MAX_ADDRESS).and_then(|h| at.join(h.trim()).ok()) else { continue };
        if url_allowed(&url) && !url.path().to_ascii_lowercase().ends_with(".svg") && !found.iter().any(|(_, u)| *u == url) {
            found.push((!rel.contains("apple-touch"), url));
        }
    }
    found.sort_by_key(|(plain, _)| *plain);
    found.into_iter().map(|(_, u)| u).take(MAX_NAMED).collect()
}

async fn picture(client: &reqwest::Client, url: reqwest::Url) -> Option<String> {
    download(client, url, MAX_BYTES, true).await.and_then(|(_, bytes)| data_address(&bytes))
}

async fn ask(client: &reqwest::Client, host: &str) -> Option<String> {
    let home = reqwest::Url::parse(&format!("https://{host}/")).ok()?;
    for path in PATHS {
        if let Some(found) = picture(client, home.join(path).ok()?).await {
            return Some(found);
        }
    }
    // Neither of the usual places: what does the home page name?
    let (at, page) = download(client, home, MAX_PAGE, false).await?;
    for url in named_icons(&String::from_utf8_lossy(&page), &at) {
        if let Some(found) = picture(client, url).await {
            return Some(found);
        }
    }
    None
}

/// The site's icon as a `data:` address, or `None`.
pub async fn fetch(host: &str) -> Option<String> {
    if !host_allowed(host) {
        return None;
    }
    let client = client()?;
    tokio::time::timeout(SITE_TIMEOUT, ask(&client, host)).await.ok().flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_public_website_names_are_asked() {
        for good in ["github.com", "mail.google.com", "bbc.co.uk", "xn--bcher-kva.example"] {
            assert!(host_allowed(good), "{good}");
        }
        for bad in ["", "localhost", "router", "192.168.1.1", "127.0.0.1", "8.8.8.8", "nas.local", "box.lan", "a.internal", "x.home.arpa",
            "site.onion", "host.com:8080", "user@host.com", "host.com/path", "[::1]", "UPPER.com", "-a.com", "a..com", "1.2.3.0x7f"] {
            assert!(!host_allowed(bad), "{bad}");
        }
    }

    fn url(s: &str) -> reqwest::Url {
        reqwest::Url::parse(s).unwrap()
    }

    #[test]
    fn only_plain_https_addresses_of_public_names_are_followed() {
        assert!(url_allowed(&url("https://cdn.example.com/a.ico")));
        for bad in ["http://example.com/a.ico", "https://example.com:8443/a.ico", "https://user@example.com/a.ico",
            "https://192.168.1.1/a.ico", "https://127.0.0.1/", "https://[::1]/", "https://nas.local/a.ico", "data:image/png;base64,AAAA"] {
            assert!(!url_allowed(&url(bad)), "{bad}");
        }
    }

    #[test]
    fn the_icons_a_page_names_are_found_touch_icons_first_and_unsafe_ones_left_out() {
        let page = r#"<html><head>
            <LINK REL="shortcut icon" HREF="/fav.ico?v=2&amp;x=1">
            <link rel=apple-touch-icon href=https://static.example-cdn.net/touch.png>
            <link href='//static.example-cdn.net/mask.svg' rel='icon'>
            <link rel="icon" href="http://example.com/plain.png">
            <link rel="icon" href="https://192.168.0.1/router.png">
            <link rel="stylesheet" href="/site.css">
            <link rel="iconic" href="/no.png">
            <link rel="icon" href="javascript:alert(1)">
            </head>"#;
        let found: Vec<String> = named_icons(page, &url("https://login.example.com/start")).iter().map(ToString::to_string).collect();
        assert_eq!(found, ["https://static.example-cdn.net/touch.png", "https://login.example.com/fav.ico?v=2&x=1"]);
        assert!(named_icons("<link rel='icon' href='/a.png'", &url("https://example.com/")).is_empty(), "an unfinished tag");
        assert!(named_icons("<link =\"><link   =  >é<link rel=icon href=\"", &url("https://example.com/")).is_empty());
    }

    #[test]
    fn a_page_full_of_links_or_long_addresses_costs_little() {
        let long = "a".repeat(3_000);
        assert!(!url_allowed(&url(&format!("https://example.com/{long}"))));
        assert!(named_icons(&format!("<link rel=icon href={long}>"), &url("https://example.com/")).is_empty());
        let base = url(&format!("https://example.com/{}/", "b".repeat(1_900)));
        let page = "<link rel=icon href=1>".repeat(9_000) + "<link rel=apple-touch-icon href=/late.png>";
        let started = std::time::Instant::now();
        let found = named_icons(&page, &base);
        assert_eq!(found.len(), 1, "the same address once; links past the first few are not read");
        assert!(started.elapsed() < Duration::from_secs(1));
        assert!(!public_address("2001::1".parse().unwrap()) && !public_address("3fff::1".parse().unwrap()) && !public_address("192.88.99.1".parse().unwrap()));
    }

    /// Asks real, well-known sites; run by hand: `cargo test -- --ignored real_sites --nocapture`.
    #[tokio::test]
    #[ignore]
    async fn real_sites() {
        for host in ["github.com", "google.com", "accounts.google.com", "login.microsoftonline.com", "dropbox.com", "hdfcbank.com",
            "onlinesbi.sbi", "irctc.co.in", "amazon.in", "facebook.com", "instagram.com", "linkedin.com"] {
            println!("{host}: {}", fetch(host).await.map_or("no icon".into(), |d| format!("{} ({} KB)", &d[5..d.find(';').unwrap()], d.len() / 1024)));
        }
    }

    #[test]
    fn addresses_of_a_home_or_company_network_are_not_connected_to() {
        for private in ["10.0.0.1", "172.16.5.4", "192.168.0.1", "127.0.0.1", "169.254.169.254", "0.0.0.0", "100.64.0.1", "224.0.0.1", "::1", "fc00::1", "fe80::1", "::ffff:192.168.0.1", "2002:c0a8:1::1"] {
            assert!(!public_address(private.parse().unwrap()), "{private}");
        }
        for public in ["1.1.1.1", "140.82.121.4", "2606:4700:4700::1111", "::ffff:8.8.8.8"] {
            assert!(public_address(public.parse().unwrap()), "{public}");
        }
    }

    fn png(width: u32, height: u32) -> Vec<u8> {
        let mut b = PNG.to_vec();
        b.extend_from_slice(&13u32.to_be_bytes());
        b.extend_from_slice(b"IHDR");
        b.extend_from_slice(&width.to_be_bytes());
        b.extend_from_slice(&height.to_be_bytes());
        b.extend_from_slice(&[8, 6, 0, 0, 0, 0, 0, 0, 0]);
        b
    }

    #[test]
    fn only_small_pictures_of_known_kinds_are_kept() {
        assert_eq!(picture_kind(&png(180, 180)), Some("image/png"));
        assert_eq!(picture_kind(&png(60_000, 60_000)), None, "a huge picture in a small file");
        assert_eq!(picture_kind(b"<svg xmlns='http://www.w3.org/2000/svg'></svg>"), None);
        assert_eq!(picture_kind(b"<!doctype html><title>Not found</title>"), None);
        let mut big = png(16, 16);
        big.resize(MAX_BYTES + 1, 0);
        assert_eq!(picture_kind(&big), None);
        let mut ico = vec![0, 0, 1, 0, 1, 0];
        let picture = png(32, 32);
        ico.extend_from_slice(&[32, 32, 0, 0, 1, 0, 32, 0]);
        ico.extend_from_slice(&(picture.len() as u32).to_le_bytes());
        ico.extend_from_slice(&22u32.to_le_bytes());
        ico.extend_from_slice(&picture);
        assert_eq!(picture_kind(&ico), Some("image/x-icon"));
        ico.truncate(30);
        assert_eq!(picture_kind(&ico), None, "its picture is missing");
        assert!(data_address(&png(16, 16)).unwrap().starts_with("data:image/png;base64,"));
    }

    /// A frame header saying `height` by `width`, as it follows the file's first marker.
    fn frame(height: u16, width: u16) -> Vec<u8> {
        let mut f = vec![0xff, 0xc0, 0x00, 0x11, 0x08];
        f.extend_from_slice(&height.to_be_bytes());
        f.extend_from_slice(&width.to_be_bytes());
        f.extend_from_slice(&[0; 10]);
        f
    }

    #[test]
    fn a_jpeg_is_measured_where_a_decoder_would_look() {
        let start = [0xffu8, 0xd8];
        let plain = [&start[..], &frame(64, 64)].concat();
        assert_eq!(picture_kind(&plain), Some("image/jpeg"));
        assert_eq!(picture_kind(&[&start[..], &frame(65_535, 65_535)].concat()), None);
        // A fill byte before the real, huge frame, and a small one planted where a naive reader would jump to.
        let mut sly = [&start[..], &[0xff], &frame(65_535, 65_535)].concat();
        sly.resize(49_156, 0);
        sly.extend_from_slice(&frame(16, 16));
        assert_eq!(picture_kind(&sly), None);
        for broken in [vec![0xff, 0xd8, 0xff, 0x00, 0, 4, 0, 0, 0, 0, 0, 0], vec![0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]] {
            assert_eq!(picture_kind(&broken), None);
        }
    }

    #[tokio::test]
    async fn a_name_that_isnt_allowed_is_not_asked_at_all() {
        assert_eq!(fetch("localhost").await, None);
        assert_eq!(fetch("192.168.1.1").await, None);
    }
}
