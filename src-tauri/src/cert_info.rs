//! What a certificate or key file says about itself: who it is for, who issued it, until when it is valid, and its
//! fingerprints. For the "Certificate / key file" vault entry.
//!
//! * Reads PEM and DER certificates, PKCS#12 (`.p12`, `.pfx`; needs the file's password) and Java keystores (`.jks`;
//!   their certificates are stored in the clear).
//! * Only public things come out: the certificates' details, and on request a certificate or its public key as PEM.
//!   Private keys are never returned; the report only says whether the file has one.
//! * Nothing is verified: not signatures, not the chain, not a Java keystore's checksum. It describes, it doesn't vouch.
//! * Errors are fixed codes, so nothing from the file or the password can end up on screen or in a log.

use serde::Serialize;

/// The largest file that is looked into (the vault's own limit for one attachment).
pub const MAX_FILE: usize = crate::vault_db::MAX_ATTACH_BYTES as usize;
/// The largest PKCS#12 file that is opened. Real keystores are a few kilobytes. Every encrypted part of such a file
/// asks for its own password work: the library caps each (a million rounds; scrypt about 1 GiB), not how many there
/// are. A small file keeps their number down, and one file is read at a time (see `vault_cert_inspect`), but a file
/// made to be slow can still keep that one reader busy for long.
pub const MAX_PKCS12: usize = 64 * 1024;
/// The most certificates reported from one file.
pub const MAX_CERTS: usize = 20;
const MAX_TEXT: usize = 300;
const JKS_MAGIC: [u8; 4] = [0xFE, 0xED, 0xFE, 0xED];

#[derive(Debug, Serialize, PartialEq, Eq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CertInfo {
    /// The name the keystore gives it, when it gives one.
    pub alias: Option<String>,
    pub subject: String,
    pub issuer: String,
    pub not_before_ms: i64,
    pub not_after_ms: i64,
    /// Upper-case hex pairs with colons, as keytool and Google Cloud show them.
    pub sha1: String,
    pub sha256: String,
    pub self_signed: bool,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CertReport {
    /// "pem", "der", "pkcs12" or "jks".
    pub format: &'static str,
    pub has_private_key: bool,
    pub certs: Vec<CertInfo>,
    /// There were more than [`MAX_CERTS`].
    pub truncated: bool,
}

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum CertError {
    PasswordNeeded,
    WrongPassword,
    /// No certificate or private key in a form that is read here.
    NotRecognised,
    /// It looks like one of the forms, but couldn't be read.
    Unreadable,
    TooBig,
    /// The certificate asked for isn't in the file.
    NotFound,
}

impl CertError {
    pub fn code(self) -> &'static str {
        match self {
            CertError::PasswordNeeded => "CERT_PASSWORD_NEEDED",
            CertError::WrongPassword => "CERT_WRONG_PASSWORD",
            CertError::NotRecognised => "CERT_NOT_RECOGNISED",
            CertError::Unreadable => "CERT_UNREADABLE",
            CertError::TooBig => "CERT_TOO_BIG",
            CertError::NotFound => "CERT_NOT_FOUND",
        }
    }
}

/// One certificate as it was found: its details, and its own bytes (public).
struct Found {
    info: CertInfo,
    der: Vec<u8>,
}

struct Contents {
    format: &'static str,
    has_private_key: bool,
    found: Vec<Found>,
    truncated: bool,
}

/// The file may be anything, so a parser that panics is caught and reported as unreadable.
fn open(bytes: &[u8], password: &str) -> Result<Contents, CertError> {
    if bytes.len() > MAX_FILE {
        return Err(CertError::TooBig);
    }
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| read(bytes, password))).unwrap_or(Err(CertError::Unreadable))
}

/// What a file says about itself.
pub fn inspect(bytes: &[u8], password: &str) -> Result<CertReport, CertError> {
    let c = open(bytes, password)?;
    Ok(CertReport { format: c.format, has_private_key: c.has_private_key, certs: c.found.into_iter().map(|f| f.info).collect(), truncated: c.truncated })
}

/// What of a certificate can be saved to give to others.
#[derive(serde::Deserialize, Clone, Copy, Debug)]
#[serde(rename_all = "camelCase")]
pub enum PublicPart {
    Certificate,
    PublicKey,
}

/// The certificate with this SHA-256 fingerprint, or its public key, as PEM text.
pub fn public_pem(bytes: &[u8], password: &str, sha256: &str, part: PublicPart) -> Result<String, CertError> {
    let contents = open(bytes, password)?;
    let found = contents.found.iter().find(|f| f.info.sha256.eq_ignore_ascii_case(sha256)).ok_or(CertError::NotFound)?;
    match part {
        PublicPart::Certificate => Ok(pem("CERTIFICATE", &found.der)),
        PublicPart::PublicKey => {
            let (_, cert) = x509_parser::parse_x509_certificate(&found.der).map_err(|_| CertError::Unreadable)?;
            Ok(pem("PUBLIC KEY", cert.public_key().raw))
        }
    }
}

/// PEM: base64 in lines of 64, between the two marker lines.
fn pem(label: &str, der: &[u8]) -> String {
    use base64::Engine;
    let text = base64::engine::general_purpose::STANDARD.encode(der);
    let mut out = format!("-----BEGIN {label}-----\n");
    for line in text.as_bytes().chunks(64) {
        out.push_str(&String::from_utf8_lossy(line));
        out.push('\n');
    }
    out.push_str(&format!("-----END {label}-----\n"));
    out
}

fn read(bytes: &[u8], password: &str) -> Result<Contents, CertError> {
    if bytes.starts_with(&JKS_MAGIC) {
        return read_jks(bytes);
    }
    if find(bytes, b"-----BEGIN ").is_some() {
        return read_pem(bytes);
    }
    if bytes.first() != Some(&0x30) {
        return Err(CertError::NotRecognised);
    }
    if let Some(cert) = describe(bytes, None) {
        return Ok(Contents { format: "der", has_private_key: false, found: vec![Found { info: cert, der: bytes.to_vec() }], truncated: false });
    }
    read_pkcs12(bytes, password)
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|w| w == needle)
}

fn clean(text: &str) -> String {
    text.chars().filter(|c| !c.is_control()).take(MAX_TEXT).collect::<String>().trim().to_string()
}

fn fingerprint(algorithm: &'static ring::digest::Algorithm, der: &[u8]) -> String {
    ring::digest::digest(algorithm, der).as_ref().iter().map(|b| format!("{b:02X}")).collect::<Vec<_>>().join(":")
}

/// The details of one certificate, if `der` is exactly one.
fn describe(der: &[u8], alias: Option<&str>) -> Option<CertInfo> {
    let (rest, cert) = x509_parser::parse_x509_certificate(der).ok()?;
    if !rest.is_empty() {
        return None;
    }
    Some(CertInfo {
        alias: alias.map(clean).filter(|a| !a.is_empty()),
        subject: clean(&cert.subject().to_string()),
        issuer: clean(&cert.issuer().to_string()),
        not_before_ms: cert.validity().not_before.timestamp().saturating_mul(1000),
        not_after_ms: cert.validity().not_after.timestamp().saturating_mul(1000),
        sha1: fingerprint(&ring::digest::SHA1_FOR_LEGACY_USE_ONLY, der),
        sha256: fingerprint(&ring::digest::SHA256, der),
        self_signed: cert.subject().as_raw() == cert.issuer().as_raw(),
    })
}

fn read_pem(bytes: &[u8]) -> Result<Contents, CertError> {
    let has_private_key = find(bytes, b"PRIVATE KEY-----").is_some();
    let mut certs = Vec::new();
    let mut truncated = false;
    let mut damaged = false;
    for block in x509_parser::pem::Pem::iter_from_buffer(bytes) {
        // A block that can't be decoded (an old encrypted key has header lines) ends the walk.
        let Ok(block) = block else { break };
        if !matches!(block.label.as_str(), "CERTIFICATE" | "TRUSTED CERTIFICATE" | "X509 CERTIFICATE") {
            continue;
        }
        if certs.len() == MAX_CERTS {
            truncated = true;
            break;
        }
        match describe(&block.contents, None) {
            Some(info) => certs.push(Found { info, der: block.contents }),
            None => damaged = true,
        }
    }
    if certs.is_empty() && !has_private_key {
        return Err(if damaged || find(bytes, b"CERTIFICATE-----").is_some() { CertError::Unreadable } else { CertError::NotRecognised });
    }
    Ok(Contents { format: "pem", has_private_key, found: certs, truncated })
}

fn read_pkcs12(bytes: &[u8], password: &str) -> Result<Contents, CertError> {
    use p12_keystore::{error::Error, Pkcs12Archive};
    if bytes.len() > MAX_PKCS12 {
        return Err(CertError::TooBig);
    }
    let archive = Pkcs12Archive::from_pkcs12(bytes, password).map_err(|e| match e {
        // The checksum, or the decryption itself, didn't come out right with this password.
        Error::MacError(_) | Error::UnpadError | Error::Pkcs5Error(_) => {
            if password.is_empty() { CertError::PasswordNeeded } else { CertError::WrongPassword }
        }
        Error::DerError(_) | Error::InvalidVersion => CertError::NotRecognised,
        _ => CertError::Unreadable,
    })?;
    let has_private_key = !archive.keys.is_empty();
    let truncated = archive.certs.len() > MAX_CERTS;
    let certs: Vec<Found> = archive
        .certs
        .iter()
        .take(MAX_CERTS)
        // The alias is the name of the key that belongs to a certificate (they share an id). A certificate's own
        // name, which some tools set to its subject, counts only without one.
        .filter_map(|bag| {
            let of_key = bag.local_key_id.as_deref()
                .and_then(|id| archive.keys.iter().find(|k| k.local_key_id.as_ref().is_some_and(|k| k.as_ref() == id)))
                .and_then(|k| k.friendly_name.as_deref());
            let alias = of_key.or(bag.friendly_name.as_deref());
            describe(bag.cert.as_der(), alias).map(|info| Found { info, der: bag.cert.as_der().to_vec() })
        })
        .collect();
    if certs.is_empty() && !has_private_key {
        return Err(CertError::NotRecognised);
    }
    Ok(Contents { format: "pkcs12", has_private_key, found: certs, truncated })
}

/// Reads forward through a Java keystore; every step checks that the bytes are there.
struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8], CertError> {
        if n > self.0.len() {
            return Err(CertError::Unreadable);
        }
        let (head, tail) = self.0.split_at(n);
        self.0 = tail;
        Ok(head)
    }
    fn u16(&mut self) -> Result<u16, CertError> {
        Ok(u16::from_be_bytes(self.take(2)?.try_into().map_err(|_| CertError::Unreadable)?))
    }
    fn u32(&mut self) -> Result<u32, CertError> {
        Ok(u32::from_be_bytes(self.take(4)?.try_into().map_err(|_| CertError::Unreadable)?))
    }
    fn text(&mut self) -> Result<String, CertError> {
        let n = self.u16()?;
        Ok(String::from_utf8_lossy(self.take(usize::from(n))?).into_owned())
    }
    fn block(&mut self) -> Result<&'a [u8], CertError> {
        let n = self.u32()?;
        self.take(n as usize)
    }
}

fn read_jks(bytes: &[u8]) -> Result<Contents, CertError> {
    let mut r = Reader(bytes);
    r.take(4)?;
    let version = r.u32()?;
    if version != 1 && version != 2 {
        return Err(CertError::Unreadable);
    }
    let entries = r.u32()?;
    let mut report = Contents { format: "jks", has_private_key: false, found: Vec::new(), truncated: false };
    // (A made-up count ends at the first entry whose bytes aren't there.)
    for _ in 0..entries {
        let tag = r.u32()?;
        let alias = r.text()?;
        r.take(8)?; // when it was added
        let chain = match tag {
            1 => {
                report.has_private_key = true;
                r.block()?; // the key, encrypted: skipped
                r.u32()?
            }
            2 => 1,
            _ => return Err(CertError::Unreadable),
        };
        for _ in 0..chain {
            if version == 2 {
                r.text()?; // "X.509"
            }
            let der = r.block()?;
            if report.found.len() == MAX_CERTS {
                report.truncated = true;
            } else if let Some(info) = describe(der, Some(&alias)) {
                report.found.push(Found { info, der: der.to_vec() });
            }
        }
    }
    if report.found.is_empty() && !report.has_private_key {
        return Err(CertError::NotRecognised);
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use p12_keystore::{Certificate, EncryptionAlgorithm, KeyStore, KeyStoreEntry, MacAlgorithm, PrivateKey, PrivateKeyChain};

    fn made(name: &str) -> (Vec<u8>, String, rcgen::KeyPair) {
        let key = rcgen::KeyPair::generate().unwrap();
        let mut params = rcgen::CertificateParams::new(vec!["demo.example.com".to_string()]).unwrap();
        params.distinguished_name.push(rcgen::DnType::CommonName, name);
        params.not_before = rcgen::date_time_ymd(2030, 1, 1);
        params.not_after = rcgen::date_time_ymd(2031, 6, 15);
        let cert = params.self_signed(&key).unwrap();
        (cert.der().to_vec(), cert.pem(), key)
    }

    /// A password made up for one test run.
    fn password() -> String {
        use rand::{distributions::Alphanumeric, Rng};
        rand::thread_rng().sample_iter(&Alphanumeric).take(20).map(char::from).collect()
    }

    fn p12(password: &str, algorithm: EncryptionAlgorithm, mac: MacAlgorithm) -> (Vec<u8>, Vec<u8>) {
        let (der, _, key) = made("Keystore demo");
        let mut store = KeyStore::new();
        let chain = PrivateKeyChain::new(
            vec![1u8, 2, 3, 4],
            PrivateKey::from_der(&key.serialize_der()).unwrap(),
            vec![Certificate::from_der(&der).unwrap()],
        );
        store.add_entry("upload-key", KeyStoreEntry::PrivateKeyChain(chain));
        let bytes = store.writer(password).encryption_algorithm(algorithm).mac_algorithm(mac).write().unwrap();
        (bytes, der)
    }

    #[test]
    fn reads_a_certificate_as_der_and_as_pem_with_the_same_details() {
        let (der, pem, key) = made("Plain demo");
        let a = inspect(&der, "").unwrap();
        assert_eq!((a.format, a.has_private_key, a.certs.len()), ("der", false, 1));
        let cert = &a.certs[0];
        assert_eq!(cert.subject, "CN=Plain demo");
        assert!(cert.self_signed);
        assert_eq!(cert.not_before_ms, 1_893_456_000_000);
        assert_eq!(cert.not_after_ms, 1_939_248_000_000);
        assert_eq!((cert.sha1.len(), cert.sha256.len()), (59, 95));
        let b = inspect(format!("{pem}{}", key.serialize_pem()).as_bytes(), "").unwrap();
        assert_eq!((b.format, b.has_private_key), ("pem", true));
        assert_eq!(b.certs, a.certs);
    }

    #[test]
    fn a_fingerprint_is_the_digest_of_the_certificate_bytes() {
        // SHA-1 and SHA-256 of "abc", from their published test values.
        assert_eq!(fingerprint(&ring::digest::SHA1_FOR_LEGACY_USE_ONLY, b"abc"), "A9:99:3E:36:47:06:81:6A:BA:3E:25:71:78:50:C2:6C:9C:D0:D8:9D");
        assert!(fingerprint(&ring::digest::SHA256, b"abc").starts_with("BA:78:16:BF:8F:01:CF:EA"));
    }

    #[test]
    fn reads_new_and_old_style_keystores_only_with_their_password() {
        for (algorithm, mac) in [
            (EncryptionAlgorithm::PbeWithHmacSha256AndAes256, MacAlgorithm::HmacSha256),
            (EncryptionAlgorithm::PbeWithShaAnd3KeyTripleDesCbc, MacAlgorithm::HmacSha1),
        ] {
            let secret = password();
            let (bytes, der) = p12(&secret, algorithm, mac);
            let report = inspect(&bytes, &secret).unwrap();
            assert_eq!((report.format, report.has_private_key, report.certs.len()), ("pkcs12", true, 1));
            assert_eq!(report.certs[0].alias.as_deref(), Some("upload-key"));
            assert_eq!(report.certs[0].sha1, inspect(&der, "").unwrap().certs[0].sha1);
            assert_eq!(inspect(&bytes, ""), Err(CertError::PasswordNeeded));
            assert_eq!(inspect(&bytes, &password()), Err(CertError::WrongPassword));
        }
    }

    fn jks(entries: &[(u32, &str, Vec<u8>)]) -> Vec<u8> {
        let mut out = JKS_MAGIC.to_vec();
        out.extend(2u32.to_be_bytes());
        out.extend((entries.len() as u32).to_be_bytes());
        let text = |out: &mut Vec<u8>, s: &str| {
            out.extend((s.len() as u16).to_be_bytes());
            out.extend(s.as_bytes());
        };
        let block = |out: &mut Vec<u8>, b: &[u8]| {
            out.extend((b.len() as u32).to_be_bytes());
            out.extend(b);
        };
        for (tag, alias, der) in entries {
            out.extend(tag.to_be_bytes());
            text(&mut out, alias);
            out.extend(0u64.to_be_bytes());
            if *tag == 1 {
                block(&mut out, &[9u8; 40]);
                out.extend(1u32.to_be_bytes());
            }
            text(&mut out, "X.509");
            block(&mut out, der);
        }
        out.extend([0u8; 20]);
        out
    }

    #[test]
    fn reads_a_java_keystore_without_a_password() {
        let (one, two) = (made("Java key").0, made("Java trusted").0);
        let report = inspect(&jks(&[(1, "mykey", one), (2, "root", two)]), "").unwrap();
        assert_eq!((report.format, report.has_private_key), ("jks", true));
        assert_eq!(report.certs.iter().map(|c| (c.alias.as_deref().unwrap(), c.subject.as_str())).collect::<Vec<_>>(), vec![("mykey", "CN=Java key"), ("root", "CN=Java trusted")]);
    }

    #[test]
    fn many_certificates_are_cut_off_and_said_to_be() {
        let pem = made("One of many").1.repeat(MAX_CERTS + 3);
        let report = inspect(pem.as_bytes(), "").unwrap();
        assert_eq!((report.certs.len(), report.truncated), (MAX_CERTS, true));
    }

    #[test]
    fn damaged_cut_and_unrelated_files_are_refused_without_a_panic() {
        let secret = password();
        let (bytes, der) = p12(&secret, EncryptionAlgorithm::PbeWithHmacSha256AndAes256, MacAlgorithm::HmacSha256);
        let java = jks(&[(2, "root", der.clone())]);
        for whole in [&bytes, &der, &java] {
            for cut in [0, 1, 3, 4, 11, 20, whole.len() / 2] {
                assert!(inspect(&whole[..cut], &secret).is_err(), "cut at {cut}");
            }
            // One byte changed anywhere must never bring the program down.
            for at in (0..whole.len()).step_by(7) {
                let mut bent = whole.clone();
                bent[at] ^= 0xFF;
                let _ = inspect(&bent, &secret);
            }
        }
        let mut huge_count = JKS_MAGIC.to_vec();
        huge_count.extend(2u32.to_be_bytes());
        huge_count.extend(u32::MAX.to_be_bytes());
        assert_eq!(inspect(&huge_count, ""), Err(CertError::Unreadable));
        for other in [&b"just some text"[..], b"ssh-ed25519 AAAAC3Nza demo@host", b"\x30\x03\x02\x01\x05", b""] {
            assert_eq!(inspect(other, ""), Err(CertError::NotRecognised), "{other:?}");
        }
        assert_eq!(inspect(&vec![0u8; MAX_FILE + 1], ""), Err(CertError::TooBig));
    }

    #[test]
    fn a_keystore_far_larger_than_a_real_one_is_not_opened() {
        let secret = password();
        let mut bytes = p12(&secret, EncryptionAlgorithm::PbeWithHmacSha256AndAes256, MacAlgorithm::HmacSha256).0;
        assert!(bytes.len() < MAX_PKCS12 / 4, "a real one is small");
        bytes.resize(MAX_PKCS12 + 1, 0);
        assert_eq!(inspect(&bytes, &secret), Err(CertError::TooBig));
    }

    #[test]
    fn exports_the_certificate_and_its_public_key_and_never_the_private_one() {
        let (der, _, key) = made("Export demo");
        let secret = password();
        let mut store = KeyStore::new();
        let chain = PrivateKeyChain::new(vec![7u8], PrivateKey::from_der(&key.serialize_der()).unwrap(), vec![Certificate::from_der(&der).unwrap()]);
        store.add_entry("k", KeyStoreEntry::PrivateKeyChain(chain));
        let bytes = store.writer(&secret).write().unwrap();
        let wanted = inspect(&bytes, &secret).unwrap().certs[0].clone();

        let cert = public_pem(&bytes, &secret, &wanted.sha256.to_lowercase(), PublicPart::Certificate).unwrap();
        assert_eq!(inspect(cert.as_bytes(), "").unwrap().certs[0].sha256, wanted.sha256, "the saved file is the same certificate");
        assert!(cert.lines().all(|l| l.len() <= 64));
        // Checked against the key's own public half, made by another library.
        let public = public_pem(&bytes, &secret, &wanted.sha256, PublicPart::PublicKey).unwrap();
        let lines = |s: &str| s.lines().filter(|l| !l.is_empty()).map(str::to_string).collect::<Vec<_>>();
        assert_eq!(lines(&public), lines(&key.public_key_pem()));
        let private: String = key.serialize_pem().lines().filter(|l| !l.starts_with('-')).collect();
        for saved in [&cert, &public] {
            assert!(!saved.contains("PRIVATE") && !saved.replace('\n', "").contains(&private[..40]));
        }
        assert_eq!(public_pem(&bytes, &password(), &wanted.sha256, PublicPart::Certificate), Err(CertError::WrongPassword));
        assert_eq!(public_pem(&bytes, &secret, "00:11", PublicPart::Certificate), Err(CertError::NotFound));
    }

    #[test]
    fn the_report_carries_no_private_key() {
        let (_, pem, key) = made("Secret stays");
        let both = format!("{pem}{}", key.serialize_pem());
        let json = serde_json::to_string(&inspect(both.as_bytes(), "").unwrap()).unwrap();
        let body: String = key.serialize_pem().lines().filter(|l| !l.starts_with('-')).collect();
        assert!(!json.contains(&body[..24]));
    }

    /// Files made by Java's keytool, to check against its own output. Run by hand:
    /// `NOTIQ_CERT_SAMPLES=<folder> NOTIQ_CERT_SAMPLE_PASS=<password> cargo test --lib keytool_samples -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn keytool_samples() {
        let folder = std::env::var("NOTIQ_CERT_SAMPLES").unwrap();
        let secret = std::env::var("NOTIQ_CERT_SAMPLE_PASS").unwrap();
        for entry in std::fs::read_dir(folder).unwrap() {
            let path = entry.unwrap().path();
            let report = inspect(&std::fs::read(&path).unwrap(), &secret);
            println!("{}: {report:?}", path.file_name().unwrap().to_string_lossy());
        }
    }
}
