<p align="center">
  <img src="src/assets/logo.png" alt="Notiq" width="120" />
</p>

<h1 align="center">Notiq</h1>

<p align="center">
  <b>Your servers, SSH keys and passwords in one place, on your own PC, with no account.</b><br/>
  Free, open-source SSH client, server dashboard and encrypted vault for Windows and Linux, with a Markdown editor built in.
</p>

<p align="center">
  <a href="https://trexolab-solution.github.io/notiq/"><b>Website</b></a> &nbsp;·&nbsp;
  <a href="https://trexolab-solution.github.io/notiq/guide.html"><b>Guide</b></a> &nbsp;·&nbsp;
  <a href="https://github.com/trexolab-solution/notiq/releases/latest"><b>Download</b></a> &nbsp;·&nbsp;
  <a href="https://github.com/trexolab-solution/notiq/issues"><b>Issues</b></a> &nbsp;·&nbsp;
  <a href="https://trexolab-solution.github.io/notiq/privacy.html"><b>Privacy</b></a>
</p>

<p align="center">
  <a href="https://github.com/trexolab-solution/notiq/releases/latest"><img src="https://img.shields.io/github/v/release/trexolab-solution/notiq?style=flat-square&label=release&color=0969da" alt="Latest release" /></a>
  <a href="https://github.com/trexolab-solution/notiq/blob/main/LICENSE"><img src="https://img.shields.io/github/license/trexolab-solution/notiq?style=flat-square&color=e05d44" alt="MIT license" /></a>
  <a href="https://github.com/trexolab-solution/notiq/stargazers"><img src="https://img.shields.io/github/stars/trexolab-solution/notiq?style=flat-square&color=ffd700" alt="Stars" /></a>
  <a href="https://tauri.app/"><img src="https://img.shields.io/badge/built%20with-Tauri%20v2-e68a00?style=flat-square" alt="Built with Tauri" /></a>
</p>

<p align="center">
  <img src="docs/notiq-demo.gif" alt="Saving a server in Notiq, then opening its terminal, its files and the server dashboard" width="900" />
  <br/>
  <sub>Notiq's own interface, with sample servers.</sub>
</p>

---

## What it is

Notiq is for developers who look after their own VPS and servers. Save a server once, then open it in a terminal or a file manager, watch it on a dashboard, or use `ssh name` from your own shell. The key or password stays in an encrypted vault on your PC. Your notes live beside them, in a Markdown editor built on the engine behind VS Code. It works offline.

## Highlights

| | |
|---|---|
| **SSH terminal and file manager** | Built-in SSH client, nothing to install. Open a saved server in a terminal, or in a file manager over SFTP: browse, edit files, drag and drop, folders, Trash, reconnect, and your own PC's folders beside the server's. |
| **Server dashboard** | Every saved Linux server in one grid with live CPU, memory, fullest disk and uptime. |
| **SSH from your own terminal** | Windows. `ssh name` in PowerShell or VS Code Remote-SSH uses a saved server; Notiq signs in after you allow it, so the key stays in the vault. Off until you turn it on, and off again when Notiq quits. |
| **Root commands you approve** | Linux servers, experimental. An AI agent asks for a root command; it runs only after you approve it in Notiq with your master password or Windows Hello. The sudo password never goes to the agent. |
| **SSH tunnels** | Open ports on your PC that lead to ports on a saved server, from its SSH entry: several at once, closed together or one by one. Saved for next time; they keep running when the vault locks unless you choose otherwise. |
| **Secure Vault** | Passwords, SSH keys, cards, Wi-Fi, identities, 2-step codes and private notes in one encrypted file, behind a master password and a recovery key. Reminders before cards, licenses and certificates expire. |
| **Markdown editor** | Live (write and read in one pane), Source (Monaco) and Preview. Tables, task lists, Mermaid, LaTeX and `[[wiki links]]`. Tabs, 18 themes, plain `.md` files on your disk. `Ctrl+K` finds anything, and each note lists the notes that link to it. Edits protected files such as `hosts` after you allow administrator access. |
| **Vault Sync** | Optional. Use one vault on all your PCs, end-to-end encrypted through your own Google Drive. Off until you turn it on. |
| **Browser autofill** | A browser extension fills logins and passkeys, and shows 2-step codes; every fill is approved in Notiq. |
| **Android app** | View and copy your vault logins and 2-step codes on your phone, and autofill logins in apps and browsers, through your synced vault. [Download the APK](https://github.com/trexolab-solution/notiq/releases/download/android/Notiq-android.apk) (64-bit). |
| **Whiteboard** | An Excalidraw canvas beside your notes. |
| **Terminal, sticky notes, command palette** | A shell under your notes, sticky notes that float above other windows, and `Ctrl+Shift+P` for everything. |
| **AI, only if you want it** | Off by default. Run it locally with Ollama, or use Ollama Cloud, OpenRouter, NVIDIA NIM or any OpenAI-compatible service with your own key. |

See all of it, with demos, on the [website](https://trexolab-solution.github.io/notiq/).

## Is it safe to keep my keys in it?

- **On disk:** everything in the vault is one encrypted file, names and folders included. Your master password goes through Argon2id (64 MiB, 3 passes), and the data is sealed with XChaCha20-Poly1305.
- **What leaves your PC:** the vault goes nowhere unless you turn on sync, and then only encrypted, to your own Google Drive. Connecting to your servers, update checks and the opt-in features under [Privacy](#privacy) are the other network traffic. There is no Notiq server and no telemetry.
- **Audit:** Notiq has **not** had an independent security audit. The code is open, so you can check it.
- **The limits:** a short password can be guessed by someone who copies the file, and malware on your PC can read an unlocked vault.

More in [how the vault is protected](VAULT.md#security-model).

## Get started

Each part in a few steps, with pictures, is in the **[Guide](https://trexolab-solution.github.io/notiq/guide.html)**. It is also inside the app: **Settings → General → Guide**, or `Ctrl+Shift+P` → *Open the Guide*.

| I want to | Start here |
|---|---|
| Write notes | [Write notes](https://trexolab-solution.github.io/notiq/guide.html#editor): open a file or folder, switch Source, Preview and Split |
| Keep passwords and keys safe | [Secure Vault](https://trexolab-solution.github.io/notiq/guide.html#vault): master password, recovery key, entries |
| Use one vault on every PC | [Vault Sync](https://trexolab-solution.github.io/notiq/guide.html#sync): the cloud button in the title bar |
| See my logins on my phone | [Android app](https://trexolab-solution.github.io/notiq/guide.html#phone): download the APK, sign in, enter the master password |
| Save a server | [Save a server](https://trexolab-solution.github.io/notiq/guide.html#ssh): SSH entry, key or password, server monitor |
| Open a terminal or browse its files | [Terminal and file manager](https://trexolab-solution.github.io/notiq/guide.html#terminal-files): right-click the server |
| `ssh name` in PowerShell, Command Prompt or VS Code | [SSH from your own terminal](https://trexolab-solution.github.io/notiq/guide.html#own-terminal): the power button on the entry (Windows) |
| Reach a port on my server | [SSH tunnel](https://trexolab-solution.github.io/notiq/guide.html#tunnel): the tunnel button on the entry |
| Fill logins in my browser | [Autofill](https://trexolab-solution.github.io/notiq/guide.html#autofill): the browser extension, approved in Notiq |
| Open a PC folder on my phone | [Folder on your phone](https://trexolab-solution.github.io/notiq/guide.html#phone-share): WebDAV in the status bar |

## Download

Get the latest installer from the [releases page](https://github.com/trexolab-solution/notiq/releases/latest):

- **Windows** — installer (`.exe` or `.msi`)
- **Linux** — AppImage, `.deb` or `.rpm`
- **macOS** — build from source (see below)
- **Android** — [Notiq-android.apk](https://github.com/trexolab-solution/notiq/releases/download/android/Notiq-android.apk) (64-bit), to view and copy your synced vault

Notiq updates itself from the same releases page (**Settings → Updates**).

### Set up the phone app

1. On your PC, turn on Vault Sync (**Settings → Vault → Sync**).
2. On the phone, download the APK and open it. Allow installs from your browser once; if Play Protect warns, choose **Install anyway**.
3. Sign in with the same Google account and enter your master password.

The [phone chapter of the guide](https://trexolab-solution.github.io/notiq/guide.html#phone) shows each step, with a QR code to scan.

## Build from source

You need [Node.js](https://nodejs.org/) 18+, [Bun](https://bun.sh/), [Rust](https://www.rust-lang.org/tools/install) and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your system.

```bash
git clone https://github.com/trexolab-solution/notiq.git
cd notiq
rustup target add x86_64-unknown-linux-musl aarch64-unknown-linux-musl  # bundled Linux file saver
bun install
bun run tauri dev      # run it
bun run tauri build    # make an installer
```

More in [DEVELOPMENT.md](DEVELOPMENT.md): tech stack, project structure, architecture and cross-compiling for Linux.

## Privacy

- Notes, drawings and settings are stored **locally**. There is **no telemetry**: no analytics, no crash reports, no accounts.
- **Vault Sync, AI and the breached-password check are opt-in and off by default.** Sync sends only the encrypted vault to your own Google Drive. AI sends only what a request needs to the service you configure (or nothing, with local Ollama). The breached-password check sends only the first 5 characters of a SHA-1 hash.
- Update checks only download the public release file from GitHub.

Details: [privacy policy](https://trexolab-solution.github.io/notiq/privacy.html) and [how the vault is protected](VAULT.md).

## Documentation

- [Guide](https://trexolab-solution.github.io/notiq/guide.html): every part of Notiq, step by step
- [Website](https://trexolab-solution.github.io/notiq/): features, demos and downloads
- [Keyboard shortcuts](SHORTCUTS.md)
- [The Secure Vault](VAULT.md): entry types, security model, sync and autofill
- [Developing Notiq](DEVELOPMENT.md)

## Contributing

Contributions are welcome. Fork the repository, make a focused change, check that `bun run tauri dev` still works, and open a pull request that says what changed and why. For bugs and ideas, [open an issue](https://github.com/trexolab-solution/notiq/issues).

## License

[MIT](LICENSE) © TrexoLab
