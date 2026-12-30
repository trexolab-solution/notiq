/** Notiq's side of the root helper (`sudo-helper/`): following a server and answering what it asks. */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export interface SudoSetup {
  /** What the server's /etc/notiq files hold. */
  serverId: string;
  approver: string;
  watching: boolean;
  target: string | null;
  /** Enabled can stay true while the SSH listener is connecting or paused. */
  enabled: boolean;
  reconnect: boolean;
  paused: boolean;
  /** The server's helper is older than this Notiq's. */
  /** The helper has been heard from, or put there from here. */
  installed: boolean;
  outdated: boolean;
  /** What tells this computer apart on another one's screen. */
  code: string;
  problem: string | null;
  /** The line that sets the server up, when it can be made. */
  install: string | null;
  /** One command that downloads, checks and installs; only a release build has it. */
  download: string | null;
  /** The line that takes the helper off again. */
  removal: string | null;
  /** The entry's user, and whether a password is saved with it. */
  login: string;
  passwordSaved: boolean;
  /** What may run again without asking. */
  auto: { command: string; runsLeft: number; secondsLeft: number }[];
}

export interface SudoAsk {
  key: string;
  title: string;
  target: string;
  /** Ready to read: the app has already made hidden characters visible. */
  command: string;
  folder: string;
  runAs: string;
  uid: number;
  /** The user's name on the server; empty when it has none. */
  user: string;
  /** The requester's own words, checked by nobody. */
  reason: string;
  /** Seconds since 1970 UTC, by the server's clock. */
  askedAt: number;
  secondsLeft: number;
  /** Runs a shell or interpreter: what that reaches is not checked. */
  script: boolean;
  /** A script the server read and will run, as it read it. */
  content: string | null;
  /** True: the helper update Notiq asked for. False: something that only looks like it. Null: neither. */
  update: boolean | null;
  /** A change to which computers may approve. */
  approver: { add: boolean; name: string; code: string; this: boolean } | null;
  /** It may change who approves, though not in the words Notiq uses. */
  touches: boolean;
}

export const sudoSetup = (path: string) => invoke<SudoSetup>("sudo_setup", { path });
export const sudoWatch = (path: string, on: boolean, reconnect = false) => invoke<SudoSetup>("sudo_watch", { path, on, reconnect });
export const sudoPending = () => invoke<SudoAsk[]>("sudo_pending");
export const sudoAnswer = (key: string, allow: boolean, password: string | null, remember = false, hello = false) =>
  invoke<void>("sudo_answer", { key, allow, password, remember, hello });
export interface SudoRecord {
  /** Seconds since 1970 UTC. */
  at: number;
  command: string;
  folder: string;
  user: string;
  decision: "approved" | "denied" | "automatic";
  script: string | null;
}

export const sudoHistory = (path: string) => invoke<SudoRecord[]>("sudo_history", { path });
/** Resolves with what the server printed. An empty password means the one saved with the entry. */
/** The small approval window: its page listens, has something to ask, has nothing left. */
export const sudoPrompt = (step: "ready" | "show" | "hide") => invoke<void>(`sudo_prompt_${step}`);
export const sudoPromptFit = (height: number) => invoke<void>("sudo_prompt_fit", { height });
/** What the installer writes for AI agents when asked to; a test holds it to install.sh. */
export const AGENT_NOTE = `========== NOTIQ: ROOT COMMANDS (added by Notiq) ==========

## Root commands (Notiq)

\`sudo\` is not for you here. Never ask for, type or look for a password.
To run something as root, ask the user through \`notiq-run\`:

\`\`\`bash
cd / && notiq-run --reason "What: install the nginx web server
Why: the site needs it to answer requests
Changes: installs the nginx package and starts its service
Undo: apt-get remove nginx" -- /usr/bin/apt-get install -y nginx
\`\`\`

- \`--reason\` is what the user reads before approving. Write it as those four lines, starting with exactly \`What:\`,
  \`Why:\`, \`Changes:\` and \`Undo:\`, the rest in the user's language. One plain sentence each, at most 500 characters
  in all. Under \`Changes:\` name the files, services or users touched; under \`Undo:\` your backup or how to revert, or
  "nothing changes". Don't repeat the command.
- Ask only when root is really needed. One task per request, and one request at a time.
- The user has 2 minutes to answer, then the command runs. Give your shell a timeout of at least 10 minutes. If
  your wait is cut off, an approved command keeps running: check what it did before asking again.
- Run from \`/\`, with full paths. Every path you name, also inside \`sh -c\` text, must be changeable by root only,
  so no paths in a home folder or \`/tmp\`.
- The command gets no input and a clean environment, with \`HOME=/root\`: use flags such as \`-y\`, not \`~\`, \`$HOME\`
  or your own variables.
- Call the program directly. Use \`/bin/sh -c '...'\` only for pipes or several steps.
- If you must name a path in a home folder, say in a config you write, put the steps and the new content in a
  script of your own (16 KB at most) and ask for \`/bin/sh /full/path/script.sh\`, with no option before the path.
  It runs from a copy, and the user sees only that script: don't have it copy, include or run a file others can
  change.
- Exit code 126 with a message from \`notiq-run\`: if it says \`denied\` or \`nobody answered\`, stop and tell the user.
  If it names a mistake in the request, such as a path, fix that and ask once more. Never find another way to root.
- Exit code 125: Notiq's helper can't be reached. Tell the user.

======================== END NOTIQ ========================`;
export const sudoInstall = (path: string, password: string, master: string, hello: boolean, tell: boolean) =>
  invoke<string>("sudo_install", { path, password: password || null, master: master || null, hello, tell });
export const sudoRemove = (path: string, password: string, master: string, hello: boolean, forget: boolean) =>
  invoke<string>("sudo_remove", { path, password: password || null, master: master || null, hello, forget });
/** Resolves with what the server printed, once the update was approved and ran. */
export const sudoUpdate = (path: string) => invoke<string>("sudo_update", { path });
export interface SudoDevice {
  key: string;
  name: string;
  code: string;
  this: boolean;
}

export const sudoDevices = (path: string) => invoke<SudoDevice[]>("sudo_devices", { path });
/** Null adds this computer. Resolves once a computer that already approves has said yes. */
export const sudoDeviceChange = (path: string, remove: string | null) => invoke<string>("sudo_device_change", { path, remove });
export const sudoStopAuto = (path: string) => invoke<SudoSetup>("sudo_stop_auto", { path });

/** Calls `cb` when a request arrives or goes, or a following starts or ends. Returns the way to stop. */
export function onSudoChanged(cb: () => void): () => void {
  let off: (() => void) | undefined;
  let done = false;
  void Promise.resolve()
    .then(() => listen("sudo:changed", cb))
    .then((un) => { if (done) un(); else off = un; })
    .catch(() => { /* not the desktop app */ });
  return () => { done = true; off?.(); };
}
