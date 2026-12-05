//! One connection from ssh.exe: an SSH server toward it, Notiq's SSH client toward the real server.
//!
//! The person is asked, and the real server is signed in to, while ssh waits for the login to be offered; a refusal
//! reaches it as the server's banner. Nothing of the vault goes toward ssh: only what the server sends.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use russh::keys::PrivateKey;
use russh::server::{self, Auth, Msg, Session};
use russh::{client, Channel, ChannelMsg, Disconnect, MethodSet};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::watch;

use crate::ssh_client::Conn;

/// The signed-in connection to the real server (and the jump host under it, which has to stay alive).
pub struct Upstream {
    pub conn: Conn,
    pub _jump: Option<Conn>,
}

/// Asks and signs in. The error is shown by ssh to the person who typed the command.
pub trait Gate: Send + Sync + 'static {
    fn open(&self) -> impl std::future::Future<Output = Result<Upstream, String>> + Send;
    /// Asked every few seconds: `false` ends the connection (its entry was turned off).
    fn still_on(&self) -> bool;
}

/// How long ssh has to get from connecting to asking for a login; until then it holds a slot for nothing.
const HELLO_FOR: Duration = Duration::from_secs(20);

struct Relay<G: Gate> {
    gate: Arc<G>,
    /// Set once ssh asked to log in: from then on the person's answer sets the pace.
    asked: Arc<AtomicBool>,
    /// Set when the answer was no: the connection then only holds a slot.
    refused: Arc<AtomicBool>,
    /// Changes when access is turned off, also while the person is asked or the server is being signed in to.
    end: watch::Receiver<u64>,
    upstream: Arc<Mutex<Option<Arc<Upstream>>>>,
}

const ENDED: &str = "Notiq ended terminal access";

impl<G: Gate> Relay<G> {
    fn up(&self) -> Option<Arc<Upstream>> {
        self.upstream.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }
}

impl<G: Gate> server::Handler for Relay<G> {
    type Error = russh::Error;

    async fn authentication_banner(&mut self) -> Result<Option<String>, Self::Error> {
        self.asked.store(true, Ordering::SeqCst);
        let opened = tokio::select! {
            r = self.gate.open() => r,
            _ = self.end.changed() => Err(ENDED.to_string()),
        };
        // Turned off while signing in: nothing is kept signed in.
        let opened = match opened {
            Ok(up) if !self.gate.still_on() || self.end.has_changed().unwrap_or(true) => {
                disconnect(&up).await;
                Err(ENDED.to_string())
            }
            other => other,
        };
        match opened {
            Ok(up) => {
                *self.upstream.lock().unwrap_or_else(|e| e.into_inner()) = Some(Arc::new(up));
                Ok(None)
            }
            Err(why) => {
                self.refused.store(true, Ordering::SeqCst);
                Ok(Some(format!("Notiq: {}\r\n", plain(&why))))
            }
        }
    }

    /// The only way in, and only once the person allowed it: ssh is never asked for a password or a key.
    async fn auth_none(&mut self, _user: &str) -> Result<Auth, Self::Error> {
        Ok(if self.up().is_some() { Auth::Accept } else { Auth::reject() })
    }

    async fn channel_open_session(&mut self, channel: Channel<Msg>, reply: server::ChannelOpenHandle, session: &mut Session) -> Result<(), Self::Error> {
        let Some(up) = self.up() else { return Ok(()) };
        let handle = session.handle();
        // Not in the handler itself: while a server is slow to answer, the other channels must keep moving.
        tokio::spawn(async move {
            let Ok(remote) = up.conn.channel_open_session().await else { return };
            reply.accept().await;
            session_channel(channel, remote, handle).await;
        });
        Ok(())
    }

    /// `-L` and `-D` (VS Code needs `-D`). `-R`, agent forwarding and X11 keep the library's refusal.
    async fn channel_open_direct_tcpip(&mut self, channel: Channel<Msg>, host: &str, port: u32, from: &str, from_port: u32,
                                       reply: server::ChannelOpenHandle, _s: &mut Session) -> Result<(), Self::Error> {
        let Some(up) = self.up() else { return Ok(()) };
        let (host, from) = (host.to_string(), from.to_string());
        tokio::spawn(async move {
            let Ok(remote) = up.conn.channel_open_direct_tcpip(host, port, from, from_port).await else { return };
            reply.accept().await;
            let mut here = channel.into_stream();
            let mut there = remote.into_stream();
            let _ = tokio::io::copy_bidirectional(&mut here, &mut there).await;
        });
        Ok(())
    }
}

/// Text from errors (some of it from servers) reaches a terminal: no control characters.
fn plain(text: &str) -> String {
    text.chars().filter(|c| !c.is_control() || *c == '\n').take(600).collect::<String>().replace('\n', "\r\n")
}

/// One session channel: requests and bytes go up, answers and bytes come back.
async fn session_channel(down: Channel<Msg>, up: Channel<client::Msg>, handle: server::Handle) {
    let id = down.id();
    let (mut down_in, down_out) = down.split();
    let (mut up_in, up_out) = up.split();

    let upward = async {
        while let Some(msg) = down_in.wait().await {
            let sent = match msg {
                ChannelMsg::RequestPty { term, col_width, row_height, pix_width, pix_height, terminal_modes, .. } =>
                    up_out.request_pty(true, &term, col_width, row_height, pix_width, pix_height, &terminal_modes).await,
                ChannelMsg::SetEnv { variable_name, variable_value, .. } => up_out.set_env(false, variable_name, variable_value).await,
                ChannelMsg::RequestShell { .. } => up_out.request_shell(true).await,
                ChannelMsg::Exec { command, .. } => up_out.exec(true, command).await,
                ChannelMsg::RequestSubsystem { name, .. } => up_out.request_subsystem(true, name).await,
                ChannelMsg::WindowChange { col_width, row_height, pix_width, pix_height } =>
                    up_out.window_change(col_width, row_height, pix_width, pix_height).await,
                ChannelMsg::Signal { signal } => up_out.signal(signal).await,
                ChannelMsg::Data { data } => up_out.data_bytes(data).await,
                ChannelMsg::Eof => up_out.eof().await,
                ChannelMsg::Close => { let _ = up_out.close().await; break; }
                _ => Ok(()),
            };
            if sent.is_err() { break; }
        }
        // ssh's side is done; answers may still be coming.
        std::future::pending::<()>().await
    };

    let downward = async {
        while let Some(msg) = up_in.wait().await {
            let sent = match msg {
                ChannelMsg::Success => handle.channel_success(id).await.map_err(|_| ()),
                ChannelMsg::Failure => handle.channel_failure(id).await.map_err(|_| ()),
                ChannelMsg::Data { data } => down_out.data_bytes(data).await.map_err(|_| ()),
                ChannelMsg::ExtendedData { data, ext } => down_out.extended_data_bytes(ext, data).await.map_err(|_| ()),
                ChannelMsg::ExitStatus { exit_status } => down_out.exit_status(exit_status).await.map_err(|_| ()),
                ChannelMsg::ExitSignal { signal_name, core_dumped, error_message, lang_tag } =>
                    handle.exit_signal_request(id, signal_name, core_dumped, error_message, lang_tag).await,
                ChannelMsg::Eof => down_out.eof().await.map_err(|_| ()),
                ChannelMsg::Close => break,
                _ => Ok(()),
            };
            if sent.is_err() { break; }
        }
        let _ = down_out.close().await;
    };

    tokio::select! { _ = upward => {}, _ = downward => {} }
}

fn server_config(host_key: PrivateKey) -> Arc<server::Config> {
    Arc::new(server::Config {
        keys: vec![host_key],
        methods: MethodSet::from(&[russh::MethodKind::None][..]),
        // An idle terminal stays open (the library's default would end it after ten minutes).
        inactivity_timeout: None,
        auth_rejection_time: Duration::from_millis(200),
        auth_rejection_time_initial: Some(Duration::ZERO),
        ..Default::default()
    })
}

/// Serves one connection until ssh leaves, the server goes away, or `end` changes (access was turned off).
/// Whichever it is, the connection to the real server ends with it, and with that every command and tunnel on it.
pub async fn serve<S, G>(stream: S, host_key: PrivateKey, gate: G, mut end: watch::Receiver<u64>)
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
    G: Gate,
{
    let upstream: Arc<Mutex<Option<Arc<Upstream>>>> = Arc::default();
    run(stream, host_key, Arc::new(gate), upstream.clone(), &mut end).await;
    let signed_in = upstream.lock().unwrap_or_else(|e| e.into_inner()).take();
    if let Some(up) = signed_in {
        disconnect(&up).await;
    }
}

pub(super) async fn disconnect(up: &Upstream) {
    let _ = up.conn.disconnect(Disconnect::ByApplication, "", "").await;
    if let Some(jump) = &up._jump {
        let _ = jump.disconnect(Disconnect::ByApplication, "", "").await;
    }
}

/// Tells ssh why it is being let go. Not waited for long: one that stopped reading must not delay the rest.
async fn bye(handle: &server::Handle, why: &str) {
    let _ = tokio::time::timeout(Duration::from_secs(2), handle.disconnect(Disconnect::ByApplication, why.into(), String::new())).await;
}

async fn run<S, G>(stream: S, host_key: PrivateKey, gate: Arc<G>, upstream: Arc<Mutex<Option<Arc<Upstream>>>>, end: &mut watch::Receiver<u64>)
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
    G: Gate,
{
    let asked = Arc::new(AtomicBool::new(false));
    let epoch = *end.borrow_and_update();
    let refused = Arc::new(AtomicBool::new(false));
    let relay = Relay { gate: gate.clone(), asked: asked.clone(), refused: refused.clone(), end: end.clone(), upstream: upstream.clone() };
    // ssh leaves by itself after a no; one that stays is let go on the second look.
    let mut was_refused = false;
    let hello = tokio::time::Instant::now() + HELLO_FOR;
    let started = tokio::select! {
        s = tokio::time::timeout_at(hello, server::run_stream(server_config(host_key), stream, relay)) => s,
        _ = end.changed() => return,
    };
    let Ok(Ok(mut running)) = started else { return };
    let handle = running.handle();
    let mut check = tokio::time::interval(Duration::from_secs(5));
    loop {
        tokio::select! {
            _ = &mut running => return,
            changed = end.changed() => {
                if changed.is_ok() && *end.borrow() == epoch { continue; }
                bye(&handle, ENDED).await;
                break;
            }
            _ = tokio::time::sleep_until(hello), if !asked.load(Ordering::SeqCst) => {
                if asked.load(Ordering::SeqCst) { continue; }
                bye(&handle, "No login in time").await;
                break;
            }
            _ = check.tick() => {
                if refused.load(Ordering::SeqCst) {
                    if was_refused {
                        bye(&handle, "Refused").await;
                        break;
                    }
                    was_refused = true;
                }
                let signed_in = upstream.lock().unwrap_or_else(|e| e.into_inner()).clone();
                let why = match signed_in {
                    Some(u) if u.conn.is_closed() => "The server closed the connection",
                    Some(_) if !gate.still_on() => ENDED,
                    _ => continue,
                };
                bye(&handle, why).await;
                break;
            }
        }
    }
    // Give the message a moment to leave.
    let _ = tokio::time::timeout(Duration::from_secs(2), &mut running).await;
}
