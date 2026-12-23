//! One request and its signature.

use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use serde::{Deserialize, Serialize};

pub const VERSION: u32 = 3;
/// Signed first, so an approval can't be mistaken for any other signature made with the key.
const DOMAIN: &[u8] = b"notiq-sudo-approval\0";

pub const MAX_ARGS: usize = 256;
/// All arguments, the folder and the names together.
pub const MAX_TEXT: usize = 16 * 1024;
/// Bytes of a script the person is shown, and the helper runs from its own copy.
pub const MAX_SCRIPT: usize = 16 * 1024;
/// Bytes of the requester's own words about why.
pub const MAX_REASON: usize = 2000;
/// Seconds a request may wait for its answer.
pub const MAX_TTL: u64 = 600;

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct Request {
    pub version: u32,
    pub server_id: String,
    pub request_id: u64,
    /// Fresh from the helper for each request.
    pub nonce: [u8; 32],
    pub requester_uid: u32,
    /// The name of that user on the server, empty when it has none.
    pub requester: String,
    /// What the requester says the command is for. Shown to the person, checked by nobody.
    pub reason: String,
    pub run_as: String,
    pub cwd: String,
    /// No shell unless this names one. `argv[0]` is the path the helper resolved before anyone was asked.
    pub argv: Vec<String>,
    pub stdin_sha256: [u8; 32],
    /// A script its owner can still change: what the helper read, and will run, in place of that file.
    pub script: Option<Script>,
    /// The helper's clock, seconds.
    pub created_at: u64,
    pub ttl: u64,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct Script {
    /// Which of `argv` names the file.
    pub arg: u32,
    pub text: String,
}

/// Each field with its length in front, so two different requests never give the same bytes.
fn put(out: &mut Vec<u8>, field: &[u8]) {
    out.extend_from_slice(&(field.len() as u32).to_le_bytes());
    out.extend_from_slice(field);
}

impl Request {
    /// Whether this is a request that may be shown and signed at all.
    pub fn check(&self) -> Result<(), &'static str> {
        if self.version != VERSION {
            return Err("made by another version");
        }
        if self.argv.is_empty() || self.argv.len() > MAX_ARGS {
            return Err("no command, or too many arguments");
        }
        if !self.argv[0].starts_with('/') || !self.cwd.starts_with('/') {
            return Err("the program and the folder must be full paths");
        }
        if self.run_as.is_empty() || self.server_id.is_empty() {
            return Err("no user or server");
        }
        let texts = || {
            self.argv
                .iter()
                .chain([&self.cwd, &self.run_as, &self.server_id, &self.requester, &self.reason])
        };
        if texts().map(String::len).sum::<usize>() > MAX_TEXT {
            return Err("too long");
        }
        if texts().any(|t| t.contains('\0')) {
            return Err("a NUL character");
        }
        if self.reason.len() > MAX_REASON {
            return Err("the reason is too long");
        }
        if let Some(s) = &self.script {
            if s.arg as usize >= self.argv.len() || s.text.len() > MAX_SCRIPT || s.text.contains('\0') {
                return Err("a script that can't be shown");
            }
        }
        if self.ttl == 0 || self.ttl > MAX_TTL {
            return Err("a waiting time out of range");
        }
        Ok(())
    }

    /// What is signed.
    pub fn signed_bytes(&self) -> Vec<u8> {
        let mut out = DOMAIN.to_vec();
        put(&mut out, &self.version.to_le_bytes());
        put(&mut out, self.server_id.as_bytes());
        put(&mut out, &self.request_id.to_le_bytes());
        put(&mut out, &self.nonce);
        put(&mut out, &self.requester_uid.to_le_bytes());
        put(&mut out, self.requester.as_bytes());
        put(&mut out, self.reason.as_bytes());
        put(&mut out, self.run_as.as_bytes());
        put(&mut out, self.cwd.as_bytes());
        put(&mut out, &(self.argv.len() as u32).to_le_bytes());
        for arg in &self.argv {
            put(&mut out, arg.as_bytes());
        }
        put(&mut out, &self.stdin_sha256);
        match &self.script {
            None => put(&mut out, &[]),
            Some(s) => {
                put(&mut out, &s.arg.to_le_bytes());
                put(&mut out, s.text.as_bytes());
            }
        }
        put(&mut out, &self.created_at.to_le_bytes());
        put(&mut out, &self.ttl.to_le_bytes());
        out
    }

    pub fn expired(&self, now: u64) -> bool {
        // A clock set back doesn't bring a request to life again.
        now < self.created_at || now - self.created_at >= self.ttl
    }
}

/// Notiq's side: sign exactly what was shown.
pub fn sign(request: &Request, key: &SigningKey) -> [u8; 64] {
    key.sign(&request.signed_bytes()).to_bytes()
}

/// Whether one of `approvers` signed this request.
pub fn verify(request: &Request, signature: &[u8], approvers: &[VerifyingKey]) -> bool {
    let Ok(signature) = Signature::from_slice(signature) else {
        return false;
    };
    let bytes = request.signed_bytes();
    approvers
        .iter()
        .any(|key| !key.is_weak() && key.verify(&bytes, &signature).is_ok())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub(crate) fn key(n: u8) -> SigningKey {
        SigningKey::from_bytes(&[n; 32])
    }

    pub(crate) fn request() -> Request {
        Request {
            version: VERSION,
            server_id: "srv".into(),
            request_id: 1,
            nonce: [7; 32],
            requester_uid: 1000,
            requester: "a".into(),
            reason: "install the web server".into(),
            run_as: "root".into(),
            cwd: "/home/a".into(),
            argv: vec!["/usr/bin/apt-get".into(), "install".into(), "nginx".into()],
            stdin_sha256: [0; 32],
            script: Some(Script { arg: 2, text: "echo\n".into() }),
            created_at: 100,
            ttl: 120,
        }
    }

    #[test]
    fn a_signature_holds_only_for_the_request_as_it_was() {
        let (request, me) = (request(), key(1));
        let signature = sign(&request, &me);
        let approvers = [me.verifying_key()];
        assert!(verify(&request, &signature, &approvers));

        let changes: [fn(&mut Request); 15] = [
            |r| r.version += 1,
            |r| r.requester.push('x'),
            |r| r.reason.push('x'),
            |r| r.server_id.push('x'),
            |r| r.request_id += 1,
            |r| r.nonce[0] ^= 1,
            |r| r.requester_uid = 0,
            |r| r.run_as = "www-data".into(),
            |r| r.cwd = "/tmp".into(),
            |r| r.argv.push("-y".into()),
            |r| r.stdin_sha256[0] ^= 1,
            |r| r.script.as_mut().unwrap().text.push('x'),
            |r| r.script.as_mut().unwrap().arg = 1,
            |r| r.created_at += 1,
            |r| r.ttl += 1,
        ];
        for (i, change) in changes.iter().enumerate() {
            let mut other = request.clone();
            change(&mut other);
            assert!(!verify(&other, &signature, &approvers), "change {i}");
        }
        assert!(!verify(&request, &signature, &[key(2).verifying_key()]));
        assert!(!verify(&request, &signature, &[]));
        assert!(!verify(&request, &signature[..63], &approvers));
    }

    #[test]
    fn moving_text_between_fields_changes_what_is_signed() {
        let with = |argv: &[&str]| Request {
            argv: argv.iter().map(|s| s.to_string()).collect(),
            ..request()
        };
        assert_ne!(
            with(&["/bin/rm", "ab", "c"]).signed_bytes(),
            with(&["/bin/rm", "a", "bc"]).signed_bytes()
        );
        assert_ne!(
            with(&["/bin/rm", "a", ""]).signed_bytes(),
            with(&["/bin/rm", "a"]).signed_bytes()
        );
    }

    #[test]
    fn only_a_complete_request_passes() {
        assert_eq!(request().check(), Ok(()));
        let bad: [fn(&mut Request); 8] = [
            |r| r.argv.clear(),
            |r| r.argv[0] = "apt-get".into(),
            |r| r.cwd = "home".into(),
            |r| r.run_as.clear(),
            |r| r.argv.push("a\0b".into()),
            |r| r.argv.push("a".repeat(MAX_TEXT)),
            |r| r.ttl = MAX_TTL + 1,
            |r| r.script.as_mut().unwrap().text = "a".repeat(MAX_SCRIPT + 1),
        ];
        for (i, change) in bad.iter().enumerate() {
            let mut r = request();
            change(&mut r);
            assert!(r.check().is_err(), "case {i}");
        }
    }
}
