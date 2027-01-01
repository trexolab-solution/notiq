//! Google Drive's hidden app folder, read only.
//!
//! The access token comes from Android's own authorization (it lasts about an hour, and is never stored). The
//! permission it carries (`drive.appdata`) would also allow writing, so the guarantee is made here: this file sends
//! `GET` requests and nothing else, and [`DriveReader`] implements only [`ReadStore`].

use std::collections::BTreeMap;
use std::time::Duration;

use async_trait::async_trait;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::sync::provider::{validate_name, ProviderError, RemoteObject};
use crate::sync::reader::ReadStore;

const FILES_URL: &str = "https://www.googleapis.com/drive/v3/files";
const ABOUT_URL: &str = "https://www.googleapis.com/drive/v3/about";
const MAX_ABOUT_BYTES: usize = 64 * 1024;
/// The longest account name or address that is kept.
const MAX_ACCOUNT_TEXT: usize = 254;
/// The largest synced object that is read (the desktop writes none larger). A device copy is the whole database
/// without attachment data.
pub const MAX_OBJECT_BYTES: usize = 64 * 1024 * 1024;
/// The largest reply to one page of the file list.
const MAX_LIST_BYTES: usize = 8 * 1024 * 1024;
const MAX_PAGES: usize = 50;

#[derive(Deserialize)]
struct Page {
    #[serde(default)]
    files: Vec<Item>,
    #[serde(rename = "nextPageToken")]
    next: Option<String>,
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Item {
    id: String,
    name: String,
    /// Drive writes 64-bit numbers as text.
    size: Option<String>,
    version: Option<String>,
    modified_time: Option<String>,
}

impl Item {
    /// When two files share a name (two devices created it at once), the newest wins, as on the desktop.
    fn newer_than(&self, other: &Item) -> bool {
        let rank = |i: &Item| (i.modified_time.clone().unwrap_or_default(), i.version.as_deref().and_then(|v| v.parse::<u64>().ok()).unwrap_or(0), i.id.clone());
        rank(self) > rank(other)
    }
}

/// What Google Drive says about the account and about Notiq's own files. Each part is `None` when Google didn't say.
/// It names the account, so it is kept only inside the sealed copy and shown only while unlocked.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct Cloud {
    pub email: Option<String>,
    pub name: Option<String>,
    /// Bytes used of the account's storage, over all of Google's services.
    pub used: Option<u64>,
    /// The account's storage limit. `None` with `used` present means Google states no limit.
    pub limit: Option<u64>,
    /// What Notiq's own hidden files weigh, and how many there are.
    pub notiq_bytes: Option<u64>,
    pub notiq_files: Option<u64>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct About {
    user: AboutUser,
    #[serde(rename = "storageQuota")]
    quota: Quota,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct AboutUser {
    display_name: Option<String>,
    email_address: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Quota {
    limit: Option<String>,
    usage: Option<String>,
}

fn account_text(text: Option<String>) -> Option<String> {
    text.map(|t| t.trim().chars().take(MAX_ACCOUNT_TEXT).collect::<String>()).filter(|t| !t.is_empty())
}

pub struct DriveReader {
    http: reqwest::Client,
    about_url: String,
    files_url: String,
    token: Zeroizing<String>,
    limit: usize,
}

impl DriveReader {
    /// A reader for the real Drive, over HTTPS only.
    pub fn new(access_token: Zeroizing<String>) -> Result<DriveReader, ProviderError> {
        let http = reqwest::Client::builder()
            .https_only(true)
            // Drive answers directly. A redirect would be a request to an address this file didn't choose.
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(20))
            .timeout(Duration::from_secs(120))
            .build()
            .map_err(|_| ProviderError::Other("Couldn't start the network client.".into()))?;
        Ok(DriveReader { http, about_url: ABOUT_URL.into(), files_url: FILES_URL.into(), token: access_token, limit: MAX_OBJECT_BYTES })
    }

    #[cfg(test)]
    fn for_test(base: &str, token: &str, limit: usize) -> DriveReader {
        DriveReader { http: reqwest::Client::new(), about_url: format!("{base}/about"), files_url: format!("{base}/files"), token: Zeroizing::new(token.into()), limit }
    }

    /// The account, its storage, and what Notiq's files use. Only for showing: a part that fails is left out.
    pub async fn cloud(&self) -> Cloud {
        let mut out = Cloud::default();
        let query = [("fields", "user(displayName,emailAddress),storageQuota(limit,usage)")];
        if let Ok(body) = self.fetch(&self.about_url, &query, MAX_ABOUT_BYTES).await {
            if let Ok(about) = serde_json::from_slice::<About>(&body) {
                let number = |text: Option<String>| text.and_then(|t| t.parse::<u64>().ok());
                out.email = account_text(about.user.email_address);
                out.name = account_text(about.user.display_name);
                out.used = number(about.quota.usage);
                out.limit = number(about.quota.limit);
            }
        }
        if let Ok(files) = self.files().await {
            out.notiq_files = Some(files.len() as u64);
            out.notiq_bytes = Some(files.values().filter_map(|i| i.size.as_deref()?.parse::<u64>().ok()).fold(0, u64::saturating_add));
        }
        out
    }

    /// The one way a request leaves this file: a `GET` with the token, its body kept within `limit` bytes.
    async fn fetch(&self, url: &str, query: &[(&str, &str)], limit: usize) -> Result<Vec<u8>, ProviderError> {
        let reply = self.http.get(url).query(query).bearer_auth(self.token.as_str()).send().await.map_err(|_| ProviderError::Offline)?;
        match reply.status().as_u16() {
            200 => {}
            401 => return Err(ProviderError::Auth),
            // Drive also says 403 when it only wants fewer requests; that must not look like a lost sign-in.
            403 => {
                let body = read_within(reply, 64 * 1024).await.unwrap_or_default();
                let text = String::from_utf8_lossy(&body);
                return Err(if text.contains("rateLimitExceeded") || text.contains("userRateLimitExceeded") {
                    ProviderError::RateLimited { retry_after_s: 30 }
                } else {
                    ProviderError::Auth
                });
            }
            404 => return Err(ProviderError::NotFound),
            429 => return Err(ProviderError::RateLimited { retry_after_s: 30 }),
            500..=599 => return Err(ProviderError::Offline),
            other => return Err(ProviderError::Other(format!("Google Drive answered with an error ({other})."))),
        }
        read_within(reply, limit).await
    }

    /// Every file of the app folder, one per name.
    async fn files(&self) -> Result<BTreeMap<String, Item>, ProviderError> {
        let mut out: BTreeMap<String, Item> = BTreeMap::new();
        let mut page: Option<String> = None;
        for _ in 0..MAX_PAGES {
            let mut query = vec![
                ("spaces", "appDataFolder"),
                ("q", "trashed = false"),
                ("fields", "nextPageToken,files(id,name,size,version,modifiedTime)"),
                ("pageSize", "1000"),
            ];
            if let Some(p) = page.as_deref() {
                query.push(("pageToken", p));
            }
            let body = self.fetch(&self.files_url, &query, MAX_LIST_BYTES).await?;
            let reply: Page = serde_json::from_slice(&body).map_err(|_| ProviderError::Other("Unexpected reply from Google Drive.".into()))?;
            for item in reply.files {
                if validate_name(&item.name).is_err() {
                    continue; // not one of Notiq's objects
                }
                match out.get(&item.name) {
                    Some(have) if !item.newer_than(have) => {}
                    _ => {
                        out.insert(item.name.clone(), item);
                    }
                }
            }
            match reply.next.filter(|n| !n.is_empty()) {
                Some(n) => page = Some(n),
                None => return Ok(out),
            }
        }
        Err(ProviderError::Other("Google Drive returned too many pages.".into()))
    }
}

/// The reply's body, refused as soon as it grows past `limit`.
async fn read_within(reply: reqwest::Response, limit: usize) -> Result<Vec<u8>, ProviderError> {
    let mut body = Vec::new();
    let mut stream = reply.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| ProviderError::Offline)?;
        if body.len() + chunk.len() > limit {
            return Err(ProviderError::TooLarge);
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

/// A file id goes into the address, so it may only be what Drive's ids are made of.
fn safe_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 200 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

#[async_trait]
impl ReadStore for DriveReader {
    async fn list(&self, prefix: &str) -> Result<Vec<RemoteObject>, ProviderError> {
        Ok(self
            .files()
            .await?
            .into_values()
            .filter(|i| i.name.starts_with(prefix))
            .map(|i| RemoteObject {
                size: i.size.as_deref().and_then(|s| s.parse().ok()).unwrap_or(0),
                revision: format!("{}@{}", i.id, i.version.as_deref().unwrap_or("0")),
                modified_ms: None,
                name: i.name,
            })
            .collect())
    }

    async fn get(&self, name: &str) -> Result<Vec<u8>, ProviderError> {
        let item = self.files().await?.remove(name).ok_or(ProviderError::NotFound)?;
        if !safe_id(&item.id) {
            return Err(ProviderError::Other("Unexpected reply from Google Drive.".into()));
        }
        self.fetch(&format!("{}/{}", self.files_url, item.id), &[("alt", "media")], self.limit).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    type Log = Arc<Mutex<Vec<(String, String, bool)>>>; // method, path with query, carried the token

    /// A tiny Drive: answers every request with what `route` returns for its path.
    async fn fake(route: fn(&str) -> (u16, String)) -> (String, Log) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let log: Log = Default::default();
        let seen = log.clone();
        tokio::spawn(async move {
            loop {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut buf = vec![0u8; 16 * 1024];
                let mut n = 0;
                while !buf[..n].windows(4).any(|w| w == b"\r\n\r\n") {
                    let got = socket.read(&mut buf[n..]).await.unwrap();
                    if got == 0 { break; }
                    n += got;
                }
                let text = String::from_utf8_lossy(&buf[..n]).to_string();
                let mut first = text.lines().next().unwrap_or("").split(' ');
                let (method, path) = (first.next().unwrap_or("").to_string(), first.next().unwrap_or("").to_string());
                let authed = text.to_ascii_lowercase().contains("authorization: bearer tok-123");
                seen.lock().unwrap().push((method, path.clone(), authed));
                let (status, body) = route(&path);
                let reply = format!("HTTP/1.1 {status} X\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
                socket.write_all(reply.as_bytes()).await.unwrap();
                let _ = socket.shutdown().await;
            }
        });
        (base, log)
    }

    fn two_pages(path: &str) -> (u16, String) {
        if path.contains("alt=media") {
            return (200, format!("bytes-of-{}", path.split(['/', '?']).nth(2).unwrap()));
        }
        if path.contains("pageToken=p2") {
            return (200, r#"{"files":[{"id":"new","name":"vault.meta","modifiedTime":"2026-02-02T00:00:00Z","version":"1"},{"id":"../x","name":"devices/bad.nqs"}]}"#.into());
        }
        (200, r#"{"nextPageToken":"p2","files":[{"id":"old","name":"vault.meta","modifiedTime":"2026-01-01T00:00:00Z","version":"9","size":"5"},{"id":"junk","name":"../../etc"}]}"#.into())
    }

    #[tokio::test]
    async fn lists_every_page_takes_the_newest_of_a_name_and_only_ever_sends_get() {
        let (base, log) = fake(two_pages).await;
        let drive = DriveReader::for_test(&base, "tok-123", 1024);
        let names: Vec<String> = drive.list("").await.unwrap().into_iter().map(|o| o.name).collect();
        assert_eq!(names, vec!["devices/bad.nqs", "vault.meta"]);
        assert_eq!(drive.get("vault.meta").await.unwrap(), b"bytes-of-new");
        assert_eq!(drive.get("missing").await.err(), Some(ProviderError::NotFound));
        assert!(matches!(drive.get("devices/bad.nqs").await, Err(ProviderError::Other(_))), "an id that isn't one never reaches the address");
        let log = log.lock().unwrap();
        assert!(log.len() >= 7);
        assert!(log.iter().all(|(method, _, authed)| method == "GET" && *authed), "{log:?}");
        assert!(!log.iter().any(|(_, path, _)| path.contains("..")));
    }

    fn drive_with_about(path: &str) -> (u16, String) {
        if path.starts_with("/about") {
            return (200, r#"{"user":{"displayName":"  Demo Person ","emailAddress":"demo@example.com"},"storageQuota":{"limit":"16106127360","usage":"52428800"}}"#.into());
        }
        (200, r#"{"files":[{"id":"a","name":"vault.meta","size":"700"},{"id":"b","name":"devices/one.nqs","size":"4300"}]}"#.into())
    }

    #[tokio::test]
    async fn tells_the_account_its_space_and_what_notiq_uses_with_get_only() {
        let (base, log) = fake(drive_with_about).await;
        let cloud = DriveReader::for_test(&base, "tok-123", 1024).cloud().await;
        assert_eq!(cloud.email.as_deref(), Some("demo@example.com"));
        assert_eq!(cloud.name.as_deref(), Some("Demo Person"));
        assert_eq!((cloud.used, cloud.limit), (Some(52_428_800), Some(16_106_127_360)));
        assert_eq!((cloud.notiq_files, cloud.notiq_bytes), (Some(2), Some(5000)));
        assert!(log.lock().unwrap().iter().all(|(method, _, authed)| method == "GET" && *authed));
    }

    #[tokio::test]
    async fn a_part_google_does_not_give_is_left_out() {
        let (base, _) = fake(|path| if path.starts_with("/about") { (403, String::new()) } else { (200, r#"{"files":[]}"#.into()) }).await;
        let cloud = DriveReader::for_test(&base, "tok-123", 1024).cloud().await;
        assert_eq!(cloud, Cloud { notiq_files: Some(0), notiq_bytes: Some(0), ..Cloud::default() });
    }

    #[tokio::test]
    async fn a_body_over_the_limit_is_refused() {
        let (base, _) = fake(two_pages).await;
        assert_eq!(DriveReader::for_test(&base, "tok-123", 4).get("vault.meta").await.err(), Some(ProviderError::TooLarge));
    }

    #[tokio::test]
    async fn errors_are_mapped() {
        for (route, want) in [
            ((|_: &str| (401u16, String::new())) as fn(&str) -> (u16, String), ProviderError::Auth),
            (|_| (403, String::new()), ProviderError::Auth),
            (|_| (403, r#"{"error":{"errors":[{"reason":"userRateLimitExceeded"}]}}"#.into()), ProviderError::RateLimited { retry_after_s: 30 }),
            (|_| (302, String::new()), ProviderError::Other("Google Drive answered with an error (302).".into())),
            (|_| (429, String::new()), ProviderError::RateLimited { retry_after_s: 30 }),
            (|_| (503, String::new()), ProviderError::Offline),
        ] {
            let (base, _) = fake(route).await;
            assert_eq!(DriveReader::for_test(&base, "tok-123", 1024).list("").await.err(), Some(want));
        }
    }

    #[tokio::test]
    async fn the_real_client_refuses_plain_http() {
        let (base, log) = fake(two_pages).await;
        let mut drive = DriveReader::new(Zeroizing::new("tok-123".into())).unwrap();
        drive.files_url = format!("{base}/files");
        assert!(drive.list("").await.is_err());
        assert!(log.lock().unwrap().is_empty(), "the token never left over plain http");
    }

    #[test]
    fn the_client_has_no_way_to_write() {
        let source = include_str!("drive.rs").replace("\r\n", "\n");
        let shipped = &source[..source.find("#[cfg(test)]\nmod tests").expect("test module boundary")];
        for verb in [".post(", ".put(", ".patch(", ".delete(", ".request(", "Method::"] {
            assert!(!shipped.contains(verb), "{verb} appeared in the read-only Drive client");
        }
    }
}
