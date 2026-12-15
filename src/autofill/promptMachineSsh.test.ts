import { describe, expect, it } from "vitest";
import type { SshTerminalRequest } from "../lib/sshTerminal";
import { IDLE, step, type Effect, type Job, type PromptEvent, type PromptState } from "./promptMachine";

const job: Job = { kind: "ssh", req: { id: "7" } };
const request = (o: Partial<SshTerminalRequest> = {}): SshTerminalRequest => ({
  id: 7, kind: "connect", alias: "web", title: "Web server", target: "me@web.example:22", locked: false, hostKey: null,
  program: "PowerShell", programPath: null, ...o,
});
const start = (unlocked = true, exists = true): PromptEvent => ({ type: "start", job, exists, unlocked, trusted: false });

function run(s: PromptState, ...events: PromptEvent[]) {
  const effects: Effect[] = [];
  for (const ev of events) { const r = step(s, ev); s = r.state; effects.push(...r.effects); }
  return { state: s, effects };
}
const kinds = (fx: Effect[]) => fx.map((e) => e.kind);
const no: Effect = { kind: "sshAnswer", id: "7", allow: false, remember: false };

describe("prompt state machine: terminal (ssh) question", () => {
  it("unlocked: reads the question, shows it, and Allow answers it once", () => {
    let r = run(IDLE, start());
    expect(r.state).toMatchObject({ stage: "checking", silent: false });
    expect(r.effects).toEqual([{ kind: "sshLoad" }]);
    r = run(r.state, { type: "sshLoaded", request: request() });
    expect(r.state).toMatchObject({ stage: "ssh", remember: false, busy: false });
    expect(r.effects).toEqual([{ kind: "show" }]);
    r = run(r.state, { type: "allow" }, { type: "allow" });
    expect(r.effects).toEqual([{ kind: "sshAnswer", id: "7", allow: true, remember: false }]);
    r = run(r.state, { type: "answered" });
    expect(r.state).toBe(IDLE);
    expect(kinds(r.effects)).toEqual(["finish"]);
  });

  it("locked: the unlock form comes first, then the question is read", () => {
    let r = run(IDLE, start(false));
    expect(r.state.stage).toBe("locked");
    expect(kinds(r.effects)).toEqual(["show"]);
    r = run(r.state, { type: "unlocked" });
    expect(r.state).toMatchObject({ stage: "checking" });
    expect(r.effects).toEqual([{ kind: "sshLoad" }]);
  });

  it("closing the unlock form answers the terminal with a no", () => {
    const r = run(IDLE, start(false), { type: "deny" });
    expect(r.effects).toEqual([{ kind: "show" }, no, { kind: "finish" }]);
    expect(r.state).toBe(IDLE);
  });

  it("without any vault the terminal is refused at once", () => {
    expect(run(IDLE, start(false, false)).effects).toEqual([no, { kind: "finish" }]);
  });

  it("Deny answers no; remember is sent only with Allow, and never for a host key", () => {
    const shown = run(IDLE, start(), { type: "sshLoaded", request: request() }).state;
    expect(run(shown, { type: "deny" }).effects).toEqual([no, { kind: "finish" }]);
    expect(run(shown, { type: "sshRemember", on: true }, { type: "allow" }).effects)
      .toEqual([{ kind: "sshAnswer", id: "7", allow: true, remember: true }]);
    const key = { host: "web.example", port: 22, alg: "ssh-ed25519", fp: "SHA256:abc" };
    const trust = run(IDLE, start(), { type: "sshLoaded", request: request({ kind: "trust", hostKey: key }) }).state;
    expect(run(trust, { type: "sshRemember", on: true }, { type: "allow" }).effects)
      .toEqual([{ kind: "sshAnswer", id: "7", allow: true, remember: false }]);
  });

  it("a host key that wasn't shown, or a missing target, can't be allowed", () => {
    const noKey = run(IDLE, start(), { type: "sshLoaded", request: request({ kind: "trust", hostKey: null }) });
    expect(run(noKey.state, { type: "allow" }).effects).toEqual([]);
    const noTarget = run(IDLE, start(), { type: "sshLoaded", request: request({ target: "" }) });
    expect(run(noTarget.state, { type: "allow" }).effects).toEqual([]);
  });

  it("a question that is already gone ends quietly", () => {
    const r = run(IDLE, start(), { type: "sshLoaded", request: null });
    expect(r.state).toBe(IDLE);
    expect(kinds(r.effects)).toEqual(["sshLoad", "finish"]);
  });

  it("the vault locking while it is shown goes back to the unlock form, not a refusal", () => {
    let r = run(IDLE, start(), { type: "sshLoaded", request: request() }, { type: "vaultLocked" });
    expect(r.state).toMatchObject({ stage: "locked", job });
    r = run(r.state, { type: "unlocked" });
    expect(r.effects).toEqual([{ kind: "sshLoad" }]);
  });

  it("the vault locking while it is read shows the unlock form (the window wasn't up yet)", () => {
    const r = run(IDLE, start(), { type: "vaultLocked" });
    expect(r.state.stage).toBe("locked");
    expect(r.effects).toEqual([{ kind: "sshLoad" }, { kind: "show" }]);
  });

  it("Rust giving up (timeout, ssh left) drops it without answering", () => {
    const r = run(IDLE, start(), { type: "sshLoaded", request: request() }, { type: "cancel", id: "7" });
    expect(r.state).toBe(IDLE);
    expect(kinds(r.effects)).toEqual(["sshLoad", "show", "finish"]);
    expect(run(IDLE, start(), { type: "cancel", id: "8" }).state.stage).toBe("checking");
  });
});
