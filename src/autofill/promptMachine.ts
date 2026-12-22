import type { Lookalike } from "../lib/lookalike";
import {
  decideTrusted, defaultLoginName, indexOfAccount, indexOfIdentity, matchesForIntent, pickSaveTarget, planSave, setSaveAsNew,
  type CardMatch, type FillIntent, type IdentityMatch, type LoginMatch, type SavePlan, type SaveRequest,
} from "../lib/autofill";
import { copyTargets, type ApprovedCopy } from "../lib/autofillPopup";
import type { SshTerminalRequest } from "../lib/sshTerminal";
import { defaultPasskeyTarget, type PasskeyCreateReq, type PasskeyGetReq, type PasskeyMatch } from "../lib/passkeys";

/**
 * The autofill prompt window's state machine, kept pure so every transition is unit-tested.
 * `step(state, event)` returns the next state plus the side effects the window must run, in order
 * (reply to Rust, show / hide the window, scan the vault, release credentials, save a login).
 *
 *   idle ─start─▶ locked ─unlocked─▶ checking ─scanned─▶ request ─allow/deny─▶ idle
 *               └─────────(vault open)────────▶ checking            save ─confirm/deny─▶ idle
 *
 * A trusted site, no match and an unchanged save are answered from `checking` without `show`.
 *
 * A terminal (ssh) connection waiting for the user (`ssh` job) is asked here too, like a browser request, so the
 * main window is never raised: the unlock form while the vault is locked, then the connection or host key to allow.
 *   idle ─start─▶ (locked ─unlocked─▶) checking ─sshLoaded─▶ ssh ─allow/deny─▶ idle
 *
 * Card fills (`fill_card`) take the same path but are never trusted or filled without a pick:
 *   idle ─start─▶ (locked ─unlocked─▶) checking ─cardsScanned─▶ card ─allow/deny─▶ idle
 *
 * Identity fills (`fill_identity`) likewise: never trusted, always picked (the request's `account` only
 * pre-selects one), and the window names the site that gets it:
 *   idle ─start─▶ (locked ─unlocked─▶) checking ─identitiesScanned─▶ identity ─allow/deny─▶ idle
 *
 * Passkeys (experimental) likewise are never trusted and always need an Allow:
 *   idle ─start─▶ (locked ─unlocked─▶) checking ─passkeyTargetsScanned─▶ passkeyCreate ─allow/deny─▶ idle
 *   idle ─start─▶ (locked ─unlocked─▶) checking ─passkeysScanned─▶ passkeyGet ─allow/deny─▶ idle
 * A sign-in with no usable passkey is answered `no_passkey` without showing anything (the browser then uses its
 * own passkey dialog).
 */

/** `account`: optional vault-relative path the extension asks for (from an earlier `choose` reply).
 *  `intent: "code"`: a separate 2FA page wants only the TOTP code (only logins with a 2FA secret count). */
export interface FillReq {
  id: string; host: string; account?: string; intent?: FillIntent;
  /** The toolbar popup's copy (0.9.0): approved like a fill, but Notiq copies the value instead of sending it.
   *  Always names one `account`; `"code"` also sets `intent: "code"`. */
  copy?: ApprovedCopy;
}
export interface CardReq { id: string; host: string }
/** `account`: the identity the user chose in the browser (pre-selected; the user still confirms). */
export interface IdentityReq { id: string; host: string; account?: string }
/** The toolbar popup asked the app to unlock the vault (it shows the unlock form and answers once it is open). */
export interface UnlockReq { id: string }
export type UnlockJob = { kind: "unlock"; req: UnlockReq };
export type FillJob = { kind: "fill"; req: FillReq };
export type SaveJob = { kind: "save"; req: SaveRequest };
export type CardJob = { kind: "card"; req: CardReq };
export type IdentityJob = { kind: "identity"; req: IdentityReq };
export type PasskeyCreateJob = { kind: "passkeyCreate"; req: PasskeyCreateReq };
export type PasskeyGetJob = { kind: "passkeyGet"; req: PasskeyGetReq };
/** A program on this PC wants to sign in to a saved server through Notiq. Rust holds the question; `id` is its number. */
export interface SshReq { id: string }
export type SshJob = { kind: "ssh"; req: SshReq };
export type Job = FillJob | SaveJob | CardJob | IdentityJob | PasskeyCreateJob | PasskeyGetJob | UnlockJob | SshJob;

export type PromptState =
  | { stage: "idle" }
  /** Reading the vault. `silent`: a trusted fill that must not show the window. `consent`: the user just
   *  unlocked in this very prompt (which named the site and the fill), so one clear match is filled without a second Allow. */
  | { stage: "checking"; job: Job; silent: boolean; consent?: boolean }
  | { stage: "locked"; job: Job; error: string | null; busy: boolean }
  | { stage: "request"; job: FillJob; matches: LoginMatch[]; pick: number; trust: boolean; busy: boolean }
  /** `username`: starts as the detected one; the user can type it when the page gave none (new logins only). */
  | { stage: "save"; job: SaveJob; plan: SavePlan; name: string; username: string; reveal: boolean; busy: boolean }
  /** Pick one of the vault's cards for a checkout page. */
  | { stage: "card"; job: CardJob; cards: CardMatch[]; pick: number; busy: boolean }
  /** Pick one of the vault's identities for an address / contact form. */
  | { stage: "identity"; job: IdentityJob; identities: IdentityMatch[]; pick: number; busy: boolean }
  /** Save a new passkey: on login `pick` of `logins` (this site's logins), or a new login when `pick` is -1.
   *  `excluded`: the vault already holds a passkey the site listed for this account (nothing is saved). */
  | { stage: "passkeyCreate"; job: PasskeyCreateJob; logins: LoginMatch[]; pick: number; excluded: boolean; busy: boolean }
  /** Allow a terminal connection (or trust a new server's key). `remember`: the ticked box (ten minutes for a connection,
   *  auto-approve for a command). */
  | { stage: "ssh"; job: SshJob; request: SshTerminalRequest; remember: boolean; busy: boolean }
  /** Sign in with one of this RP's saved passkeys. */
  | { stage: "passkeyGet"; job: PasskeyGetJob; passkeys: PasskeyMatch[]; pick: number; busy: boolean }
  /**
   * A fill from a page that imitates a saved site; it only informs the user. The request stays unanswered while
   * this is up (Notiq's window is only shown for a request that still waits) and gets `no_match` when closed.
   */
  | { stage: "warning"; job: FillJob; host: string; lookalike: Lookalike };

export type PromptEvent =
  | { type: "start"; job: Job; exists: boolean; unlocked: boolean; trusted: boolean }
  | { type: "unlockStarted" }
  | { type: "unlockFailed"; error: string | null }
  | { type: "unlocked" }
  | { type: "scanned"; matches: LoginMatch[]; lookalike: Lookalike | null }
  | { type: "cardsScanned"; cards: CardMatch[] }
  | { type: "identitiesScanned"; identities: IdentityMatch[] }
  | { type: "passkeyTargetsScanned"; logins: LoginMatch[]; excluded: boolean }
  | { type: "passkeysScanned"; passkeys: PasskeyMatch[] }
  /** The terminal question as Rust holds it now; null: it is gone. */
  | { type: "sshLoaded"; request: SshTerminalRequest | null }
  | { type: "sshRemember"; on: boolean }
  | { type: "failed" }
  | { type: "pick"; index: number }
  | { type: "trust"; on: boolean }
  | { type: "name"; value: string }
  | { type: "username"; value: string }
  /** Save prompt with several logins for this username: update candidate `index` … */
  | { type: "saveTarget"; index: number }
  /** … or save as a new login instead (`on: false` goes back to updating). */
  | { type: "saveAsNew"; on: boolean }
  | { type: "reveal" }
  | { type: "allow" }
  | { type: "confirmSave"; nameOk: boolean }
  | { type: "answered" }
  | { type: "deny" }
  | { type: "vaultLocked" }
  | { type: "cancel"; id: string };

export type Effect =
  | { kind: "reply"; id: string; payload: unknown }
  | { kind: "show" }
  /** Hide the window (handing the focus back if it was shown) and start the next queued request. */
  | { kind: "finish" }
  | { kind: "scan"; host: string }
  /** List the vault's cards, then dispatch `cardsScanned`. */
  | { kind: "scanCards" }
  /** Read the terminal question, then dispatch `sshLoaded`. */
  | { kind: "sshLoad" }
  /** Answer the terminal question (Rust lets ssh go on or refuses it), then dispatch `answered`. */
  | { kind: "sshAnswer"; id: string; allow: boolean; remember: boolean }
  /** List the vault's identities, then dispatch `identitiesScanned`. */
  | { kind: "scanIdentities" }
  /** Look up the credentials of `match` (only its code for `intent: "code"`), reply `{ok, …}`, then dispatch `answered`. */
  | { kind: "release"; id: string; match: LoginMatch; trustHost: string | null; intent?: FillIntent; copy?: ApprovedCopy }
  /** Reply with the picked card's fill data, then dispatch `answered`. */
  | { kind: "releaseCard"; id: string; card: CardMatch }
  /** Reply with the picked identity's fill data, then dispatch `answered`. */
  | { kind: "releaseIdentity"; id: string; identity: IdentityMatch }
  /** Write the login, reply `{ok, status}`, then dispatch `answered`. */
  | { kind: "save"; id: string; plan: SavePlan; req: SaveRequest; name: string }
  /** This site's logins (host-matched) and whether an excluded passkey exists, then `passkeyTargetsScanned`. */
  | { kind: "scanPasskeyTargets"; host: string; rpId: string; exclude: string[] }
  /** The RP's usable passkeys, then `passkeysScanned`. */
  | { kind: "scanPasskeys"; rpId: string; allow: string[] }
  /** Store the passkey on `target` (null = a new login), reply `{ok}`, then dispatch `answered`. */
  | { kind: "savePasskey"; id: string; target: LoginMatch | null; req: PasskeyCreateReq }
  /** Reply `{ok, account, credentialId}` (Rust signs), then dispatch `answered`. */
  | { kind: "releasePasskey"; id: string; match: PasskeyMatch };

export interface Step { state: PromptState; effects: Effect[] }

export const IDLE: PromptState = { stage: "idle" };

const same = (state: PromptState): Step => ({ state, effects: [] });
const end = (...effects: Effect[]): Step => ({ state: IDLE, effects: [...effects, { kind: "finish" }] });
const reply = (id: string, payload: unknown): Effect => ({ kind: "reply", id, payload });
/** Refuses a request the way its kind is told: the extension gets `error`, a terminal question gets a no. */
const refuse = (job: Job, error: string): Effect =>
  job.kind === "ssh" ? { kind: "sshAnswer", id: job.req.id, allow: false, remember: false } : reply(job.req.id, { error });
const scanFor = (job: Job): Effect => {
  switch (job.kind) {
    case "ssh": return { kind: "sshLoad" };
    case "card": return { kind: "scanCards" };
    case "identity": return { kind: "scanIdentities" };
    case "unlock": return reply(job.req.id, { ok: true }); // never scanned: an unlock job ends as soon as the vault is open
    case "passkeyCreate": return { kind: "scanPasskeyTargets", host: job.req.host, rpId: job.req.rpId, exclude: job.req.exclude };
    case "passkeyGet": return { kind: "scanPasskeys", rpId: job.req.rpId, allow: job.req.allow };
    default: return { kind: "scan", host: job.req.host };
  }
};
const release = (job: FillJob, match: LoginMatch, trustHost: string | null): Effect => ({
  kind: "release", id: job.req.id, match, trustHost, ...(job.req.intent ? { intent: job.req.intent } : {}),
  ...(job.req.copy ? { copy: job.req.copy } : {}),
});

/** The id of the request the window is busy with, if any. */
export function currentId(s: PromptState): string | null {
  return "job" in s ? s.job.req.id : null;
}

export function step(state: PromptState, ev: PromptEvent): Step {
  switch (ev.type) {
    case "start": {
      // One request at a time; the window queues the rest (see `enqueue`).
      if (state.stage !== "idle") return { state, effects: [reply(ev.job.req.id, { error: "denied" })] };
      const { job } = ev;
      // Without a vault there is nothing to unlock here (setting one up happens in Notiq itself).
      if (!ev.exists) return end(refuse(job, "locked"));
      if (job.kind === "unlock" && ev.unlocked) return end(reply(job.req.id, { ok: true }));
      if (!ev.unlocked) return { state: { stage: "locked", job, error: null, busy: false }, effects: [{ kind: "show" }] };
      // Cards and identities are never trusted: `silent` is for logins only.
      const silent = job.kind === "fill" && ev.trusted;
      return { state: { stage: "checking", job, silent }, effects: [scanFor(job)] };
    }

    case "unlockStarted":
      return state.stage === "locked" ? same({ ...state, busy: true, error: null }) : same(state);
    case "unlockFailed":
      return state.stage === "locked" ? same({ ...state, busy: false, error: ev.error }) : same(state);
    case "unlocked":
      // Trust windows end when the vault locks, so a just-unlocked vault never fills silently. Unlocking
      // here is still an explicit action on a prompt that says what it is for, so it counts as consent
      // (for a login only: a card or an identity is always picked in its own stage).
      if (state.stage !== "locked") return same(state);
      // The popup only wanted the vault open: nothing to fill, so answer and close the window.
      if (state.job.kind === "unlock") return end(reply(state.job.req.id, { ok: true }));
      return { state: { stage: "checking", job: state.job, silent: false, consent: state.job.kind === "fill" }, effects: [scanFor(state.job)] };

    case "cardsScanned": {
      if (state.stage !== "checking" || state.job.kind !== "card") return same(state);
      const job = state.job;
      if (!ev.cards.length) return end(reply(job.req.id, { error: "no_card" }));
      return { state: { stage: "card", job, cards: ev.cards, pick: 0, busy: false }, effects: [{ kind: "show" }] };
    }

    case "identitiesScanned": {
      if (state.stage !== "checking" || state.job.kind !== "identity") return same(state);
      const job = state.job;
      if (!ev.identities.length) return end(reply(job.req.id, { error: "no_identity" }));
      const pick = indexOfIdentity(ev.identities, job.req.account);
      return { state: { stage: "identity", job, identities: ev.identities, pick, busy: false }, effects: [{ kind: "show" }] };
    }

    case "passkeyTargetsScanned": {
      if (state.stage !== "checking" || state.job.kind !== "passkeyCreate") return same(state);
      const job = state.job;
      const pick = defaultPasskeyTarget(ev.logins, job.req.userName);
      return {
        state: { stage: "passkeyCreate", job, logins: ev.logins, pick, excluded: ev.excluded, busy: false },
        effects: [{ kind: "show" }],
      };
    }

    case "passkeysScanned": {
      if (state.stage !== "checking" || state.job.kind !== "passkeyGet") return same(state);
      const job = state.job;
      if (!ev.passkeys.length) return end(reply(job.req.id, { error: "no_passkey" }));
      return { state: { stage: "passkeyGet", job, passkeys: ev.passkeys, pick: 0, busy: false }, effects: [{ kind: "show" }] };
    }

    case "scanned": {
      if (state.stage !== "checking" || (state.job.kind !== "fill" && state.job.kind !== "save")) return same(state);
      const job = state.job;
      const id = job.req.id;
      if (job.kind === "save") {
        const plan = planSave(ev.matches, job.req);
        if (plan.kind === "unchanged") return end(reply(id, { ok: true, status: "unchanged" }));
        return {
          state: { stage: "save", job, plan, name: defaultLoginName(job.req.title, job.req.host), username: job.req.username, reveal: false, busy: false },
          effects: [{ kind: "show" }],
        };
      }
      if (!ev.matches.length) {
        if (!ev.lookalike) return end(reply(id, { error: "no_match" }));
        return {
          state: { stage: "warning", job, host: job.req.host, lookalike: ev.lookalike },
          effects: [{ kind: "show" }],
        };
      }
      // A code-only fill (separate 2FA page) can only use logins that have a 2FA secret.
      const usable = matchesForIntent(ev.matches, job.req.intent);
      if (!usable.length) return end(reply(id, { error: "no_code" }));
      // A popup copy names one login from its list: only that one counts (never a pick, never another login).
      const matches = job.req.copy ? copyTargets(usable, job.req.account) : usable;
      if (!matches.length) return end(reply(id, { error: "stale" }));
      if (state.silent) {
        const d = decideTrusted(matches, job.req.account);
        if (d.kind === "fill") return { state, effects: [release(job, d.match, null)] };
        if (d.kind === "choose") return end(reply(id, { choose: d.options }));
        return end(reply(id, { error: "no_match" }));
      }
      if (state.consent) {
        const d = decideTrusted(matches, job.req.account);
        if (d.kind === "fill") return { state, effects: [release(job, d.match, null)] };
      }
      return {
        state: {
          stage: "request", job, matches, trust: false, busy: false,
          pick: Math.max(0, indexOfAccount(matches, job.req.account)),
        },
        effects: [{ kind: "show" }],
      };
    }

    case "sshLoaded": {
      if (state.stage !== "checking" || state.job.kind !== "ssh") return same(state);
      const job = state.job;
      // Answered or given up meanwhile: nothing to ask.
      if (!ev.request) return end();
      // The vault locked while it was read: the unlock form first.
      if (ev.request.locked) return { state: { stage: "locked", job, error: null, busy: false }, effects: [{ kind: "show" }] };
      return { state: { stage: "ssh", job, request: ev.request, remember: false, busy: false }, effects: [{ kind: "show" }] };
    }
    case "sshRemember":
      return state.stage === "ssh" && !state.busy ? same({ ...state, remember: ev.on }) : same(state);

    case "failed":
      return state.stage === "idle" || state.stage === "warning" ? same(state) : end(refuse(state.job, "failed"));

    case "pick": {
      // A passkey's login: -1 is "New login".
      if (state.stage === "passkeyCreate") {
        return state.busy || state.excluded ? same(state) : same({ ...state, pick: Math.min(Math.max(-1, ev.index), state.logins.length - 1) });
      }
      if (state.stage === "passkeyGet") {
        return state.busy ? same(state) : same({ ...state, pick: Math.min(Math.max(0, ev.index), state.passkeys.length - 1) });
      }
      if ((state.stage !== "request" && state.stage !== "card" && state.stage !== "identity") || state.busy) return same(state);
      const n = state.stage === "card" ? state.cards.length : state.stage === "identity" ? state.identities.length : state.matches.length;
      return same({ ...state, pick: Math.min(Math.max(0, ev.index), n - 1) });
    }
    case "trust":
      return state.stage === "request" ? same({ ...state, trust: ev.on }) : same(state);
    case "name":
      return state.stage === "save" ? same({ ...state, name: ev.value }) : same(state);
    case "username":
      return state.stage === "save" && !state.busy ? same({ ...state, username: ev.value }) : same(state);
    case "saveTarget":
      return state.stage === "save" && !state.busy ? same({ ...state, plan: pickSaveTarget(state.plan, ev.index) }) : same(state);
    case "saveAsNew":
      return state.stage === "save" && !state.busy ? same({ ...state, plan: setSaveAsNew(state.plan, ev.on) }) : same(state);
    case "reveal":
      return state.stage === "save" ? same({ ...state, reveal: !state.reveal }) : same(state);

    case "allow": {
      if (state.stage === "ssh" && !state.busy) {
        const { request } = state;
        const trust = request.kind === "trust";
        // Nothing to allow without a target, or a new server's key that wasn't shown.
        if (!request.target || (trust && !request.hostKey)) return same(state);
        return {
          state: { ...state, busy: true },
          effects: [{ kind: "sshAnswer", id: state.job.req.id, allow: true, remember: request.kind !== "trust" && state.remember }],
        };
      }
      if (state.stage === "passkeyCreate" && !state.busy) {
        // The site already has this account's passkey from Notiq: say so (the user has seen why) and save nothing.
        if (state.excluded) return end(reply(state.job.req.id, { error: "excluded" }));
        const target = state.pick >= 0 ? state.logins[state.pick] ?? null : null;
        return { state: { ...state, busy: true }, effects: [{ kind: "savePasskey", id: state.job.req.id, target, req: state.job.req }] };
      }
      if (state.stage === "passkeyGet" && !state.busy) {
        const match = state.passkeys[state.pick];
        if (!match) return same(state);
        return { state: { ...state, busy: true }, effects: [{ kind: "releasePasskey", id: state.job.req.id, match }] };
      }
      if (state.stage === "card" && !state.busy) {
        const card = state.cards[state.pick];
        if (!card) return same(state);
        return { state: { ...state, busy: true }, effects: [{ kind: "releaseCard", id: state.job.req.id, card }] };
      }
      if (state.stage === "identity" && !state.busy) {
        const identity = state.identities[state.pick];
        if (!identity) return same(state);
        return { state: { ...state, busy: true }, effects: [{ kind: "releaseIdentity", id: state.job.req.id, identity }] };
      }
      if (state.stage !== "request" || state.busy) return same(state);
      const match = state.matches[state.pick];
      if (!match) return same(state);
      return {
        state: { ...state, busy: true },
        effects: [release(state.job, match, state.trust ? state.job.req.host : null)],
      };
    }
    case "confirmSave":
      if (state.stage !== "save" || state.busy || (state.plan.kind === "create" && !ev.nameOk)) return same(state);
      return {
        state: { ...state, busy: true },
        effects: [{ kind: "save", id: state.job.req.id, plan: state.plan, req: { ...state.job.req, username: state.plan.kind === "create" ? state.username.trim() : state.job.req.username }, name: state.name }],
      };
    case "answered":
      return state.stage === "idle" ? same(state) : end();

    case "deny":
      switch (state.stage) {
        case "idle": return same(state);
        case "warning": return end(reply(state.job.req.id, { error: "no_match" }));
        // Esc / × while still locked: the vault stays locked, which is what the extension is told.
        case "locked": return state.busy ? same(state) : end(refuse(state.job, "locked"));
        case "request": case "save": case "card": case "identity": case "passkeyCreate": case "passkeyGet": case "ssh":
          return state.busy ? same(state) : end(refuse(state.job, "denied"));
        case "checking": return end(refuse(state.job, "denied"));
      }
      return same(state);

    case "vaultLocked":
      // A terminal question is not cancelled by a lock: it goes back to the unlock form and carries on once open.
      if ((state.stage === "ssh" || state.stage === "checking") && state.job.kind === "ssh") {
        return {
          state: { stage: "locked", job: state.job, error: null, busy: false },
          effects: state.stage === "checking" ? [{ kind: "show" }] : [],
        };
      }
      // Locking cancels an open request (nothing may be released from a locked vault).
      if (state.stage === "warning" || state.stage === "checking" || state.stage === "request" || state.stage === "save" || state.stage === "card" || state.stage === "identity"
        || state.stage === "passkeyCreate" || state.stage === "passkeyGet") {
        return end(reply(state.job.req.id, { error: "locked" }));
      }
      return same(state);

    case "cancel":
      // Rust stopped waiting (timeout): drop the request without replying.
      return currentId(state) === ev.id ? end() : same(state);
  }
}

// ─── Waiting requests ────────────────────────────────────────────────────────

/** Requests that may wait behind the one on screen; more are refused with `denied`. */
export const MAX_QUEUE = 3;

export function enqueue(queue: Job[], job: Job, max = MAX_QUEUE): { queue: Job[]; rejected: Job | null } {
  return queue.length >= max ? { queue, rejected: job } : { queue: [...queue, job], rejected: null };
}

/** Removes a request Rust gave up on (timeout) before it reached the screen. */
export function dropFromQueue(queue: Job[], id: string): Job[] {
  return queue.filter((j) => j.req.id !== id);
}
