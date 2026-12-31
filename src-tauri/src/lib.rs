use std::sync::atomic::{AtomicBool, Ordering};

use tauri::Manager;

mod ai;
mod breach; // 0.9.1 opt-in breached-password check (HIBP range API)
mod clipboard;
mod clipboard_files; // 0.10.0 files copied in the file explorer, for the remote file manager's Ctrl+V
pub mod autofill;
mod ext_authenticator; // the extension's own 2-step codes (not in the vault, sealed by its key)
mod autofill_scan; // the extension's "Scan QR code": a 2FA QR code on the page into the vault
mod autofill_reuse; // password-reuse / phishing warning (reuse_salt, reuse_check)
mod native_host_reg; // 0.7.0 autofill
mod passkey; // experimental: passkeys (WebAuthn) in the vault, see autofill.rs "Passkeys"
mod vault;
mod vault_fs;
mod vault_share_policy;
mod vault_totp;
mod cert_info; // certificate / key file entries: what the file says about itself
mod ssh_connect; // 0.9.9 built-in terminal: reads a vault SSH entry
mod ssh_client; // 0.9.9 built-in terminal: the SSH client itself (no system ssh needed)
mod ssh_keygen; // 0.9.9 generate an SSH key in the entry form
mod ssh_config_file; // the user's SSH config: the blocks Notiq adds when asked
pub mod ssh_terminal; // use a vault SSH entry from your own terminal
#[cfg(desktop)]
mod local_list; // this PC beside the server in the file manager
#[cfg(desktop)]
mod private_store;
#[cfg(desktop)]
mod sftp_client; // 0.10.0 remote file manager over SFTP (built in)
#[cfg(desktop)]
mod server_overview; // server overview (CPU, memory, disks) in the SSH entry form
#[cfg(desktop)]
mod webdav_tls; // 0.14.0 self-signed certificate for HTTPS WebDAV sharing
#[cfg(desktop)]
mod remote_archive; // 0.14.0 compress / extract on the SFTP server (zip, unzip, tar over SSH)
#[cfg(desktop)]
mod webdav_share; // 0.13.0 read-only WebDAV server for one folder, on the local network
mod webdav_zip; // several shared items as one ZIP download
mod site_icons; // website icons for logins, off unless turned on
#[cfg(desktop)]
pub mod elevated; // read and save one protected file through a UAC / pkexec helper
mod default_editor; // "make Notiq the default text editor": registration, status, Windows' settings page
mod vault_backup;
mod vault_core;
mod vault_db;
mod vault_hlc; // 0.9.0 sync: HLC stamps + device id
mod vault_merge; // 0.9.0 sync: pure merge engine (P1)
mod profile;
mod session_lock;
mod hello; // 0.7.0 hello
mod capture_shield; // 0.9.1 hide from screen capture
// 0.7.0 quick search
mod quick_search;
mod vault_scrub; // 0.14.1 clean old copies of destroyed items
mod vault_share; // 0.14.1 share files
mod window_log; // 0.14.1 window events kept in window.log
mod error_log; // local error and crash log for "Report a bug" (never sent)
// 0.9.0 vault sync: storage providers (P2) + orchestrator (P3)
mod sync;
#[cfg(desktop)]
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, image::Image,
};

/// Set once the frontend has called show_main_window. Prevents the 8 s safety
/// timer from overriding an intentional hide-to-tray.
static MAIN_SHOWN_ONCE: AtomicBool = AtomicBool::new(false);

#[tauri::command]
fn show_main_window(webview_window: tauri::WebviewWindow) {
    MAIN_SHOWN_ONCE.store(true, Ordering::Release);
    let _ = webview_window.show();
}

// ─── Quit guard ──────────────────────────────────────────────────────────────
// Tray "Quit" asks the main window first, so unsaved vault entries (which are never
// persisted as plaintext) can be saved or knowingly dropped. The frontend opts in
// with `quit_guard_ready`; until then, or when Quit is chosen again while the
// question is still open, the app exits straight away.

static QUIT_GUARD_READY: AtomicBool = AtomicBool::new(false);
static QUIT_PENDING: AtomicBool = AtomicBool::new(false);

/// What the tray's Quit should do: `true` = ask the main window, `false` = exit now.
/// Marks a question as pending when it returns `true`.
fn quit_should_ask(ready: &AtomicBool, pending: &AtomicBool) -> bool {
    ready.load(Ordering::Acquire) && !pending.swap(true, Ordering::AcqRel)
}

#[tauri::command]
fn quit_guard_ready() {
    QUIT_GUARD_READY.store(true, Ordering::Release);
}

/// The main window decided not to quit after all (Cancel, or a save failed).
#[tauri::command]
fn quit_cancelled() {
    QUIT_PENDING.store(false, Ordering::Release);
}

#[tauri::command]
fn app_quit(app: tauri::AppHandle) {
    app.exit(0);
}

/// Returns the first non-flag CLI argument, i.e. a file path passed via
/// double-click / file-association open. Returns None when launched normally.
#[tauri::command]
fn get_open_file() -> Option<String> {
    std::env::args().nth(1).filter(|a| {
        !a.starts_with('-')
            && !a.contains("..")
            && a.len() < 32768
    })
}

// ─── Windows file-association & context-menu registration ────────────────────

#[cfg(windows)]
mod file_assoc {
    use winreg::RegKey;
    use winreg::enums::*;

    const PROG_ID: &str    = "Notiq.Note";
    const EXTS:    &[&str] = &[".md", ".markdown", ".txt", ".notiq", ".nqv", ".nqb", ".nqbackup"];

    pub fn register(exe: &str) {
        // Validate executable path contains no control characters or shell metacharacters
        if exe.chars().any(|c| c.is_control()) {
            eprintln!("file_assoc: executable path contains invalid characters, skipping registration");
            return;
        }
        if exe.contains('`') || exe.contains('$') || exe.contains('|') || exe.contains(';') || exe.contains('&') {
            eprintln!("file_assoc: executable path contains suspicious characters, skipping registration");
            return;
        }
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let classes = match hkcu.open_subkey_with_flags("Software\\Classes", KEY_ALL_ACCESS) {
            Ok(k) => k,
            Err(e) => {
                eprintln!("file_assoc: cannot open HKCU\\Software\\Classes: {}", e);
                return;
            }
        };

        // Resolve the bundled association icon sitting next to the executable.
        let assoc_icon = std::path::Path::new(exe)
            .parent()
            .map(|dir| dir.join("icons").join("association.ico"))
            .and_then(|p| if p.exists() { Some(p.to_string_lossy().into_owned()) } else { None });

        // ── ProgID ────────────────────────────────────────────────────────────
        if let Ok((prog, _)) = classes.create_subkey(PROG_ID) {
            let _ = prog.set_value("", &"Notiq Note");
            if let Ok((icon, _)) = prog.create_subkey("DefaultIcon") {
                let icon_val = match &assoc_icon {
                    Some(ico) => ico.clone(),
                    None => format!("{},0", exe),
                };
                let _ = icon.set_value("", &icon_val);
            }
            if let Ok((open, _)) = prog.create_subkey("shell\\open\\command") {
                let _ = open.set_value("", &format!("\"{}\" \"%1\"", exe));
            }
        }

        // ── Extension associations ────────────────────────────────────────────
        for ext in EXTS {
            if let Ok((key, _)) = classes.create_subkey(ext) {
                let _ = key.set_value("", &PROG_ID);
                if let Ok((ids, _)) = key.create_subkey("OpenWithProgids") {
                    let _ = ids.set_value(PROG_ID, &"");
                }
            }
        }

        // ── "Open with Notiq" on every file (*\shell) ─────────────────────────
        let verb = "*\\shell\\Open with Notiq";
        if let Ok((cmd, _)) = classes.create_subkey(format!("{}\\command", verb)) {
            let _ = cmd.set_value("", &format!("\"{}\" \"%1\"", exe));
        }
        if let Ok(parent) = classes.open_subkey_with_flags(verb, KEY_ALL_ACCESS) {
            let _ = parent.set_value("Icon", &format!("{},0", exe));
        }

        // ── Register under Applications\ so Notiq appears in "Open With" ────
        // Omitting SupportedTypes makes the app available for all file types,
        // similar to how Notepad++ registers itself.
        let exe_name = std::path::Path::new(exe)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("Notiq.exe");
        if let Ok((app_key, _)) = classes.create_subkey(format!("Applications\\{}", exe_name)) {
            let _ = app_key.set_value("FriendlyAppName", &"Notiq");
            if let Ok((icon, _)) = app_key.create_subkey("DefaultIcon") {
                let icon_val = match &assoc_icon {
                    Some(ico) => ico.clone(),
                    None => format!("{},0", exe),
                };
                let _ = icon.set_value("", &icon_val);
            }
            if let Ok((open, _)) = app_key.create_subkey("shell\\open\\command") {
                let _ = open.set_value("", &format!("\"{}\" \"%1\"", exe));
            }
        }

        // ── "Open folder in Notiq" on directory right-click ───────────────────
        for (verb, arg) in [
            ("directory\\shell\\Open with Notiq",            "%1"),
            ("directory\\background\\shell\\Open with Notiq", "%W"),
        ] {
            if let Ok((cmd, _)) = classes.create_subkey(format!("{}\\command", verb)) {
                let _ = cmd.set_value("", &format!("\"{}\" \"{}\"", exe, arg));
            }
            if let Ok(parent) = classes.open_subkey_with_flags(verb, KEY_ALL_ACCESS) {
                let _ = parent.set_value("Icon", &format!("{},0", exe));
            }
        }

        // ── Listed in Settings → Default apps ─────────────────────────────────
        crate::default_editor::register(&hkcu);

        // Notify Explorer to reload file-type associations immediately.
        // SAFETY: SHChangeNotify with SHCNE_ASSOCCHANGED + SHCNF_IDLIST accepts
        // null pointers for both dwItem1 and dwItem2 per Microsoft documentation.
        // This is a pure notification call with no memory access through the pointers.
        unsafe {
            windows_sys::Win32::UI::Shell::SHChangeNotify(
                windows_sys::Win32::UI::Shell::SHCNE_ASSOCCHANGED as i32,
                windows_sys::Win32::UI::Shell::SHCNF_IDLIST,
                std::ptr::null(),
                std::ptr::null(),
            );
        }
    }
}

// ─── Terminal (desktop-only) ──────────────────────────────────────────────────

#[cfg(desktop)]
mod term {
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex, mpsc};
    use std::time::{Duration, Instant};
    use portable_pty::{CommandBuilder, PtySize, native_pty_system};
    use tauri::{AppHandle, Emitter, Manager, State};

    const TERMINAL_BUFFER_SIZE: usize = 65536;
    /// Output is gathered for this long (or up to `TERMINAL_BATCH_MAX` bytes) before it is sent to the webview.
    const TERMINAL_BATCH_WINDOW: Duration = Duration::from_millis(4);
    const TERMINAL_BATCH_MAX: usize = 128 * 1024;
    const TERMINAL_CHANNEL_CAPACITY: usize = 64;
    const MAX_TERMINAL_INPUT: usize = 16384; // 16 KB
    const MAX_TERMINAL_COLS: u16 = 300;
    const MAX_TERMINAL_ROWS: u16 = 100;
    const ID_IN_USE: &str = "That terminal is already running. Close this one and open a new terminal.";

    /// Wrapper for `Box<dyn MasterPty>` to allow sending across threads.
    ///
    /// # Safety
    /// `portable_pty::MasterPty` on Windows wraps OS handles that are safe to use
    /// from any thread. We only ever access the inner `MasterPty` through an
    /// `Arc<Mutex<SendMaster>>`, ensuring exclusive access. The `Send` impl is
    /// required because `dyn MasterPty` is not `Send` by default (trait-object
    /// limitation), but the concrete Windows/Unix implementations are thread-safe.
    pub(super) struct SendMaster(Box<dyn portable_pty::MasterPty>);
    unsafe impl Send for SendMaster {}

    pub(super) enum TermState {
        /// A local shell on a pseudo-terminal.
        Pty { write_tx: mpsc::SyncSender<Vec<u8>>, master: Arc<Mutex<SendMaster>> },
        /// An SSH session run by the built-in client; dropping it ends the session.
        Ssh(crate::ssh_client::SshHandle),
    }

    pub struct AppTerminal(pub(super) Arc<Mutex<HashMap<u32, TermState>>>);

    impl AppTerminal {
        /// Ends every session. A page that is (re)loading has lost its panes, and with them what says which are SSH.
        pub fn end_all(&self) {
            self.0.lock().unwrap_or_else(|e| e.into_inner()).clear();
        }

        /// Ends every SSH session; local shells keep running. Each one then reports `terminal-exit`.
        pub fn end_ssh(&self) {
            self.0.lock().unwrap_or_else(|e| e.into_inner()).retain(|_, s| !matches!(s, TermState::Ssh(_)));
        }

        pub fn new() -> Self {
            AppTerminal(Arc::new(Mutex::new(HashMap::new())))
        }
    }

    #[derive(serde::Serialize, Clone)]
    struct DataPayload { id: u32, data: String }

    #[derive(serde::Serialize, Clone)]
    struct ExitPayload { id: u32 }

    #[tauri::command]
    pub fn terminal_create(
        id:    u32,
        cols:  u16,
        rows:  u16,
        ssh_path: Option<String>,
        ssh_auth: Option<String>,
        app:   AppHandle,
        state: State<'_, AppTerminal>,
        vault: State<'_, crate::vault::VaultState>,
    ) -> Result<String, String> {
        if cols == 0 || rows == 0 || cols > MAX_TERMINAL_COLS || rows > MAX_TERMINAL_ROWS {
            return Err("Invalid terminal dimensions".to_string());
        }
        let mut guard = state.0.lock()
            .map_err(|_| "Terminal state lock poisoned".to_string())?;
        // Never attach to a running session: a local-shell pane (which has no lock curtain) handed the id of an SSH
        // session would control that server. A pane ends its session (`terminal_kill`) before starting another.
        if guard.contains_key(&id) {
            return Err(ID_IN_USE.to_string());
        }

        // A saved SSH entry runs in the built-in SSH client instead of a local shell; its secrets are read here,
        // in the backend, and never leave it.
        match (ssh_path.as_deref(), ssh_auth.as_deref()) {
            (Some(path), Some(auth)) => {
                let session = crate::ssh_connect::load_session(&vault, path, crate::ssh_connect::Auth::parse(auth)?)?;
                let title = session.title.clone();
                let connect = crate::ssh_client::Connect::from_session(session)?;
                let known_path = app.path().app_data_dir().map_err(|e| e.to_string())?.join("ssh_known_hosts.json");
                let sessions_arc = Arc::clone(&state.0);
                let handle = crate::ssh_client::start(app.clone(), id, connect, known_path, cols, rows, Box::new(move || {
                    if let Ok(mut g) = sessions_arc.lock() { g.remove(&id); }
                }));
                guard.insert(id, TermState::Ssh(handle));
                return Ok(title);
            }
            (None, None) => {}
            _ => return Err("Incomplete SSH request".to_string()),
        }

        let pty  = native_pty_system();
        let pair = pty
            .openpty(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 })
            .map_err(|e| e.to_string())?;

        // Detect shell name to show in the tab title
        let (shell_name, mut cmd) = {
            #[cfg(windows)]
            {
                let mut c = CommandBuilder::new("powershell.exe");
                c.args(["-NoLogo"]);
                ("PowerShell".to_string(), c)
            }
            #[cfg(not(windows))]
            {
                let shell = std::env::var("SHELL")
                    .unwrap_or_else(|_| "/bin/bash".to_string());
                let name = shell
                    .rsplit('/')
                    .next()
                    .map(String::from)
                    .unwrap_or_else(|| "Shell".to_string());
                (name, CommandBuilder::new(shell))
            }
        };

        let home_key = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
        if let Ok(home) = std::env::var(home_key) {
            cmd.cwd(home);
        }

        pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
        drop(pair.slave);

        let master = Arc::new(Mutex::new(SendMaster(pair.master)));

        let (tx, rx) = mpsc::sync_channel::<Vec<u8>>(TERMINAL_CHANNEL_CAPACITY);

        // Reader thread — streams PTY output; clears session entry when shell exits
        let sessions_arc = Arc::clone(&state.0);
        {
            let mr   = master.clone();
            let app2 = app.clone();
            std::thread::spawn(move || {
                let mut reader = match mr.lock() {
                    Ok(guard) => match guard.0.try_clone_reader() {
                        Ok(r) => r,
                        Err(e) => {
                            eprintln!("terminal {}: failed to clone reader: {}", id, e);
                            return;
                        }
                    },
                    Err(e) => {
                        eprintln!("terminal {}: reader lock poisoned: {}", id, e);
                        return;
                    }
                };
                // The reader only reads; a second thread coalesces what it read into few, large events. One event per
                // 4 KB read floods the webview's IPC on heavy output (builds, `ls -R`, full-screen apps).
                let (out_tx, out_rx) = mpsc::sync_channel::<Vec<u8>>(256);
                let sessions_flush = Arc::clone(&sessions_arc);
                let app_flush = app2.clone();
                std::thread::spawn(move || {
                    // A batch can end in the middle of a multi-byte UTF-8 character (box-drawing, emoji, …).
                    // Hold those bytes back until the rest arrives, otherwise they render as U+FFFD garbage.
                    let mut pending: Vec<u8> = Vec::new();
                    while let Ok(first) = out_rx.recv() {
                        pending.extend_from_slice(&first);
                        let deadline = Instant::now() + TERMINAL_BATCH_WINDOW;
                        while pending.len() < TERMINAL_BATCH_MAX {
                            let left = deadline.saturating_duration_since(Instant::now());
                            if left.is_zero() { break; }
                            match out_rx.recv_timeout(left) {
                                Ok(more) => pending.extend_from_slice(&more),
                                Err(_) => break,
                            }
                        }
                        let keep_from = match std::str::from_utf8(&pending) {
                            Ok(_) => pending.len(),
                            Err(e) if e.error_len().is_none() => e.valid_up_to(),
                            Err(_) => pending.len(),
                        };
                        let rest = pending.split_off(keep_from);
                        let data = String::from_utf8_lossy(&pending).into_owned();
                        pending = rest;
                        if !data.is_empty() {
                            let _ = app_flush.emit("terminal-data", DataPayload { id, data });
                        }
                    }
                    // Shell exited and everything it printed is out: remove the session so terminal_create can
                    // restart, then notify the frontend.
                    if let Ok(mut guard) = sessions_flush.lock() {
                        guard.remove(&id);
                    }
                    let _ = app_flush.emit("terminal-exit", ExitPayload { id });
                });

                let mut buf = vec![0u8; TERMINAL_BUFFER_SIZE];
                loop {
                    match std::io::Read::read(&mut reader, &mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => { if out_tx.send(buf[..n].to_vec()).is_err() { break; } }
                    }
                }
            });
        }

        // Writer thread — forwards input bytes from the frontend to the PTY
        {
            let mw = master.clone();
            std::thread::spawn(move || {
                let mut writer = match mw.lock() {
                    Ok(guard) => match guard.0.take_writer() {
                        Ok(w) => w,
                        Err(e) => {
                            eprintln!("terminal {}: failed to take writer: {}", id, e);
                            return;
                        }
                    },
                    Err(e) => {
                        eprintln!("terminal {}: writer lock poisoned: {}", id, e);
                        return;
                    }
                };
                for data in rx {
                    if std::io::Write::write_all(&mut writer, &data).is_err() {
                        break;
                    }
                }
            });
        }

        guard.insert(id, TermState::Pty { write_tx: tx, master });
        Ok(shell_name)
    }

    #[tauri::command]
    pub fn terminal_write(
        id:    u32,
        data:  String,
        state: State<'_, AppTerminal>,
    ) -> Result<(), String> {
        if data.len() > MAX_TERMINAL_INPUT {
            return Err("Terminal input too large".to_string());
        }
        let guard = state.0.lock()
            .map_err(|_| "Terminal state lock poisoned".to_string())?;
        match guard.get(&id) {
            Some(TermState::Pty { write_tx, .. }) => {
                if let Err(e) = write_tx.send(data.into_bytes()) {
                    eprintln!("terminal {}: write channel error: {}", id, e);
                }
            }
            Some(TermState::Ssh(h)) => h.write(data.into_bytes()),
            None => {}
        }
        Ok(())
    }

    #[tauri::command]
    pub fn terminal_resize(
        id:    u32,
        cols:  u16,
        rows:  u16,
        state: State<'_, AppTerminal>,
    ) -> Result<(), String> {
        if cols == 0 || rows == 0 || cols > MAX_TERMINAL_COLS || rows > MAX_TERMINAL_ROWS {
            return Err("Invalid terminal dimensions".to_string());
        }
        let guard = state.0.lock()
            .map_err(|_| "Terminal state lock poisoned".to_string())?;
        match guard.get(&id) {
            Some(TermState::Pty { master, .. }) => {
                master.lock()
                    .map_err(|_| "Terminal master lock poisoned".to_string())?
                    .0.resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 })
                    .map_err(|e| e.to_string())?;
            }
            Some(TermState::Ssh(h)) => h.resize(cols, rows),
            None => {}
        }
        Ok(())
    }

    #[tauri::command]
    pub fn terminal_kill(id: u32, state: State<'_, AppTerminal>) -> Result<(), String> {
        // Dropping TermState closes write_tx channel → writer thread exits,
        // then the shell receives HUP from master being dropped.
        state.0.lock()
            .map_err(|_| "Terminal state lock poisoned".to_string())?
            .remove(&id);
        Ok(())
    }

    #[cfg(all(test, windows))]
    mod tests {
        use super::*;
        use std::io::{Read, Write};
        use std::time::{Duration, Instant};

        /// Same PTY calls the terminal commands make (open, spawn, writer, reader,
        /// resize), against a real ConPTY — guards portable-pty upgrades.
        #[test]
        fn conpty_spawns_echoes_and_resizes() {
            let pair = native_pty_system()
                .openpty(PtySize { rows: 24, cols: 80, pixel_width: 0, pixel_height: 0 })
                .expect("openpty");
            let mut cmd = CommandBuilder::new("cmd.exe");
            cmd.args(["/Q", "/K"]);
            let mut child = pair.slave.spawn_command(cmd).expect("spawn");
            drop(pair.slave);

            let master = SendMaster(pair.master);
            let mut reader = master.0.try_clone_reader().expect("reader");
            let mut writer = master.0.take_writer().expect("writer");
            master.0.resize(PtySize { rows: 30, cols: 100, pixel_width: 0, pixel_height: 0 }).expect("resize");

            let (tx, rx) = mpsc::channel::<Vec<u8>>();
            std::thread::spawn(move || {
                let mut buf = [0u8; 1024];
                while let Ok(n) = reader.read(&mut buf) {
                    if n == 0 || tx.send(buf[..n].to_vec()).is_err() { break; }
                }
            });

            // %OS% only expands in the shell's output, never in the echoed input.
            writer.write_all(b"echo notiq-%OS%-ok\r\n").expect("write");
            let deadline = Instant::now() + Duration::from_secs(15);
            let mut out = Vec::new();
            let mut answered_dsr = false;
            while Instant::now() < deadline {
                if let Ok(chunk) = rx.recv_timeout(Duration::from_millis(200)) {
                    out.extend(chunk);
                    // ConPTY asks for the cursor position (ESC[6n) and waits for the
                    // reply before running the shell; xterm.js answers it in the app.
                    if !answered_dsr && String::from_utf8_lossy(&out).contains("\x1b[6n") {
                        writer.write_all(b"\x1b[1;1R").expect("answer DSR");
                        answered_dsr = true;
                    }
                    if String::from_utf8_lossy(&out).contains("notiq-Windows_NT-ok") { break; }
                }
            }
            let _ = child.kill();
            let text = String::from_utf8_lossy(&out);
            assert!(text.contains("notiq-Windows_NT-ok"), "no output from the shell: {text:?}");
        }
    }
}

// ─── PDF export (desktop-only) ────────────────────────────────────────────────
//
// Silent, high-fidelity PDF export using the platform webview's native
// print-to-PDF. The frontend mounts an off-screen render of the note (mermaid,
// KaTeX, images and all) and hides everything else via @media print, then calls
// `export_pdf`, which prints the current page to `path` without any print
// dialog. Completion is reported back over the `notiq:pdf-export-result` event.
//
// Windows (WebView2) is implemented and tested. macOS (WKWebView.createPDF) and
// Linux (WebKitPrintOperation) have native silent APIs too, but are not wired up
// yet — they report a graceful "unsupported" result so the UI can surface it.

#[cfg(desktop)]
mod pdf {
    use serde::Serialize;
    use tauri::WebviewWindow;

    pub const RESULT_EVENT: &str = "notiq:pdf-export-result";

    #[derive(Serialize, Clone)]
    pub struct PdfResult {
        pub success: bool,
        pub error: String,
        pub path: String,
    }

    #[tauri::command]
    pub fn export_pdf(window: WebviewWindow, path: String) -> Result<(), String> {
        if path.trim().is_empty() {
            return Err("Empty output path".into());
        }

        #[cfg(windows)]
        {
            win::export(&window, path)
        }

        #[cfg(not(windows))]
        {
            use tauri::{Emitter, Manager};
            let msg = "PDF export is currently only supported on Windows.".to_string();
            let _ = window.app_handle().emit(
                RESULT_EVENT,
                PdfResult { success: false, error: msg.clone(), path },
            );
            Err(msg)
        }
    }

    #[cfg(windows)]
    mod win {
        use super::{PdfResult, RESULT_EVENT};
        use tauri::{Emitter, Manager, WebviewWindow};
        use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_7;
        use webview2_com::PrintToPdfCompletedHandler;
        use windows::core::{Interface, PCWSTR};

        pub fn export(window: &WebviewWindow, path: String) -> Result<(), String> {
            let app = window.app_handle().clone();
            let path_for_err = path.clone();

            window
                .with_webview(move |webview| {
                    let app = app.clone();
                    let path = path.clone();

                    let run = || -> windows::core::Result<()> {
                        unsafe {
                            let core = webview.controller().CoreWebView2()?;
                            let core7: ICoreWebView2_7 = core.cast()?;

                            // NUL-terminated UTF-16 destination path.
                            let wide: Vec<u16> =
                                path.encode_utf16().chain(std::iter::once(0)).collect();

                            let app_cb = app.clone();
                            let path_cb = path.clone();
                            let handler = PrintToPdfCompletedHandler::create(Box::new(
                                move |result: windows::core::Result<()>, is_successful: bool| {
                                    let ok = result.is_ok() && is_successful;
                                    let error = if ok {
                                        String::new()
                                    } else {
                                        format!(
                                            "WebView2 PrintToPdf failed (result={result:?}, successful={is_successful})"
                                        )
                                    };
                                    let _ = app_cb.emit(
                                        RESULT_EVENT,
                                        PdfResult { success: ok, error, path: path_cb.clone() },
                                    );
                                    Ok(())
                                },
                            ));

                            core7.PrintToPdf(PCWSTR(wide.as_ptr()), None, &handler)?;
                        }
                        Ok(())
                    };

                    if let Err(e) = run() {
                        let _ = app.emit(
                            RESULT_EVENT,
                            PdfResult { success: false, error: e.to_string(), path },
                        );
                    }
                })
                .map_err(|e| {
                    let _ = window.app_handle().emit(
                        RESULT_EVENT,
                        PdfResult {
                            success: false,
                            error: e.to_string(),
                            path: path_for_err.clone(),
                        },
                    );
                    e.to_string()
                })?;

            Ok(())
        }
    }
}

// ─── System tray (desktop-only) ──────────────────────────────────────────────

#[cfg(desktop)]
fn setup_tray(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let show_i = MenuItem::with_id(app, "show", "Show Notiq", true, None::<&str>)?;
    let new_note_i = MenuItem::with_id(app, "new_note", "New Sticky Note", true, None::<&str>)?;
    let notes_list_i = MenuItem::with_id(app, "sticky_notes_list", "Sticky Notes", true, None::<&str>)?;
    let share_i = MenuItem::with_id(app, "share_phone", "WebDAV", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit_i = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_i, &new_note_i, &notes_list_i, &share_i, &sep, &quit_i])?;

    let icon = Image::from_bytes(include_bytes!("../icons/32x32.png"))?;

    TrayIconBuilder::new()
        .icon(icon)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .tooltip(if profile::IS_DEV { "Notiq Dev" } else { "Notiq" })
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.unminimize();
                    let _ = w.show();
                    let _ = w.set_focus();
                }
            }
            "new_note" => {
                let _ = app.emit("open-sticky-note", ());
            }
            "share_phone" => {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.unminimize();
                    let _ = w.show();
                    let _ = w.set_focus();
                }
                let _ = app.emit("toggle-webdav-share", ());
            }
            "sticky_notes_list" => {
                let _ = app.emit("open-sticky-notes-list", ());
            }
            "quit" => {
                let asked = quit_should_ask(&QUIT_GUARD_READY, &QUIT_PENDING)
                    && app.get_webview_window("main").is_some()
                    && app.emit_to("main", "app-quit-requested", ()).is_ok();
                if !asked {
                    app.exit(0);
                }
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.unminimize();
                    let _ = w.show();
                    let _ = w.set_focus();
                }
            }
        })
        .build(app)?;

    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut context = tauri::generate_context!();
    if profile::IS_DEV {
        // Own identity for dev builds (see profile.rs): separate app-data folder, WebView storage and instance lock.
        let cfg = context.config_mut();
        cfg.identifier = profile::DEV_IDENTIFIER.into();
        cfg.product_name = Some("Notiq Dev".into());
        for w in cfg.app.windows.iter_mut() {
            w.title = "Notiq (Dev)".into();
        }
    }
    let builder = tauri::Builder::default();

    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
        }
        // If a file path was passed via file-association / CLI, emit it to the
        // frontend so it can open the file in a new tab.
        if let Some(file_path) = args.get(1).filter(|a| !a.starts_with('-')) {
            let _ = app.emit("open-file", file_path.clone());
        }
    }));

    let builder = builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init());

    #[cfg(desktop)]
    let builder = {
        use tauri_plugin_window_state::StateFlags;
        builder
            .manage(term::AppTerminal::new())
            .manage(sftp_client::SftpState::default())
            .manage(server_overview::OverviewState::default())
            .manage(webdav_share::WebdavState::default())
            .manage(ssh_terminal::SshTerminalState::default())
            .manage(elevated::ElevatedState::default())
            .plugin(
                tauri_plugin_window_state::Builder::default()
                    .with_state_flags(
                        StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED,
                    )
                    // Sized to its content and centred on each show; nothing to remember.
                    .with_denylist(&[autofill::PROMPT_LABEL, ssh_terminal::sudo_window::LABEL])
                    .build(),
            )
            // Auto-start on machine boot (cross-platform). The "--hidden" arg
            // is detected in `setup()` so an auto-launch starts in the tray
            // without stealing focus.
            .plugin(tauri_plugin_autostart::init(
                tauri_plugin_autostart::MacosLauncher::LaunchAgent,
                Some(vec!["--hidden"]),
            ))
            // Self-update (signed) + process control for relaunch after install.
            .plugin(tauri_plugin_updater::Builder::new().build())
            .plugin(tauri_plugin_process::init())
            // 0.7.0 quick search
            .plugin(quick_search::plugin())
    };

    let builder = builder
        .manage(vault::VaultState::default())
        .manage(sync::commands::SyncManager::default());

    #[cfg(desktop)]
    let builder = builder.invoke_handler(tauri::generate_handler![
        error_log::error_log_append,
        error_log::error_log_read,
        error_log::error_log_clear,
        show_main_window,
        quit_guard_ready,
        quit_cancelled,
        app_quit,
        get_open_file,
        pdf::export_pdf,
        term::terminal_create,
        ssh_keygen::ssh_generate_key,
        sftp_client::sftp_open,
        webdav_share::webdav_start,
        webdav_share::webdav_stop,
        webdav_share::webdav_status,
        default_editor::default_editor_status,
        site_icons::site_icons_enabled,
        site_icons::site_icons_set,
        site_icons::site_icons,
        site_icons::site_icons_fetch,
        ssh_terminal::ssh_terminal_status,
        ssh_terminal::ssh_terminal_enable,
        ssh_terminal::ssh_terminal_disable,
        ssh_terminal::ssh_terminal_config_add,
        ssh_terminal::ssh_terminal_config_remove,
        ssh_terminal::ssh_terminal_fix_access,
        ssh_terminal::ssh_terminal_overview,
        ssh_terminal::ssh_terminal_set_enabled,
        ssh_terminal::ssh_terminal_set_agents,
        ssh_terminal::ssh_terminal_stop_auto,
        ssh_terminal::sudo::sudo_setup,
        ssh_terminal::sudo::sudo_watch,
        ssh_terminal::sudo::sudo_pending,
        ssh_terminal::sudo_window::sudo_prompt_ready,
        ssh_terminal::sudo_window::sudo_prompt_show,
        ssh_terminal::sudo_window::sudo_prompt_hide,
        ssh_terminal::sudo_window::sudo_prompt_fit,
        ssh_terminal::sudo::sudo_answer,
        ssh_terminal::sudo::sudo_stop_auto,
        ssh_terminal::sudo::sudo_history,
        ssh_terminal::sudo::sudo_install,
        ssh_terminal::sudo::sudo_remove,
        ssh_terminal::sudo::sudo_update,
        ssh_terminal::sudo::sudo_devices,
        ssh_terminal::sudo::sudo_device_change,
        ssh_terminal::ssh_terminal_pending,
        ssh_terminal::ssh_terminal_answer,
        ssh_terminal::tunnel::ssh_tunnel_status,
        ssh_terminal::tunnel::ssh_tunnel_start,
        ssh_terminal::tunnel::ssh_tunnel_save,
        ssh_terminal::tunnel::ssh_tunnel_stop,
        ssh_terminal::tunnel::ssh_tunnel_close_one,
        ssh_terminal::tunnel::ssh_tunnel_remove,
        default_editor::default_editor_open_settings,
        sftp_client::sftp_close,
        sftp_client::sftp_list,
        sftp_client::sftp_props,
        sftp_client::sftp_archive_tools,
        sftp_client::sftp_compress,
        sftp_client::sftp_extract,
        sftp_client::sftp_tally,
        sftp_client::sftp_mkdir,
        sftp_client::sftp_rename,
        sftp_client::sftp_chmod,
        sftp_client::sftp_remove,
        sftp_client::sftp_cancel,
        sftp_client::sftp_download,
        sftp_client::sftp_download_zip,
        local_list::local_list,
        local_list::local_transfer,
        local_list::local_roots,
        local_list::local_home,
        sftp_client::sftp_upload,
        sftp_client::sftp_read,
        sftp_client::sftp_trash,
        sftp_client::sftp_move,
        sftp_client::sftp_copy,
        sftp_client::sftp_trash_list,
        sftp_client::sftp_trash_restore,
        sftp_client::sftp_trash_delete,
        sftp_client::sftp_trash_empty,
        clipboard_files::clipboard_files,
        clipboard_files::clipboard_stash,
        private_store::private_workspace,
        sftp_client::sftp_history,
        sftp_client::sftp_write,
        sftp_client::sftp_write_sudo,
        server_overview::server_overview_open,
        server_overview::server_overview_poll,
        server_overview::server_overview_close,
        term::terminal_write,
        term::terminal_resize,
        term::terminal_kill,
        ai::set_ai_api_key,
        ai::has_ai_api_key,
        ai::clear_ai_api_key,
        ai::ai_list_models,
        ai::ai_complete,
        ai::ai_complete_stream,
        ai::ai_cancel,
        vault::vault_status,
        vault::vault_create,
        vault::vault_unlock,
        vault::vault_unlock_with_recovery,
        vault::vault_change_password,
        vault::vault_rotate_recovery_key,
        vault::vault_take_failed_attempts,
        vault::vault_lock,
        vault::vault_write_file,
        vault::vault_read_file,
        vault::vault_set_root,
        vault::vault_default_dir,
        vault::vault_list,
        breach::breach_check_ranges,
        vault::vault_mkdir,
        vault::vault_list_trash,
        vault::vault_trash,
        vault::vault_discard_new,
        vault::vault_restore,
        vault::vault_purge,
        vault::vault_empty_trash,
        vault::vault_set_tags,
        vault::vault_set_starred,
        vault::vault_duplicate,
        vault::vault_rename,
        vault::vault_legacy_count,
        vault::vault_import_legacy,
        vault::vault_legacy_cleanup,
        // 0.7.0 backup
        vault_backup::vault_verify_password,
        vault_backup::vault_backup_export,
        vault_backup::vault_backup_inspect,
        vault_share::vault_share_preview,
        vault_share::vault_share_export,
        vault_share::vault_share_inspect,
        vault_share::vault_share_import,
        vault_backup::vault_backup_import,
        vault_backup::vault_backup_merge,
        // 0.7.0 db v2
        vault::vault_history_list,
        vault::vault_history_get,
        vault::vault_history_restore,
        vault::vault_attach_add,
        vault::vault_cert_export,
        vault::vault_cert_inspect,
        vault::vault_attach_list,
        vault::vault_attach_get,
        vault::vault_attach_export,
        vault::vault_attach_remove,
        autofill::autofill_reply,
        // 0.7.0 clipboard
        clipboard::secure_copy,
        // 0.7.0 autofill
        autofill::autofill_ui_ready,
        autofill::autofill_set_theme,
        autofill::autofill_prompt_show,
        autofill::autofill_prompt_painted,
        autofill::autofill_prompt_hide,
        autofill::autofill_prompt_keep,
        autofill::autofill_prompt_open_entry,
        autofill::autofill_incognito_get,
        autofill::autofill_incognito_set,
        native_host_reg::autofill_status,
        native_host_reg::autofill_repair,
        native_host_reg::autofill_extension_dir,
        native_host_reg::autofill_open_extension_dir,
        native_host_reg::autofill_open_browser_extensions,
        // 0.7.0 hello
        hello::hello_status,
        hello::hello_enable,
        hello::hello_disable,
        hello::hello_unlock,
        // 0.7.0 quick search
        capture_shield::capture_shield_get,
        capture_shield::capture_shield_set,
        capture_shield::capture_shield_status,
        capture_shield::capture_shield_off_for,
        quick_search::quick_search_get,
        quick_search::quick_search_set,
        quick_search::quick_search_hide,
        quick_search::quick_search_ready,
        quick_search::quick_search_show_main,
        quick_search::quick_search_reopen,
        quick_search::quick_search_index,
        quick_search::quick_search_totp,
        quick_search::vault_fingerprint,
        // 0.9.0 vault sync (P3)
        sync::commands::sync_status,
        sync::commands::sync_storage_quota,
        sync::commands::sync_connect,
        sync::commands::sync_disconnect,
        sync::commands::sync_disconnect_and_remove_vault,
        sync::commands::sync_remote_info,
        sync::commands::sync_enable,
        sync::commands::sync_join,
        sync::commands::sync_adopt_remote,
        sync::commands::sync_now,
        sync::commands::sync_network_back,
        elevated::elevated_needed,
        elevated::elevated_grant,
        elevated::elevated_read,
        elevated::elevated_write,
        elevated::elevated_revoke,
        sync::commands::sync_disable,
        sync::commands::sync_devices,
        sync::commands::sync_remove_device,
        sync::commands::sync_set_device_name,
        sync::commands::sync_apply_deletions,
        sync::commands::sync_restore_from_drive,
        sync::commands::history_cmd::sync_history_list,
        sync::commands::history_cmd::sync_history_restore,
        sync::markers::sync_markers_list,
        sync::markers::sync_marker_before,
        sync::markers::sync_marker_clear,
        sync::markers::sync_markers_clear_all,
    ]);

    #[cfg(not(desktop))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        show_main_window,
        quit_guard_ready,
        quit_cancelled,
        app_quit,
        get_open_file,
        ai::set_ai_api_key,
        ai::has_ai_api_key,
        ai::clear_ai_api_key,
        ai::ai_list_models,
        ai::ai_complete,
        ai::ai_complete_stream,
        ai::ai_cancel,
        vault::vault_status,
        vault::vault_create,
        vault::vault_unlock,
        vault::vault_unlock_with_recovery,
        vault::vault_change_password,
        vault::vault_rotate_recovery_key,
        vault::vault_take_failed_attempts,
        vault::vault_lock,
        vault::vault_write_file,
        vault::vault_read_file,
        vault::vault_set_root,
        vault::vault_default_dir,
        vault::vault_list,
        breach::breach_check_ranges,
        vault::vault_mkdir,
        vault::vault_list_trash,
        vault::vault_trash,
        vault::vault_discard_new,
        vault::vault_restore,
        vault::vault_purge,
        vault::vault_empty_trash,
        vault::vault_set_tags,
        vault::vault_set_starred,
        vault::vault_duplicate,
        vault::vault_rename,
        vault::vault_legacy_count,
        vault::vault_import_legacy,
        vault::vault_legacy_cleanup,
        // 0.7.0 backup
        vault_backup::vault_verify_password,
        vault_backup::vault_backup_export,
        vault_backup::vault_backup_inspect,
        vault_share::vault_share_preview,
        vault_share::vault_share_export,
        vault_share::vault_share_inspect,
        vault_share::vault_share_import,
        vault_backup::vault_backup_import,
        vault_backup::vault_backup_merge,
        // 0.7.0 db v2
        vault::vault_history_list,
        vault::vault_history_get,
        vault::vault_history_restore,
        vault::vault_attach_add,
        vault::vault_cert_export,
        vault::vault_cert_inspect,
        vault::vault_attach_list,
        vault::vault_attach_get,
        vault::vault_attach_export,
        vault::vault_attach_remove,
        autofill::autofill_reply,
        // 0.7.0 clipboard
        clipboard::secure_copy,
        // 0.7.0 autofill
        autofill::autofill_ui_ready,
        autofill::autofill_set_theme,
        autofill::autofill_prompt_show,
        autofill::autofill_prompt_painted,
        autofill::autofill_prompt_hide,
        autofill::autofill_prompt_keep,
        autofill::autofill_prompt_open_entry,
        autofill::autofill_incognito_get,
        autofill::autofill_incognito_set,
        native_host_reg::autofill_status,
        native_host_reg::autofill_repair,
        native_host_reg::autofill_extension_dir,
        native_host_reg::autofill_open_extension_dir,
        native_host_reg::autofill_open_browser_extensions,
        // 0.7.0 hello
        hello::hello_status,
        hello::hello_enable,
        hello::hello_disable,
        hello::hello_unlock,
        // 0.7.0 quick search
        capture_shield::capture_shield_get,
        capture_shield::capture_shield_set,
        capture_shield::capture_shield_status,
        capture_shield::capture_shield_off_for,
        quick_search::quick_search_get,
        quick_search::quick_search_set,
        quick_search::quick_search_hide,
        quick_search::quick_search_ready,
        quick_search::quick_search_show_main,
        quick_search::quick_search_reopen,
        quick_search::quick_search_index,
        quick_search::quick_search_totp,
        quick_search::vault_fingerprint,
        // 0.9.0 vault sync (P3)
        sync::commands::sync_status,
        sync::commands::sync_storage_quota,
        sync::commands::sync_connect,
        sync::commands::sync_disconnect,
        sync::commands::sync_disconnect_and_remove_vault,
        sync::commands::sync_remote_info,
        sync::commands::sync_enable,
        sync::commands::sync_join,
        sync::commands::sync_adopt_remote,
        sync::commands::sync_now,
        sync::commands::sync_network_back,
        sync::commands::sync_disable,
        sync::commands::sync_devices,
        sync::commands::sync_remove_device,
        sync::commands::sync_set_device_name,
        sync::commands::sync_apply_deletions,
        sync::commands::sync_restore_from_drive,
        sync::commands::history_cmd::sync_history_list,
        sync::commands::history_cmd::sync_history_restore,
        sync::markers::sync_markers_list,
        sync::markers::sync_marker_before,
        sync::markers::sync_marker_clear,
        sync::markers::sync_markers_clear_all,
    ]);

    // The main page starting to load (also a reload) has no terminal panes yet: whatever is still running belongs
    // to panes that are gone, and must not be reachable from new ones.
    #[cfg(desktop)]
    let builder = builder.on_page_load(|webview, payload| {
        use tauri::Manager;
        if webview.label() == "main" && matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
            webview.state::<term::AppTerminal>().end_all();
        }
    });

    #[cfg(desktop)]
    let builder = builder.on_window_event(|window, event| {
        if window.label() == quick_search::WINDOW_LABEL {
            // Hide on an outside click / app switch; Alt+F4 only hides (see quick_search.rs).
            quick_search::on_window_event(window, event);
            return;
        }
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            if window.label() == "main" {
                // Tell the frontend the window is going to the tray so the
                // Secure Vault can lock itself (it would otherwise stay unlocked).
                let _ = window.emit("vault-window-hidden", ());
                let _ = window.hide();
                api.prevent_close();
            } else if window.label() == autofill::PROMPT_LABEL {
                // Kept alive (hidden) between requests; closing it (Alt+F4) answers the open request with Deny.
                api.prevent_close();
                let _ = window.emit_to(autofill::PROMPT_LABEL, autofill::DISMISS_EVENT, ());
            } else if window.label() == ssh_terminal::sudo_window::LABEL {
                // Alt+F4 is a Deny of the request on screen.
                api.prevent_close();
                let _ = window.emit_to(ssh_terminal::sudo_window::LABEL, "sudo:dismiss", ());
            }
        }
    });

    builder
        .setup(|app| {
            // A vault that is replaced or removed takes the SSH and file-manager sessions with it (see `VaultState::set`).
            #[cfg(desktop)]
            {
                use tauri::Manager;
                let handle = app.handle().clone();
                app.state::<vault::VaultState>().set_replaced_hook(Box::new(move || {
                    handle.state::<term::AppTerminal>().end_ssh();
                    handle.state::<sftp_client::SftpState>().end_all();
                    handle.state::<ssh_terminal::SshTerminalState>().end_all();
                    // What the panes still show came from those sessions: every window clears it (while curtained).
                    let _ = tauri::Emitter::emit(&handle, vault::SESSIONS_ENDED_EVENT, ());
                }));
            }

            // Register file associations + context menu entries (Windows only)
            // (Not from a dev build: that would re-point the installed app's associations at the debug exe.)
            #[cfg(windows)]
            if !profile::IS_DEV {
                let exe = std::env::current_exe()
                    .ok()
                    .and_then(|p| p.to_str().map(String::from))
                    .unwrap_or_default();
                if !exe.is_empty() {
                    file_assoc::register(&exe);
                }
            }

            #[cfg(desktop)]
            if let Ok(dir) = app.path().app_data_dir() { window_log::init(dir.clone()); error_log::init(dir); }
            autofill::start(app.handle());
            ssh_terminal::start(app.handle());
            vault::start_expiry_watch(app.handle()); // imported items that expire are destroyed while the vault is open

            // 0.7.0 session lock
            #[cfg(desktop)]
            session_lock::start(app.handle());
            // end 0.7.0 session lock

            // 0.9.1 capture shield
            capture_shield::start(app.handle());

            // 0.7.0 quick search
            quick_search::start(app.handle());

            // 0.9.0 vault sync: per-device settings, change hook, scheduler
            sync::commands::start(app.handle());

            #[cfg(desktop)]
            setup_tray(app)?;

            // Detect `--hidden` (auto-start launch). When present, suppress the
            // 8 s safety-net show so the app stays in the tray on login.
            let auto_launched = std::env::args().any(|a| a == "--hidden");

            // Safety net: if the frontend never calls show_main_window within
            // 8 s (e.g. hydration failure), force-show so the user isn't stuck.
            // We check a flag that show_main_window sets to avoid overriding an
            // intentional hide-to-tray.
            if !auto_launched {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(8));
                    if !MAIN_SHOWN_ONCE.load(Ordering::Acquire) {
                        if let Some(w) = handle.get_webview_window("main") {
                            if !w.is_visible().unwrap_or(true) {
                                let _ = w.show();
                            }
                        }
                    }
                });
            }
            Ok(())
        })
        .build(context)
        .unwrap_or_else(|e| {
            eprintln!("Fatal: failed to run Tauri application: {}", e);
            std::process::exit(1);
        })
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                ssh_terminal::quitting(app);
            }
        });
}

#[cfg(test)]
mod quit_guard_tests {
    use super::*;

    #[test]
    fn quit_asks_once_only_when_the_frontend_is_ready() {
        let (ready, pending) = (AtomicBool::new(false), AtomicBool::new(false));
        assert!(!quit_should_ask(&ready, &pending), "no guard yet: exit straight away");
        ready.store(true, Ordering::Release);
        assert!(quit_should_ask(&ready, &pending), "first Quit asks the window");
        assert!(!quit_should_ask(&ready, &pending), "Quit again while asking: force exit");
        pending.store(false, Ordering::Release); // quit_cancelled
        assert!(quit_should_ask(&ready, &pending), "after Cancel, Quit asks again");
    }
}
