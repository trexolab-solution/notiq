//! The helper's logic, with the machine behind a trait: the Linux side gives the clock, the checks and the running.

use std::collections::BTreeMap;
use std::io::{BufRead, Read, Write};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Condvar, Mutex, MutexGuard};
use std::time::Duration;

use ed25519_dalek::VerifyingKey;

use crate::book::{Book, Refused};
use crate::protocol::{FromClient, ToClient, MAX_LINE};
use crate::request::{Request, Script, VERSION};

/// Seconds a request waits for its answer.
pub const TTL: u64 = 120;
/// SHA-256 of no input at all; commands are given none yet.
const NO_STDIN: [u8; 32] = [
    0xe3, 0xb0, 0xc4, 0x42, 0x98, 0xfc, 0x1c, 0x14, 0x9a, 0xfb, 0xf4, 0xc8, 0x99, 0x6f, 0xb9, 0x24,
    0x27, 0xae, 0x41, 0xe4, 0x64, 0x9b, 0x93, 0x4c, 0xa4, 0x95, 0x99, 0x1b, 0x78, 0x52, 0xb8, 0x55,
];

pub trait System: Send + Sync {
    /// Seconds.
    fn now(&self) -> u64;
    fn nonce(&self) -> Result<[u8; 32], String>;
    /// Resolves the program to a full path and refuses what can't be shown truthfully, such as a file that someone
    /// other than root could change after it was approved. A script the requester owns is read now, to be shown and
    /// run from that reading.
    fn prepare(&self, uid: u32, cwd: &str, argv: Vec<String>) -> Result<(Vec<String>, Option<Script>), String>;
    /// Runs the request as root. `output` returning false means nobody is listening any more.
    fn run(
        &self,
        request: &Request,
        output: &mut dyn FnMut(ToClient) -> bool,
    ) -> Result<i32, String>;
    /// Whether this user may see what waits, scripts and all, and answer it.
    fn may_watch(&self, uid: u32) -> bool;
    /// The keys that may approve as they are now, where they can change while the helper runs.
    fn approvers(&self) -> Option<Vec<VerifyingKey>> {
        None
    }
    /// The name a user id has here, if any.
    fn user_name(&self, _uid: u32) -> String {
        String::new()
    }
    /// The command and what was decided; never its output.
    fn log(&self, line: &str);
}

#[derive(Default)]
struct State {
    book: Book,
    /// Answers the requester has not picked up yet: the approved request, or none for no.
    decided: BTreeMap<u64, Option<Request>>,
}

pub struct Daemon<S: System> {
    system: S,
    server_id: String,
    approvers: Vec<VerifyingKey>,
    state: Mutex<State>,
    answered: Condvar,
    /// Requests waiting or running.
    busy: AtomicUsize,
    /// Replaced by an update: no new requests.
    closing: AtomicBool,
}

struct Busy<'a>(&'a AtomicUsize);

impl Drop for Busy<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

fn send(to: &mut impl Write, message: &ToClient) -> bool {
    serde_json::to_vec(message).ok().is_some_and(|mut line| {
        line.push(b'\n');
        to.write_all(&line).and_then(|()| to.flush()).is_ok()
    })
}

/// The next message, or none at the end, on a line that is too long, or on anything that isn't one.
pub fn receive(from: &mut impl BufRead) -> Option<FromClient> {
    let mut line = Vec::new();
    from.take(MAX_LINE).read_until(b'\n', &mut line).ok()?;
    if line.last() != Some(&b'\n') {
        return None;
    }
    serde_json::from_slice(&line).ok()
}

impl<S: System> Daemon<S> {
    pub fn new(system: S, server_id: String, approvers: Vec<VerifyingKey>) -> Self {
        Daemon {
            system,
            server_id,
            approvers,
            state: Mutex::default(),
            answered: Condvar::new(),
            busy: AtomicUsize::new(0),
            closing: AtomicBool::new(false),
        }
    }

    pub fn close(&self) {
        self.closing.store(true, Ordering::SeqCst);
    }

    /// Whether anything waits for an answer or is running: not the moment to leave.
    pub fn busy(&self) -> bool {
        self.busy.load(Ordering::SeqCst) > 0
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Serves one connection. `uid` is what the socket says about the other end.
    pub fn serve(&self, uid: u32, mut input: impl BufRead + Send, mut output: impl Write + Send) {
        match receive(&mut input) {
            Some(FromClient::Run { cwd, argv, reason }) => self.submit(uid, cwd, argv, reason, &mut output),
            Some(FromClient::Watch) if self.system.may_watch(uid) => self.watch(input, output),
            Some(FromClient::Watch) => {
                let why = "This account may not approve here. Run install.sh again with --watch and the user Notiq logs in as.".to_string();
                send(&mut output, &ToClient::Refused { why });
            }
            _ => {
                let why = "not understood".to_string();
                send(&mut output, &ToClient::Refused { why });
            }
        }
    }

    fn ask(&self, uid: u32, cwd: String, argv: Vec<String>, reason: String) -> Result<Request, String> {
        let (argv, script) = self.system.prepare(uid, &cwd, argv)?;
        let request = Request {
            version: VERSION,
            server_id: self.server_id.clone(),
            request_id: 0,
            nonce: self.system.nonce()?,
            requester_uid: uid,
            requester: self.system.user_name(uid),
            reason,
            run_as: "root".into(),
            cwd,
            argv,
            stdin_sha256: NO_STDIN,
            script,
            created_at: 0,
            ttl: TTL,
        };
        let now = self.system.now();
        match self.state().book.add(request, now) {
            Ok(added) => Ok(added.clone()),
            Err(Refused::Invalid(why)) => Err(why.to_string()),
            Err(_) => Err("too many requests are waiting already".into()),
        }
    }

    /// Waits for the person. None: the requester left.
    fn wait(&self, asked: &Request, output: &mut impl Write) -> Option<Result<Request, String>> {
        let id = asked.request_id;
        loop {
            {
                let mut state = self.state();
                if let Some(decision) = state.decided.remove(&id) {
                    return Some(decision.ok_or_else(|| "denied".to_string()));
                }
                if asked.expired(self.system.now()) {
                    state.book.withdraw(id);
                    return Some(Err("nobody answered in Notiq".into()));
                }
                let _ = self
                    .answered
                    .wait_timeout(state, Duration::from_millis(500));
            }
            if !send(output, &ToClient::Ping) {
                self.state().book.withdraw(id);
                return None;
            }
        }
    }

    fn submit(&self, uid: u32, cwd: String, argv: Vec<String>, reason: String, output: &mut impl Write) {
        self.busy.fetch_add(1, Ordering::SeqCst);
        let _busy = Busy(&self.busy);
        if self.closing.load(Ordering::SeqCst) {
            send(output, &ToClient::Refused { why: "the helper was just updated; ask again in a moment".into() });
            return;
        }
        let asked = match self.ask(uid, cwd, argv, reason) {
            Ok(asked) => asked,
            Err(why) => {
                send(output, &ToClient::Refused { why });
                return;
            }
        };
        let what = format!("uid {uid}: {:?} in {}", asked.argv, asked.cwd);
        let Some(decision) = self.wait(&asked, output) else {
            self.system.log(&format!("left before an answer: {what}"));
            return;
        };
        let request = match decision {
            Ok(request) => request,
            Err(why) => {
                self.system.log(&format!("refused ({why}): {what}"));
                send(output, &ToClient::Refused { why });
                return;
            }
        };
        // Nothing runs for a requester that is no longer there.
        if !send(output, &ToClient::Approved) {
            return;
        }
        self.system.log(&format!("approved: {what}"));
        let done = self.system.run(&request, &mut |part| send(output, &part));
        let last = match done {
            Ok(code) => {
                self.system.log(&format!("exit {code}: {what}"));
                ToClient::Exit { code }
            }
            Err(why) => ToClient::Refused { why },
        };
        send(output, &last);
    }

    fn approve(&self, id: u64, signature: &[u8]) -> Option<String> {
        let now = self.system.now();
        // Read for every answer: a computer just removed no longer approves.
        let current = self.system.approvers();
        let approvers = current.as_deref().unwrap_or(&self.approvers);
        let mut state = self.state();
        match state.book.approve(id, signature, approvers, now) {
            Ok(request) => {
                state.decided.insert(id, Some(request));
                self.answered.notify_all();
                None
            }
            Err(Refused::Expired) => Some("too late".into()),
            Err(Refused::BadSignature) => Some("the signature does not fit".into()),
            Err(_) => Some("no such request".into()),
        }
    }

    fn deny(&self, id: u64) {
        let mut state = self.state();
        if state.book.waiting().any(|r| r.request_id == id) {
            state.book.withdraw(id);
            state.decided.insert(id, None);
            self.answered.notify_all();
        }
    }

    /// Tells what is waiting and takes the answers, until the other end leaves.
    fn watch(&self, mut input: impl BufRead + Send, mut output: impl Write + Send) {
        if !send(&mut output, &ToClient::Version { build: crate::BUILD }) {
            return;
        }
        let output = Mutex::new(output);
        let tell = |message: &ToClient| {
            send(
                &mut *output.lock().unwrap_or_else(|e| e.into_inner()),
                message,
            )
        };
        let gone = AtomicBool::new(false);
        std::thread::scope(|scope| {
            scope.spawn(|| {
                while let Some(message) = receive(&mut input) {
                    match message {
                        FromClient::Approve { id, signature } => {
                            let refused = self.approve(id, &signature);
                            tell(&ToClient::Answered { id, refused });
                        }
                        FromClient::Deny { id } => {
                            self.deny(id);
                            tell(&ToClient::Answered { id, refused: None });
                        }
                        _ => break,
                    }
                }
                gone.store(true, Ordering::SeqCst);
            });
            let mut told: Option<Vec<u64>> = None;
            let mut quiet = 0;
            while !gone.load(Ordering::SeqCst) {
                let now = self.system.now();
                let requests: Vec<Request> = self
                    .state()
                    .book
                    .waiting()
                    .filter(|r| !r.expired(now))
                    .cloned()
                    .collect();
                let ids: Vec<u64> = requests.iter().map(|r| r.request_id).collect();
                quiet += 1;
                let sent = if told.as_ref() != Some(&ids) {
                    told = Some(ids);
                    tell(&ToClient::Waiting { requests })
                } else if quiet >= 50 {
                    tell(&ToClient::Ping)
                } else {
                    std::thread::sleep(Duration::from_millis(100));
                    continue;
                };
                quiet = 0;
                if !sent {
                    break;
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::request::sign;
    use crate::request::tests::key;
    use std::io::{BufReader, Cursor};
    use std::net::{TcpListener, TcpStream};
    use std::sync::{Arc, Mutex};

    #[derive(Default, Clone)]
    struct Fake {
        ran: Arc<Mutex<Vec<Vec<String>>>>,
    }

    impl System for Fake {
        fn may_watch(&self, uid: u32) -> bool {
            uid != 7
        }
        fn now(&self) -> u64 {
            1000
        }
        fn nonce(&self) -> Result<[u8; 32], String> {
            Ok([9; 32])
        }
        fn prepare(&self, _uid: u32, _cwd: &str, mut argv: Vec<String>) -> Result<(Vec<String>, Option<Script>), String> {
            let program = argv.first_mut().ok_or("no command")?;
            if program == "bad" {
                return Err("a file others can change".into());
            }
            *program = format!("/usr/bin/{program}");
            Ok((argv, None))
        }
        fn run(
            &self,
            request: &Request,
            output: &mut dyn FnMut(ToClient) -> bool,
        ) -> Result<i32, String> {
            self.ran.lock().unwrap().push(request.argv.clone());
            output(ToClient::Out {
                data: b"ok".to_vec(),
            });
            Ok(3)
        }
        fn log(&self, _line: &str) {}
    }

    fn line(message: &FromClient) -> Vec<u8> {
        let mut bytes = serde_json::to_vec(message).unwrap();
        bytes.push(b'\n');
        bytes
    }

    type Ends = (BufReader<TcpStream>, TcpStream);

    /// A connection to the daemon, served on its own thread.
    fn connect(daemon: &Arc<Daemon<Fake>>) -> Ends {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (server, _) = listener.accept().unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        let daemon = daemon.clone();
        std::thread::spawn(move || {
            daemon.serve(1000, BufReader::new(server.try_clone().unwrap()), server)
        });
        (BufReader::new(client.try_clone().unwrap()), client)
    }

    /// The next message that isn't a ping.
    fn next(ends: &mut Ends) -> ToClient {
        loop {
            let mut text = String::new();
            ends.0.read_line(&mut text).unwrap();
            let message = serde_json::from_str(&text).unwrap();
            if message != ToClient::Ping && !matches!(message, ToClient::Version { .. }) {
                return message;
            }
        }
    }

    fn put(ends: &mut Ends, message: &FromClient) {
        ends.1.write_all(&line(message)).unwrap();
    }

    /// A requester and a watcher that has been told about its request.
    fn asked(daemon: &Arc<Daemon<Fake>>) -> (Ends, Ends, Request) {
        let mut watcher = connect(daemon);
        put(&mut watcher, &FromClient::Watch);
        assert_eq!(next(&mut watcher), ToClient::Waiting { requests: vec![] });
        let mut requester = connect(daemon);
        put(
            &mut requester,
            &FromClient::Run {
                cwd: "/root".into(),
                argv: vec!["id".into()],
                reason: "who am I".into(),
            },
        );
        let ToClient::Waiting { requests } = next(&mut watcher) else {
            panic!("not told");
        };
        (requester, watcher, requests[0].clone())
    }

    fn daemon(fake: &Fake) -> Arc<Daemon<Fake>> {
        Arc::new(Daemon::new(
            fake.clone(),
            "srv".into(),
            vec![key(1).verifying_key()],
        ))
    }

    #[test]
    fn a_signed_request_runs_once_and_its_output_comes_back() {
        let fake = Fake::default();
        let (mut requester, mut watcher, request) = asked(&daemon(&fake));
        assert_eq!(request.argv, ["/usr/bin/id"]);
        assert_eq!(request.requester_uid, 1000);

        let approve = |signer| FromClient::Approve {
            id: request.request_id,
            signature: sign(&request, &key(signer)).to_vec(),
        };
        // The list may change in between, so only the answers are looked at.
        let answered = |watcher: &mut Ends| loop {
            if let ToClient::Answered { refused, .. } = next(watcher) {
                return refused;
            }
        };
        put(&mut watcher, &approve(2));
        assert_eq!(
            answered(&mut watcher).unwrap(),
            "the signature does not fit"
        );
        assert!(fake.ran.lock().unwrap().is_empty());

        put(&mut watcher, &approve(1));
        assert_eq!(answered(&mut watcher), None);
        assert_eq!(next(&mut requester), ToClient::Approved);
        assert_eq!(
            next(&mut requester),
            ToClient::Out {
                data: b"ok".to_vec()
            }
        );
        assert_eq!(next(&mut requester), ToClient::Exit { code: 3 });

        put(&mut watcher, &approve(1));
        assert_eq!(answered(&mut watcher).unwrap(), "no such request");
        assert_eq!(fake.ran.lock().unwrap().len(), 1);
    }

    #[test]
    fn a_denied_request_does_not_run() {
        let fake = Fake::default();
        let (mut requester, mut watcher, request) = asked(&daemon(&fake));
        put(
            &mut watcher,
            &FromClient::Deny {
                id: request.request_id,
            },
        );
        assert_eq!(
            next(&mut requester),
            ToClient::Refused {
                why: "denied".into()
            }
        );
        assert!(fake.ran.lock().unwrap().is_empty());
    }

    #[test]
    fn what_cannot_be_shown_truthfully_or_read_is_refused() {
        let daemon = daemon(&Fake::default());
        let refused = |input: Vec<u8>| {
            let mut out = Vec::new();
            daemon.serve(1000, Cursor::new(input), &mut out);
            String::from_utf8(out).unwrap()
        };
        let bad = FromClient::Run {
            cwd: "/".into(),
            argv: vec!["bad".into()],
            reason: String::new(),
        };
        assert!(refused(line(&bad)).contains("others can change"));
        assert!(refused(b"{\"op\":\"run\"}\n".to_vec()).contains("not understood"));
        assert!(refused(vec![b'a'; MAX_LINE as usize + 10]).contains("not understood"));
        let mut out = Vec::new();
        daemon.serve(7, Cursor::new(line(&FromClient::Watch)), &mut out);
        assert!(String::from_utf8(out).unwrap().contains("may not approve"));
        daemon.close();
        let fine = FromClient::Run { cwd: "/".into(), argv: vec!["id".into()], reason: String::new() };
        assert!(refused(line(&fine)).contains("just updated"));
        // A requester can't hand in its own answer.
        let own = FromClient::Approve {
            id: 1,
            signature: vec![0; 64],
        };
        assert!(refused(line(&own)).contains("not understood"));
    }
}
