// @vitest-environment happy-dom
/** The phone app's screens (mobile/app/web), run as they are against a stand-in for its Rust side. */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const html = readFileSync("mobile/app/web/index.html", "utf8");
const script = readFileSync("mobile/app/web/main.js", "utf8");
const SECRET = "PW-only-after-Show-42";

const ITEMS = [
  { id: "m", kind: "login", title: "Mail", subtitle: "me@example.com", folder: "Work", search: "mail work me@example.com", hasTotp: true, starred: false },
  { id: "c", kind: "card", title: "<img src=x>", subtitle: "ending 9876", folder: "", search: "<img src=x> ending 9876", hasTotp: false, starred: false },
];
const DETAIL = {
  id: "m", kind: "login", title: "Mail", folder: "Work", hasTotp: true, updatedMs: 1_700_000_000_000, notice: null,
  fields: [
    { key: "username", label: "Username", secret: false, multiline: false, value: "me@example.com" },
    { key: "password", label: "Password", secret: true, multiline: false, value: null },
  ],
};

let unlocked: boolean;
let hasCopy: boolean;
let revision = 1;
const calls: [string, unknown][] = [];
const timers: ReturnType<typeof setInterval>[] = [];

const invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
  calls.push([cmd, args]);
  const locked = () => { if (!unlocked) throw { code: "locked", message: "VAULT_LOCKED", ids: [] }; };
  switch (cmd) {
    case "vault_status": return { hasCopy, unlocked, waitS: 0, revision, summary: unlocked ? { entries: ITEMS.length, refreshedMs: 1_700_000_000_000 } : null };
    case "vault_unlock": if (args!.password !== "right") throw { code: "wrongPassword", message: "Wrong master password.", ids: [] }; unlocked = true; return {};
    case "vault_lock": unlocked = false; return null;
    case "vault_items": locked(); return ITEMS;
    case "vault_detail": locked(); return DETAIL;
    case "vault_reveal": locked(); return SECRET;
    case "vault_totp": locked(); return { code: "287082", remaining: 12, period: 30 };
    case "vault_copy": case "vault_copy_totp": locked(); return null;
    default: return null;
  }
});

const $ = (id: string) => document.getElementById(id)!;
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
const shownScreen = () => ["setup", "locked", "list", "detail"].filter((id) => !$(id).hidden);
const click = async (el: Element) => { (el as HTMLElement).click(); await settle(); };
const byLabel = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const submit = async (form: string, input: string, value: string) => {
  ($(input) as HTMLInputElement).value = value;
  $(form).dispatchEvent(new Event("submit", { cancelable: true }));
  await settle();
};

async function start(state: { unlocked: boolean; hasCopy: boolean }) {
  ({ unlocked, hasCopy } = state);
  calls.length = 0;
  document.body.innerHTML = html.slice(html.indexOf("<body>") + 6, html.indexOf("<script"));
  (window as unknown as { __TAURI__: unknown }).__TAURI__ = { core: { invoke } };
  const realInterval = window.setInterval;
  const spy = vi.spyOn(globalThis, "setInterval").mockImplementation(((fn: () => void, ms: number) => { const t = realInterval(fn, ms); timers.push(t); return t; }) as typeof setInterval);
  new Function(script)();
  await settle();
  spy.mockRestore();
}

beforeEach(() => { history.replaceState(null, ""); });
afterEach(() => { timers.splice(0).forEach(clearInterval); document.body.innerHTML = ""; });

describe("phone screens", () => {
  it("asks for the first download when the phone has no copy", async () => {
    await start({ unlocked: false, hasCopy: false });
    expect(shownScreen()).toEqual(["setup"]);
  });

  it("unlocks to the list, and a wrong password stays locked with its message", async () => {
    await start({ unlocked: false, hasCopy: true });
    expect(shownScreen()).toEqual(["locked"]);
    await submit("unlock-form", "unlock-password", "wrong");
    expect(shownScreen()).toEqual(["locked"]);
    expect(document.querySelector("#locked [data-status]")!.textContent).toBe("Wrong master password.");
    expect(($("unlock-password") as HTMLInputElement).value).toBe("");
    await submit("unlock-form", "unlock-password", "right");
    expect(shownScreen()).toEqual(["list"]);
    expect($("items").querySelectorAll(".item")).toHaveLength(2);
    expect($("summary").textContent).toContain("2 items");
  });

  it("searches, filters by kind, and shows names as plain text", async () => {
    await start({ unlocked: true, hasCopy: true });
    expect($("items").querySelector("img")).toBeNull();
    expect($("items").textContent).toContain("<img src=x>");
    const search = $("search") as HTMLInputElement;
    search.value = "WORK mail";
    search.dispatchEvent(new Event("input"));
    expect($("items").querySelectorAll(".item")).toHaveLength(1);
    search.value = "nothing like it";
    search.dispatchEvent(new Event("input"));
    expect($("empty").textContent).toBe("Nothing matches.");
    search.value = "";
    search.dispatchEvent(new Event("input"));
    await click([...$("chips").querySelectorAll("button")].find((b) => b.textContent === "Cards")!);
    expect([...$("items").querySelectorAll(".item-title")].map((e) => e.textContent)).toEqual(["<img src=x>"]);
  });

  it("keeps a secret off the page until Show, and takes it off again on Hide and in the background", async () => {
    await start({ unlocked: true, hasCopy: true });
    await click($("items").querySelector(".item")!);
    expect(shownScreen()).toEqual(["detail"]);
    expect(document.body.textContent).toContain("me@example.com");
    expect($("totp-code").textContent).toBe("287 082");
    expect(document.body.textContent).not.toContain(SECRET);
    expect(calls.some(([c]) => c === "vault_reveal")).toBe(false);
    await click(byLabel("Show Password"));
    expect(document.body.textContent).toContain(SECRET);
    await click(byLabel("Hide Password"));
    expect(document.body.textContent).not.toContain(SECRET);
    await click(byLabel("Show Password"));
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(document.body.textContent).not.toContain(SECRET);
    Object.defineProperty(document, "hidden", { value: false, configurable: true });
  });

  it("copies by name only: the value never comes to the page", async () => {
    await start({ unlocked: true, hasCopy: true });
    await click($("items").querySelector(".item")!);
    await click(byLabel("Copy Password"));
    await click(byLabel("Copy the 2-step code"));
    expect(calls).toContainEqual(["vault_copy", { id: "m", key: "password" }]);
    expect(calls).toContainEqual(["vault_copy_totp", { id: "m" }]);
    expect(calls.some(([c]) => c === "vault_reveal")).toBe(false);
    expect(document.body.textContent).not.toContain(SECRET);
    expect($("toast").textContent).toContain("copied");
  });

  it("leaves an open entry when the vault's data changes under it", async () => {
    await start({ unlocked: true, hasCopy: true });
    await click($("items").querySelector(".item")!);
    await click(byLabel("Show Password"));
    revision += 1; // a refresh, or something expired
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(shownScreen()).toEqual(["list"]);
    expect(document.body.textContent).not.toContain(SECRET);
  });

  it("drops the answers that arrive after a lock, the copy message too", async () => {
    await start({ unlocked: true, hasCopy: true });
    await click($("items").querySelector(".item")!);
    let finish: () => void = () => {};
    const plain = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "vault_copy" || cmd === "vault_reveal") await new Promise<void>((r) => { const before = finish; finish = () => { before(); r(); }; });
      return cmd === "vault_reveal" ? SECRET : plain(cmd, args);
    });
    await click(byLabel("Copy Password"));
    await click(byLabel("Show Password"));
    await click(document.querySelector("#detail [data-lock]")!);
    finish();
    await settle();
    invoke.mockImplementation(plain);
    expect(shownScreen()).toEqual(["locked"]);
    expect(document.body.textContent).not.toContain(SECRET);
    expect($("toast").textContent).toBe("");
  });

  it("goes to the locked screen and empties the page when the Rust side has locked", async () => {
    await start({ unlocked: true, hasCopy: true });
    await click($("items").querySelector(".item")!);
    unlocked = false;
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(shownScreen()).toEqual(["locked"]);
    for (const left of ["Mail", "me@example.com", "287 082"]) expect(document.body.textContent).not.toContain(left);
  });

  it("goes back to the list, and locking empties the page", async () => {
    await start({ unlocked: true, hasCopy: true });
    await click($("items").querySelector(".item")!);
    await click(byLabel("Show Password"));
    $("back").click();
    window.dispatchEvent(new PopStateEvent("popstate"));
    await settle();
    expect(shownScreen()).toEqual(["list"]);
    expect(document.body.textContent).not.toContain(SECRET);
    await click($("items").querySelector(".item")!);
    await click(byLabel("Show Password"));
    await click(document.querySelector("#detail [data-lock]")!);
    expect(shownScreen()).toEqual(["locked"]);
    for (const left of [SECRET, "Mail", "me@example.com", "287 082", "ending 9876"]) {
      expect(document.body.textContent).not.toContain(left);
    }
  });
});
