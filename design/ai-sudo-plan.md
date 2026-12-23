# AI sudo: approve an AI agent's root commands from Notiq

Status, 2026-12-22: **phase 1 is built.** Phase 2 has begun: the request, its signature and the helper's book of
waiting requests, the daemon, `notiq-run` and the bridge (`sudo-helper/`), tested on Linux with the test standing in
for Notiq. Notiq's side is in (`src-tauri/src/ssh_terminal/sudo.rs`): following a server, the dialog, signing after
the master password. `sudo-helper/build.sh` makes static programs
and `install.sh` puts them on a server. Release builds now carry the helper and Notiq gives one command that downloads, checks and installs it
(untried until a release is made). Approving takes the master password or Windows Hello (when Hello unlock is on).

Changed from the design below: the approval key and each entry's server id are derived from the vault key instead of
stored, and following a server is switched on per entry until the vault locks. The person may also let one root command
run again without asking (their choice over "no don't ask again for root"): the very same command, folder and user, at
most 5 times in 10 minutes, ended by lock or switching off. The risk that stays: files the program opens itself can
change between those runs.

After the first security review: a command runs only from a folder nobody but root can change; file arguments (also
inside `-f…`, `=…` and shell strings) must be root's; folder arguments must not be swappable; a long command has to be
scrolled to its end; the password must open the unlocked key. Still open: files a program or script opens by itself,
and any member of the `notiq` group can see and deny (not approve) the others' requests. A command naming a shell or
interpreter is marked in the dialog and can't be let run again. Notiq doesn't yet show the helper's hashes itself.

Known limit of the file check: it covers files named in the arguments. Files a program opens by itself (a Makefile in
the folder) and files inside a folder given as an argument are not checked, so the dialog must show the folder and say
so.

Decided for phase 2: the helper is socket-activated and exits when idle; approving asks for the master password or
Windows Hello, on by default.

## 1. Problem

An AI agent (Claude Code, Codex, …) works on a Linux server and needs one command run as root. Today the choices are
to give it passwordless sudo (it can do anything) or to type the password where it can reach it.

Goal: the user approves each root command in Notiq, and **no password ever reaches the agent, or the server**, after a
one-time setup.

### Cases

| # | Agent runs on | User drives it from | Needs the server helper |
|---|---|---|---|
| 1 | the user's PC, reaching the server over SSH | that PC | optional |
| 2 | the server | a terminal on the server | yes |
| 3 | the server | the PC, through the agent's remote control | yes (same as 2) |

Remote control only changes where the agent is watched from. The command still runs on the server.

### Not goals

- Windows (UAC) and macOS. Linux servers with systemd first.
- Approving while the PC is off or asleep.
- Judging whether a command is safe. The user does that.
- Stopping what an approved command does. Approval gives that command full root.

## 2. Who is trusted

| Part | Trusted |
|---|---|
| Notiq on the PC, with the vault unlocked | yes |
| The root helper and its files (root-owned) | yes |
| The agent, its user account, that user's shell files and processes | **no** |
| Command output, and anything read on the server | **no** (can carry prompt injection) |
| The channel between Notiq and the helper | **no** (it passes through the agent's user) |

Security must rest only on the first two rows.

**Assumption:** the agent's user has no other way to root (no `NOPASSWD` rule, not in `docker`, `lxd` or `disk`, no
writable root cron job or unit). Where this is false the feature protects nothing. The installer checks the common
cases and says so.

## 3. Design

The helper runs a command as root only if Notiq signed that exact request.

```
[server]                                                   [PC]
agent -> notiq-run -> unix socket -> notiq-sudod (root)
                                        ^   |
                    notiq-sudod bridge -+   +---- SSH exec channel ----> Notiq -> dialog -> sign
```

1. The agent runs `notiq-run -- apt-get install -y nginx`.
2. `notiq-sudod` builds a **request** and holds it.
3. Notiq, connected over its own outbound SSH session, receives the request. No port is opened and no tunnel is needed.
4. Notiq shows it. The user approves or denies.
5. Notiq signs the request with a key that stays in the vault.
6. The helper checks the signature against the request **it stored**, runs the command once, and streams the output and
   exit code back to `notiq-run`.

### 3.1 Parts

| Part | Where | Job |
|---|---|---|
| `notiq-sudod` | server, root, systemd | holds requests, verifies, runs, logs |
| `notiq-sudod bridge` | server, login user | pipes the socket to the SSH channel; no authority |
| `notiq-run` | server, agent user | submits argv, waits, prints output, exits with the command's code |
| Watcher + dialog | Notiq | keeps the channel, asks, signs |
| MCP server | Notiq | case 1: `list_servers`, `run_command`; never returns a secret |

The three server parts are one static binary.

### 3.2 Request

Canonical bytes (length-prefixed fields, versioned), all of them signed:

```
version, server_id, request_id, nonce, requester_uid, run_as,
cwd, argv[], stdin_sha256, file_sha256[], created_at, ttl
```

Rules:

- `argv` is an array. There is no shell unless argv names one (`/bin/sh -c …`), and then the whole script is shown.
- The helper resolves `argv[0]` to an absolute path **before** the request is shown.
- The environment is fixed by the helper (safe `PATH`, no `LD_*`, nothing from the caller).
- The signature is over what Notiq displayed. A bridge that changes what Notiq sees produces a signature that does not
  match the stored request, and nothing runs.
- Expiry uses the helper's own clock. A request is used once. Pending requests do not survive a restart.
- At most a few requests wait per user; more are refused, so the dialog cannot be flooded.

### 3.3 Files the command runs

Approving `sh deploy.sh` is worthless if the agent can edit `deploy.sh` afterwards. For every regular file named in
argv that a non-root user can write:

1. the helper copies it into a root-only folder when the request is made,
2. the dialog shows the content (or size and hash for a large or binary file) and marks it "writable by the agent",
3. the helper runs the copy.

This does not cover files that the script itself reads or calls. The dialog says so.

Built (phase 3, part 1), narrower than above: only the script being run is copied, when it is the program itself or
the first argument of a shell or interpreter, is owned by the requester, is text and at most 16 KB. Its text travels
in the signed request (protocol version 3), so Notiq signs what it showed, and the helper runs that text from a
folder only root can enter. `$0` names the copy. Other user-owned files are still refused: a command such as `chown`
would otherwise act on a copy and report success.

Its security review found, and these now hold: a request is named in Notiq by all its signed bytes; a `#!` line may
only name an interpreter, `env` and an interpreter, or a shell with `-e`/`-u`/`-x`; scripts naming another encoding are
refused; of the devices only null, zero, random and urandom pass; only root and the user in `/etc/notiq/watchers`
(`--watch`, by default the first `--allow`) see or answer requests; a long text has to be scrolled through, not
jumped. These fixes have not been reviewed again.

Built (phase 3, part 2): in a release build the entry can install the helper itself. The login is root, or sudo gets
the password typed there or else the one saved with the entry. The person names the agent's user and states that no
agent has run as the login account; meanwhile Notiq opens nothing new for agents on that entry and refuses while it
has connections open. It can't see an agent already on the server. Never tried on a server (needs a release). After
its security review: the agent's user must differ from the login, the master password or Hello is asked, every entry for
the same host and port is held back, and the script gets no input. These fixes have not been reviewed again.

Built (phase 3, part 3): the helper says its build number; for an older one the entry offers an update, which the
login asks for with `notiq-run`, so it is approved like any root command and needs no sudo password. A helper with
another protocol version still needs a fresh install. Never tried on a server. After its review: only the exact line
is labelled as Notiq's update, the offer doesn't depend on the version heard, files are renamed into place, the old
helper leaves once idle instead of being restarted, and perl and ruby scripts may have `#!` only at the very start.

Built (phase 4): each computer has its own approval key (random, in Notiq's data folder, encrypted with a key from the
vault), replacing the key derived from the vault. `/etc/notiq/approvers` is read for every answer. A computer asks to
be added with `notiq-run`, and one that already approves says yes after comparing its code; computers are removed the
same way, never the last one. Computers with a different vault are not supported (the server id comes from the vault).
A lost computer that holds the vault and a saved password can still install itself again: change the server's passwords.
Never tried on a server. After
its review: an update leaves the approvers alone, the helper takes only the exact form of the change command, and any
request that names the approvers file or command is warned about. The list shown comes through the login account.

Changed after 0.34.0, at the owner's choice: **Install on server** sets up the entry's own login (`--allow` and
`--watch` the same user), with the saved password, or a typed one that is then kept in the entry by default. An AI agent
may therefore share the account that has sudo. Accepted risk: an agent that already ran there could have set a trap for
the password at install time. Root commands still need the approval in Notiq. The MCP server has `run_as_root`, asked
about once, by the helper's question, and only while Notiq watches that server. Not security reviewed.

**Telling the agents** (`install.sh --tell-agents`, a ticked box in the install window): a marked block in
`/etc/claude-code/CLAUDE.md` and, for Codex, in the user's `~/.codex/AGENTS.md`, written as that user. Convenience only:
an agent that ignores it still can't get root without the approval. Removed on uninstall.

## 4. In Notiq

### 4.1 Dialog

Shows: server, user it runs as, the full command, working folder, script contents, and how long it stays open.

- Control characters, ANSI sequences and Unicode direction marks are shown escaped.
- Nothing is cut off: long commands scroll.
- Default button is Deny. Approve is enabled after a short delay, like the existing terminal access dialog.
- No "don't ask again" for root.
- An agent with screen control on the same PC could click Approve. An option (default on) asks for the master password
  or Windows Hello for every approval.

Reuse the queueing, timeout and lock behaviour of `src-tauri/src/ssh_terminal/` (`ask`), with a new kind of question.

### 4.2 Keys and records

- One Ed25519 approval key per vault, created on first use. It is not any SSH key. It is never written to the server.
- The server entry stores `server_id` together with the SSH host key it was installed through.
- A locked vault means nothing can be approved.
- Notiq and the helper each keep a log: time, command, decision, exit code. Output is not logged.

## 5. Setup

The login account used by Notiq and the agent's account should differ. Setup is the only time a password is needed.

1. Notiq checks Linux, CPU (x86_64 or arm64), systemd, and the other ways to root listed in section 2.
2. It shows what will be installed and where.
3. It installs:
   - `/usr/local/libexec/notiq-sudod` (root, 0755), from the binary bundled with Notiq
   - `/etc/notiq/approvers` (root, 0644): public keys
   - `/etc/notiq/server_id`
   - a systemd unit, and `/usr/local/bin/notiq-run`
4. It sends a test request.

**Setup is the weak moment.** If the agent already runs as the account doing the install, it can capture the password
(shell files) or swap the uploaded binary. So Notiq offers, in this order:

1. install before any agent runs on the server,
2. a one-line command for a root login or the provider's web console, with the expected SHA-256,
3. a cloud-init snippet for new servers.

Installing through the agent's own account is allowed only after a warning.

Update: a newer binary is installed through an approved request. Disable: removes the unit, the binaries, the keys.
A lost vault means installing again from root; another device is added as a second approver from an approved device.

## 6. Without the helper (case 1 only)

Notiq runs `/usr/bin/sudo -k -S -p <random> -- argv` on its own exec channel and writes the password when that exact
prompt appears. Never on any other "password:" text.

Use only when the login account is not the agent's: shell start files of the login account run before `sudo` and can
read its input. The helper is the recommended way.

## 7. When it does not work

| Situation | Result |
|---|---|
| PC off, asleep, offline, or vault locked | request expires; `notiq-run` exits with a clear message |
| Script calls `sudo` itself | normal sudo behaviour; run the whole script through `notiq-run` |
| Command asks a question | no terminal is given; use `-y` or stdin sent with the request |
| Agent does not know about it | add one line to `CLAUDE.md` / `AGENTS.md`: use `notiq-run` instead of `sudo` |

## 8. Phases

1. MCP server in Notiq and command approval, no root (case 1).
2. `notiq-sudod`, `notiq-run`, signing, the dialog, console install. No script copying: refuse user-writable files.
3. Script copy and display, in-app install, updates.
4. More than one approver device.

Phase 2 does not ship without an independent security review of the helper.

## 9. Tests

- Changed argv, cwd, server, nonce or file after signing: nothing runs.
- Replayed, expired or unknown request: nothing runs.
- A bridge that rewrites requests: nothing runs.
- Signature by a removed or foreign key: nothing runs.
- File swapped between request and run: the approved copy runs.
- Hostile command text (ANSI, bidi, very long): shown readable and complete.
- Socket flood: limited, Notiq stays usable.
- Fuzzing of the request parser.

## 10. Open questions

1. Is a root daemon acceptable, or should it be a socket-activated process that exits when idle?
2. Should Windows Hello count as approval, or only the master password?
3. Allow a read-only allow-list later (`journalctl`, `systemctl status`)? Each entry is a standing root permission, and
   several such tools can open a shell.
4. Output can contain secrets and goes to the AI provider. Is a warning at setup enough?
