// @vitest-environment happy-dom
/** The phone app's screens (mobile/app/web), run as they are against a stand-in for its Rust side. */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const html = readFileSync("mobile/app/web/index.html", "utf8");
const script = readFileSync("mobile/app/web/main.js", "utf8");
const iconSet = readFileSync("mobile/app/web/icons.js", "utf8");
const siteRule = readFileSync("mobile/app/web/sites.js", "utf8");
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
let fingerprint = false;
let available = true;
let stored: Record<string, unknown>;
const DEFAULTS = { autoLockS: 60, lockOnBackground: true, clipboardS: 30, theme: "system", siteIcons: false };
const GB = 1024 ** 3;
const ACCOUNT = "demo-account@example.com";
const DRIVE = {
  cloud: { email: ACCOUNT, name: "Demo Person", used: 1.04 * GB, limit: 15 * GB, notiqBytes: 49_357, notiqFiles: 3 },
  devices: [{ name: "Work PC", writtenMs: 1_700_000_000_000 }, { name: "", writtenMs: 1_690_000_000_000 }],
  refreshedMs: 1_700_000_000_000,
};
let driveData: unknown;
let testBuild: boolean | undefined;
/** When the phone's copy was last fetched: fresh unless a test says otherwise, so nothing syncs by itself. */
let refreshedAt = Date.now();
let passkeys: { site: string; user: string; created: string }[] = [];
const calls: [string, unknown][] = [];
const timers: ReturnType<typeof setInterval>[] = [];
let intervals: { mockRestore(): void } | undefined;
const timeouts: ReturnType<typeof setTimeout>[] = [];
let delayed: { mockRestore(): void } | undefined;
/** Each test runs the script again on the same document: what the last run listened for is taken off. */
const listeners: [EventTarget, string, EventListenerOrEventListenerObject, unknown][] = [];

const invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
  calls.push([cmd, args]);
  const locked = () => { if (!unlocked) throw { code: "locked", message: "VAULT_LOCKED", ids: [] }; };
  switch (cmd) {
    case "vault_status": return { hasCopy, unlocked, waitS: 0, revision, fingerprint, summary: unlocked ? { entries: ITEMS.length, refreshedMs: refreshedAt } : null };
    case "vault_unlock": if (args!.password !== "right") throw { code: "wrongPassword", message: "Wrong master password.", ids: [] }; unlocked = true; return {};
    case "vault_lock": unlocked = false; return null;
    case "vault_items": locked(); return ITEMS;
    case "vault_drive": locked(); return driveData;
    case "vault_connect": return { email: ACCOUNT, name: "Demo Person" };
    case "vault_refresh": return {};
    case "vault_detail": locked(); return { ...DETAIL, passkeys };
    case "vault_reveal": locked(); return SECRET;
    case "vault_totp": locked(); return { code: "287082", remaining: 12, period: 30 };
    case "vault_copy": case "vault_copy_totp": locked(); return null;
    case "vault_settings": return { settings: { ...stored }, fingerprintAvailable: available, testBuild, version: "0.19.0" };
    case "vault_set_settings": locked(); stored = { ...(args!.settings as Record<string, unknown>) }; return null;
    case "vault_fingerprint_enable": locked(); if (args!.password !== "right") throw { code: "wrongPassword", message: "Wrong master password.", ids: [] }; fingerprint = true; return null;
    case "vault_fingerprint_disable": fingerprint = false; return null;
    case "vault_fingerprint_unlock": if (!fingerprint) throw { code: "noFingerprint", message: "off", ids: [] }; unlocked = true; return {};
    case "vault_insets": return { top: 31, bottom: 17, left: 0, right: 0 };
    default: return null;
  }
});

const $ = (id: string) => document.getElementById(id)!;
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
const shownScreen = () => ["setup", "locked", "list", "detail"].filter((id) => !$(id).hidden);
const click = async (el: Element) => { (el as HTMLElement).click(); await settle(); };
/** The list as it reads: "# heading", "name/" for a folder or site (with what is under it, when open), else a title. */
const outline = (ul: Element = $("items")): unknown[] => [...ul.children].flatMap((li) => {
  if (li.classList.contains("section-title")) return [`# ${li.textContent}`];
  if (!li.classList.contains("branch")) return [li.querySelector(".item-title")!.textContent];
  const name = `${li.querySelector(":scope > .node .node-name")!.textContent}/`;
  const under = li.querySelector(":scope > .children");
  return under ? [name, outline(under)] : [name];
});
const node = (name: string) => [...$("items").querySelectorAll<HTMLButtonElement>(".node")].find((b) => b.querySelector(".node-name")!.textContent === name)!;
const login = (id: string, title: string, folder: string, site: string, subtitle = `${id}@example.com`) =>
  ({ id, kind: "login", title, subtitle, folder, site, search: `${title} ${folder} ${site} ${subtitle}`.toLowerCase(), hasTotp: false, starred: false });
const tab = (name: string) => $("dock").querySelector<HTMLButtonElement>(`[data-tab="${name}"]`)!;
const row = (title: string) => [...$("items").querySelectorAll<HTMLElement>(".item")].find((r) => r.querySelector(".item-title")!.textContent === title)!;
/** Mail is in the "Work" folder, which starts closed. */
const openMail = async () => {
  if (!row("Mail")) await click(node("Work"));
  await click(row("Mail"));
};
const byLabel = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const submit = async (form: string, input: string, value: string) => {
  ($(input) as HTMLInputElement).value = value;
  $(form).dispatchEvent(new Event("submit", { cancelable: true }));
  await settle();
};

async function start(state: { unlocked: boolean; hasCopy: boolean }) {
  ({ unlocked, hasCopy } = state);
  delete document.documentElement.dataset.theme;
  calls.length = 0;
  document.body.innerHTML = html.slice(html.indexOf("<body>") + 6, html.indexOf("<script"));
  (window as unknown as { __TAURI__: unknown }).__TAURI__ = { core: { invoke } };
  const realInterval = window.setInterval;
  const spy = vi.spyOn(globalThis, "setInterval").mockImplementation(((fn: () => void, ms: number) => { const t = realInterval(fn, ms); timers.push(t); return t; }) as typeof setInterval);
  const heard = [document, window].map((target) => {
    const real = target.addEventListener.bind(target);
    return vi.spyOn(target, "addEventListener").mockImplementation(((type: string, fn: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
      listeners.push([target, type, fn, options]);
      real(type, fn, options);
    }) as typeof target.addEventListener);
  });
  // The page's own delayed steps are dropped with it: the next test has another page.
  const realTimeout = window.setTimeout;
  delayed = vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => { const t = realTimeout(fn, ms); timeouts.push(t); return t; }) as typeof setTimeout);
  new Function(iconSet)();
  // In a page, the file's top-level `var` is a global; inside a Function it has to be handed over.
  new Function(`${siteRule}\n;window.NOTIQ_SITES = NOTIQ_SITES;`)();
  new Function(script)();
  await settle();
  heard.forEach((s) => s.mockRestore());
  intervals = spy; // kept on: timers made later, such as an open entry's code, must be cleared too
}

beforeEach(() => { localStorage.clear(); refreshedAt = Date.now(); passkeys = []; testBuild = true; driveData = DRIVE; history.replaceState(null, ""); fingerprint = false; available = true; stored = { ...DEFAULTS }; });
const hide = async (hidden: boolean) => { Object.defineProperty(document, "hidden", { value: hidden, configurable: true }); document.dispatchEvent(new Event("visibilitychange")); await settle(); };
afterEach(() => {
  intervals?.mockRestore();
  timers.splice(0).forEach(clearInterval);
  delayed?.mockRestore();
  timeouts.splice(0).forEach(clearTimeout);
  listeners.splice(0).forEach(([target, type, fn, options]) => target.removeEventListener(type, fn, options as boolean));
  document.body.innerHTML = "";
});

describe("phone screens", () => {
  const syncs = () => calls.filter(([c]) => c === "vault_refresh");
  const WEEK = 7 * 86_400_000;

  it("syncs quietly by itself after unlocking an older copy, and not a fresh one", async () => {
    await start({ unlocked: false, hasCopy: true });
    await submit("unlock-form", "unlock-password", "right");
    expect(syncs()).toHaveLength(0);
    await click(document.querySelector("#list [data-lock]")!);
    refreshedAt = Date.now() - 3_600_000;
    await submit("unlock-form", "unlock-password", "right");
    expect(syncs()).toEqual([["vault_refresh", { password: null, quiet: true }]]);
    expect($("toast").textContent).toBe("");
  });

  it("says nothing alarming when that sync fails, and warns about a copy older than a week", async () => {
    refreshedAt = Date.now() - WEEK - 2 * 86_400_000;
    const plain = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "vault_refresh") { calls.push([cmd, args]); throw { code: "offline", message: "No network.", ids: [] }; }
      return plain(cmd, args);
    });
    await start({ unlocked: true, hasCopy: true });
    await new Promise((r) => setTimeout(r, 900)); // the arrows stop
    invoke.mockImplementation(plain);
    expect(syncs()).toHaveLength(1);
    expect(document.querySelector("#list [data-status]")!.textContent).toBe("");
    expect($("sync-sub").textContent).toContain("Not synced just now");
    expect($("stale").hidden).toBe(false);
    expect($("stale").textContent).toContain("9 days ago");
  });

  it("says what is wrong with the vault in Drive even when it synced by itself", async () => {
    refreshedAt = Date.now() - 3_600_000;
    const plain = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "vault_refresh") throw { code: "read", message: "The vault in Drive is older than the one read before.", ids: [] };
      return plain(cmd, args);
    });
    await start({ unlocked: true, hasCopy: true });
    await new Promise((r) => setTimeout(r, 900));
    invoke.mockImplementation(plain);
    expect(document.querySelector("#list [data-status]")!.textContent).toContain("older than");
  });

  it("lets the vault be locked and unlocked again while it syncs by itself", async () => {
    refreshedAt = Date.now() - 3_600_000;
    let done: () => void = () => {};
    const plain = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "vault_refresh") { calls.push([cmd, args]); await new Promise<void>((r) => { done = r; }); return {}; }
      return plain(cmd, args);
    });
    await start({ unlocked: true, hasCopy: true });
    await click($("refresh"));
    expect(syncs(), "no second refresh beside the first").toHaveLength(1);
    await click(document.querySelector("#list [data-lock]")!);
    await submit("unlock-form", "unlock-password", "right");
    expect(shownScreen()).toEqual(["list"]);
    done();
    await new Promise((r) => setTimeout(r, 900));
    invoke.mockImplementation(plain);
  });

  it("takes the 2-step codes off when another screen is opened or the app is left", async () => {
    stored.lockOnBackground = false;
    await start({ unlocked: true, hasCopy: true });
    await click(tab("codes"));
    await hide(true);
    expect($("codes").textContent).toBe("");
    await hide(false);
    expect($("codes").textContent).toContain("287 082");
    await click($("open-settings"));
    expect($("codes").textContent).toBe("");
  });

  it("keeps what was used on the Recent tab with a copy button, only ids, and forgets it on disconnect", async () => {
    await start({ unlocked: true, hasCopy: true });
    await click(tab("recent"));
    expect($("empty").textContent).toContain("shows up here");
    await click(tab("home"));
    window.dispatchEvent(new PopStateEvent("popstate")); // the page's own step back
    await openMail();
    $("back").click();
    window.dispatchEvent(new PopStateEvent("popstate"));
    await settle();
    await click(tab("recent"));
    expect($("list-title").textContent).toBe("Recent");
    expect($("dock").style.getPropertyValue("--at"), "the mark moves under Recent").toBe("1");
    expect($("recent").classList.contains("slide-from-right")).toBe(true);
    expect(outline($("recent"))).toEqual(["# Today", "Mail"]);
    expect([$("items").hidden, $("chips").hidden]).toEqual([true, true]);
    await click(byLabel("Copy password of Mail"));
    expect(calls).toContainEqual(["vault_copy", { id: "m", key: "password" }]);
    expect(calls.some(([c]) => c === "vault_reveal")).toBe(false);
    expect(JSON.parse(localStorage.getItem("notiq.recent")!).map((u: object) => Object.keys(u).sort())).toEqual([["at", "id"]]);
    expect(localStorage.getItem("notiq.recent")).not.toContain("Mail");
    await click(tab("home"));
    await click($("sync-strip"));
    await click($("disconnect-open"));
    await submit("disconnect-form", "disconnect-password", "right");
    expect(localStorage.getItem("notiq.recent")).toBeNull();
    expect($("dock").hidden).toBe(true);
  });

  it("shows every 2-step code on the Codes tab, copies on a tap, and takes them off at lock", async () => {
    await start({ unlocked: true, hasCopy: true });
    expect(calls.some(([c]) => c === "vault_totp"), "no code is asked for before the tab").toBe(false);
    await click(tab("codes"));
    expect(tab("codes").getAttribute("aria-current")).toBe("page");
    expect([...$("codes").querySelectorAll(".item-title")].map((e) => e.textContent)).toEqual(["Mail"]);
    expect($("codes").querySelector(".code-value")!.textContent).toBe("287 082");
    expect($("items").hidden).toBe(true);
    await click($("codes").querySelector(".code-row")!);
    expect(calls).toContainEqual(["vault_copy_totp", { id: "m" }]);
    await click(document.querySelector("#list [data-lock]")!);
    expect($("dock").hidden).toBe(true);
    expect(document.body.textContent).not.toContain("287 082");
    expect(document.body.textContent).not.toContain("Mail");
  });

  it("goes with the phone's Back from an entry to its tab, and from a tab to Home", async () => {
    await start({ unlocked: true, hasCopy: true });
    await openMail();
    expect($("dock").hidden, "an open entry has the whole height").toBe(true);
    history.replaceState(null, "");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await settle();
    await click(tab("recent"));
    await click(row("Mail"));
    history.replaceState({ tab: true }, "");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await settle();
    expect([$("list").hidden, $("recent").hidden, $("dock").hidden]).toEqual([false, false, false]);
    history.replaceState(null, "");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await settle();
    expect($("list-title").textContent).toBe("Notiq");
    expect($("items").hidden).toBe(false);
  });

  it("keeps no password typed in Settings after another tab or Back", async () => {
    await start({ unlocked: true, hasCopy: true });
    for (const leave of [() => click(tab("home")), async () => { history.replaceState(null, ""); window.dispatchEvent(new PopStateEvent("popstate")); await settle(); }]) {
      await click(tab("settings"));
      await click($("set-finger"));
      ($("finger-password") as HTMLInputElement).value = "typed and not sent";
      await leave();
      await settle();
      expect(($("finger-password") as HTMLInputElement).value).toBe("");
      expect($("finger-form").hidden).toBe(true);
    }
  });

  it("reads the list again when a sync finished while Settings was open", async () => {
    await start({ unlocked: true, hasCopy: true });
    await click(tab("settings"));
    const before = ITEMS.splice(0, ITEMS.length, login("n", "Added on the PC", "", ""));
    try {
      revision += 1;
      document.dispatchEvent(new Event("visibilitychange"));
      await settle();
      await click(tab("home"));
      expect(outline()).toEqual(["Added on the PC"]);
    } finally { ITEMS.splice(0, ITEMS.length, ...before); }
  });

  it("keeps an open entry open when its own sync finishes, and ignores one from before a lock", async () => {
    refreshedAt = Date.now() - 3_600_000;
    let done: () => void = () => {};
    const plain = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "vault_refresh") { calls.push([cmd, args]); await new Promise<void>((r) => { done = r; }); revision += 1; return {}; }
      return plain(cmd, args);
    });
    await start({ unlocked: true, hasCopy: true });
    await openMail();
    done();
    await new Promise((r) => setTimeout(r, 900));
    expect(shownScreen()).toEqual(["detail"]);
    await click(document.querySelector("#detail [data-lock]")!);
    await submit("unlock-form", "unlock-password", "right");
    expect($("sync-sub").textContent, "the new session starts its own").toContain("Syncing");
    done();
    await new Promise((r) => setTimeout(r, 900));
    invoke.mockImplementation(plain);
    expect(shownScreen()).toEqual(["list"]);
  });

  // A test browser lays nothing out, so this only guards the rule: without it a phone moved the dock during slides.
  it("lets no sliding screen widen the page", () => {
    expect(readFileSync("mobile/app/web/style.css", "utf8")).toContain("html, body { overflow-x: clip; }");
  });

  it("draws a code's time left as a ring that changes colour as it runs out", async () => {
    const plain = invoke.getMockImplementation()!;
    let left = 20;
    invoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => (cmd === "vault_totp" ? { code: "287082", remaining: left, period: 30 } : plain(cmd, args)));
    await start({ unlocked: true, hasCopy: true });
    for (const [seconds, level] of [[20, "ok"], [9, "soon"], [4, "low"]] as const) {
      left = seconds;
      await click(tab("home"));
      await click(tab("codes"));
      const ring = $("codes").querySelector<HTMLElement>(".ring")!;
      expect([ring.querySelector(".ring-number")!.textContent, ring.dataset.level]).toEqual([String(seconds), level]);
      expect(Number(ring.querySelector<SVGElement>(".ring-arc")!.style.strokeDashoffset)).toBeCloseTo(100 - ((seconds - 1) / 30) * 100, 3);
    }
    await click(tab("home"));
    await openMail();
    expect($("totp-ring").querySelector(".ring-number")!.textContent).toBe("4");
    expect($("totp").dataset.level).toBe("low");
    await click(document.querySelector("#detail [data-lock]")!);
    expect($("totp-ring").textContent).toBe("");
    invoke.mockImplementation(plain);
  });

  const ICON = "data:image/png;base64,iVBORw0KGgo=";
  const iconCalls = () => calls.filter(([c]) => String(c).startsWith("vault_icons"));
  const siteList = () => ITEMS.splice(0, ITEMS.length, login("1", "Mail", "", "mail.example.com"), login("2", "Bad", "", "other.example.net"));

  it("asks no website for anything until Site icons is turned on, then shows what comes, letters otherwise", async () => {
    const before = siteList();
    const plain = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "vault_icons") { calls.push([cmd, args]); return {}; }
      if (cmd === "vault_icons_fetch") { calls.push([cmd, args]); return { "mail.example.com": ICON, "other.example.net": "https://tracker.example.com/x.png" }; }
      return plain(cmd, args);
    });
    try {
      await start({ unlocked: true, hasCopy: true });
      expect(iconCalls()).toHaveLength(0);
      expect(row("Mail").querySelector(".badge")!.textContent).toBe("E");
      await click(tab("settings"));
      await click($("set-icons"));
      expect(stored.siteIcons).toBe(true);
      expect(iconCalls().map(([c, a]) => [c, a]), "the page names no host").toEqual([["vault_icons", undefined], ["vault_icons_fetch", undefined]]);
      await click(tab("home"));
      await settle();
      expect(row("Mail").querySelector("img")!.getAttribute("src")).toBe(ICON);
      expect(row("Bad").querySelector("img"), "only a picture carried in the answer is shown").toBeNull();
      await click(document.querySelector("#list [data-lock]")!);
      expect(document.querySelector("img[src^='data:']")).toBeNull();
      await submit("unlock-form", "unlock-password", "right");
      await click(tab("settings"));
      await click($("set-icons"));
      await click(tab("home"));
      await settle();
      expect(row("Mail").querySelector("img")).toBeNull();
    } finally { ITEMS.splice(0, ITEMS.length, ...before); invoke.mockImplementation(plain); }
  });

  it("lets the page show only pictures it was handed", () => {
    expect(readFileSync("mobile/app/src-tauri/tauri.conf.json", "utf8")).toContain("img-src 'self' data:;");
  });

  it("puts the dock away while something is being typed", async () => {
    await start({ unlocked: true, hasCopy: true });
    $("search").dispatchEvent(new Event("focusin", { bubbles: true }));
    expect($("dock").classList.contains("away")).toBe(true);
    $("search").dispatchEvent(new Event("focusout", { bubbles: true }));
    expect($("dock").classList.contains("away")).toBe(false);
  });

  it("marks logins with a passkey, filters them, and shows where it signs in", async () => {
    const before = ITEMS.splice(0, ITEMS.length, { ...login("m", "Mail", "", "mail.example.com"), hasPasskey: true } as (typeof ITEMS)[number], ITEMS[1]);
    passkeys = [{ site: "mail.example.com", user: "me@example.com", created: "2023-11-14" }];
    try {
      await start({ unlocked: true, hasCopy: true });
      expect(row("Mail").textContent).toContain("Passkey");
      await click([...$("chips").querySelectorAll("button")].find((b) => b.textContent === "Passkeys")!);
      expect(outline()).toEqual(["Mail"]);
      await click(row("Mail"));
      expect($("passkeys").hidden).toBe(false);
      expect($("passkeys").textContent).toContain("mail.example.com");
      expect($("passkeys").textContent).toContain("Passkey made 2023-11-14");
      await click(document.querySelector("#detail [data-lock]")!);
      expect(document.body.textContent).not.toContain("mail.example.com");
    } finally { ITEMS.splice(0, ITEMS.length, ...before); }
  });

  it("says which version is installed", async () => {
    await start({ unlocked: true, hasCopy: true });
    await click($("open-settings"));
    expect($("about-version").textContent).toBe("Version 0.19.0");
  });

  it("asks in a modal before disconnecting, with the master password, from the Google Drive screen", async () => {
    // The test browser's Back works differently from a phone's: here the "popstate" is delivered by hand.
    const back = vi.spyOn(history, "back").mockImplementation(() => {});
    await start({ unlocked: true, hasCopy: true });
    await click($("sync-strip"));
    expect($("disconnect").hidden).toBe(true);
    await click($("disconnect-open"));
    expect($("disconnect").hidden).toBe(false);
    expect($("disconnect-form").getAttribute("role")).toBe("alertdialog");
    expect($("disconnect-hint").hidden, "the damaged-copy line is for the lock screen").toBe(true);
    ($("disconnect").dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect($("disconnect").hidden, "a tap beside it doesn't close it").toBe(false);
    ($("disconnect-password") as HTMLInputElement).value = "half typed";
    await click($("disconnect-cancel"));
    expect($("disconnect").hidden).toBe(true);
    expect(($("disconnect-password") as HTMLInputElement).value).toBe("");
    // The page's own step back: it must go nowhere else, however late the phone reports it.
    window.dispatchEvent(new PopStateEvent("popstate"));
    await settle();
    expect($("drive").hidden, "and that step goes nowhere else").toBe(false);
    expect(calls.some(([c]) => c === "vault_remove_copy")).toBe(false);
    await click($("disconnect-open"));
    const plain = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "vault_remove_copy") { unlocked = false; hasCopy = false; calls.push([cmd, args]); return null; }
      return plain(cmd, args);
    });
    await submit("disconnect-form", "disconnect-password", "right");
    invoke.mockImplementation(plain);
    expect(calls).toContainEqual(["vault_remove_copy", { password: "right" }]);
    expect($("disconnect").hidden).toBe(true);
    expect(shownScreen()).toEqual(["setup"]);
    expect($("setup-connect").hidden).toBe(false);
    for (const left of [ACCOUNT, "Work PC", "Mail"]) expect(document.body.textContent).not.toContain(left);
    expect(back, "once for Cancel, once when done: the modal's own history steps").toHaveBeenCalledTimes(2);
    back.mockRestore();
  });

  it("closes the modal with the phone's Back or Escape, and stays on the screen under it", async () => {
    await start({ unlocked: true, hasCopy: true });
    await click($("sync-strip"));
    await click($("disconnect-open"));
    ($("disconnect-password") as HTMLInputElement).value = "half typed";
    window.dispatchEvent(new PopStateEvent("popstate"));
    await settle();
    expect([$("disconnect").hidden, $("drive").hidden]).toEqual([true, false]);
    expect(($("disconnect-password") as HTMLInputElement).value).toBe("");
    await click($("disconnect-open"));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await settle();
    expect($("disconnect").hidden).toBe(true);
  });

  it("keeps the modal open with the reason after a wrong password, from the lock screen too", async () => {
    await start({ unlocked: false, hasCopy: true });
    await click($("remove-open"));
    expect($("disconnect-hint").hidden).toBe(false);
    const plain = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "vault_remove_copy") throw { code: "wrongPassword", message: "Wrong master password.", ids: [] };
      return plain(cmd, args);
    });
    await submit("disconnect-form", "disconnect-password", "nope");
    invoke.mockImplementation(plain);
    expect($("disconnect").hidden).toBe(false);
    expect(document.querySelector("#disconnect [data-status]")!.textContent).toBe("Wrong master password.");
    await click($("disconnect-cancel"));
    expect(document.querySelector("#locked [data-status]")!.textContent).toBe("");
  });

  it("keeps no typed password after leaving the app, on any screen", async () => {
    await start({ unlocked: false, hasCopy: true });
    await click($("remove-open"));
    const fields = [...document.querySelectorAll<HTMLInputElement>('input[type="password"]')];
    expect(fields.length).toBeGreaterThan(3);
    fields.forEach((f) => { f.value = "typed and not sent"; });
    await hide(true);
    expect(fields.filter((f) => f.value !== "")).toEqual([]);
    await hide(false);
  });

  it("doesn't let the account be changed while the first download runs", async () => {
    await start({ unlocked: false, hasCopy: false });
    await click($("connect"));
    let done: () => void = () => {};
    const plain = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "vault_refresh") await new Promise<void>((r) => { done = r; });
      return plain(cmd, args);
    });
    await submit("setup-form", "setup-password", "right");
    expect(($("change-account") as HTMLButtonElement).disabled).toBe(true);
    done();
    await settle();
    invoke.mockImplementation(plain);
  });

  it("lets another account be picked before the download", async () => {
    await start({ unlocked: false, hasCopy: false });
    await click($("connect"));
    ($("setup-password") as HTMLInputElement).value = "typed for the first account";
    await click($("change-account"));
    expect(calls.filter(([c]) => c === "vault_connect")).toHaveLength(2);
    expect(($("setup-password") as HTMLInputElement).value).toBe("");
    expect($("setup-unlock").hidden).toBe(false);
  });

  it("connects Google Drive first and asks for the master password only then", async () => {
    await start({ unlocked: false, hasCopy: false });
    expect(shownScreen()).toEqual(["setup"]);
    expect([$("setup-connect").hidden, $("setup-unlock").hidden]).toEqual([false, true]);
    expect($("step-connect").getAttribute("aria-current")).toBe("step");
    await click($("connect"));
    expect(calls.some(([c]) => c === "vault_connect")).toBe(true);
    expect([$("setup-connect").hidden, $("setup-unlock").hidden]).toEqual([true, false]);
    expect($("step-unlock").getAttribute("aria-current")).toBe("step");
    expect($("step-connect").hasAttribute("data-done")).toBe(true);
    expect($("connected-name").textContent).toBe("Demo Person");
    expect($("connected-email").textContent).toBe(ACCOUNT);
    await submit("setup-form", "setup-password", "right");
    expect(calls).toContainEqual(["vault_refresh", { password: "right" }]);
    expect(($("setup-password") as HTMLInputElement).value).toBe("");
  });

  it("stays on the connect step with the reason when the Drive can't be used", async () => {
    await start({ unlocked: false, hasCopy: false });
    const plain = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "vault_connect") throw { code: "read", message: "There is no synced vault in this Google Drive.", ids: [] };
      return plain(cmd, args);
    });
    await click($("connect"));
    invoke.mockImplementation(plain);
    expect([$("setup-connect").hidden, $("setup-unlock").hidden]).toEqual([false, true]);
    expect(document.querySelector("#setup [data-status]")!.textContent).toContain("no synced vault");
    expect(($("connect") as HTMLButtonElement).disabled).toBe(false);
  });

  it("goes back to connecting when Google refuses during the download, and names no account once a copy exists", async () => {
    await start({ unlocked: false, hasCopy: false });
    await click($("connect"));
    const plain = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "vault_refresh") throw { code: "signIn", message: "Google refused the request.", ids: [] };
      return plain(cmd, args);
    });
    await submit("setup-form", "setup-password", "right");
    invoke.mockImplementation(plain);
    expect([$("setup-connect").hidden, $("setup-unlock").hidden]).toEqual([false, true]);
    await click($("connect"));
    hasCopy = true; // the vault is on the phone now, and locked
    await hide(false);
    expect(shownScreen()).toEqual(["locked"]);
    for (const left of [ACCOUNT, "Demo Person"]) expect(document.body.textContent).not.toContain(left);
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
    expect(outline()).toEqual(["Work/", "<img src=x>"]);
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
    stored.lockOnBackground = false; // with it on, leaving the app empties the whole page (tested below)
    await start({ unlocked: true, hasCopy: true });
    await openMail();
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
    await openMail();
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
    await openMail();
    await click(byLabel("Show Password"));
    revision += 1; // a refresh, or something expired
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(shownScreen()).toEqual(["list"]);
    expect(document.body.textContent).not.toContain(SECRET);
  });

  it("drops the answers that arrive after a lock, the copy message too", async () => {
    await start({ unlocked: true, hasCopy: true });
    await openMail();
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
    await openMail();
    unlocked = false;
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(shownScreen()).toEqual(["locked"]);
    for (const left of ["Mail", "me@example.com", "287 082"]) expect(document.body.textContent).not.toContain(left);
  });

  it("goes back to the list, and locking empties the page", async () => {
    await start({ unlocked: true, hasCopy: true });
    await openMail();
    await click(byLabel("Show Password"));
    $("back").click();
    window.dispatchEvent(new PopStateEvent("popstate"));
    await settle();
    expect(shownScreen()).toEqual(["list"]);
    expect(document.body.textContent).not.toContain(SECRET);
    await openMail();
    await click(byLabel("Show Password"));
    await click(document.querySelector("#detail [data-lock]")!);
    expect(shownScreen()).toEqual(["locked"]);
    for (const left of [SECRET, "Mail", "me@example.com", "287 082", "ending 9876"]) {
      expect(document.body.textContent).not.toContain(left);
    }
  });

  it("shows folders as a tree with favourites as a shortcut above, with the bars' room taken from Android", async () => {
    ITEMS[1].starred = true;
    try {
      await start({ unlocked: true, hasCopy: true });
      expect(outline()).toEqual(["# Favourites", "<img src=x>", "# All items", "Work/", "<img src=x>"]);
      expect(document.documentElement.style.getPropertyValue("--top")).toBe("31px");
      expect(document.documentElement.style.getPropertyValue("--bottom")).toBe("17px");
    } finally { ITEMS[1].starred = false; }
  });

  it("starts with every folder closed, counts what is in them, and opens and closes them", async () => {
    const before = ITEMS.splice(0, ITEMS.length, login("1", "Top", "", ""), login("2", "Deep", "Work/Servers/Old", ""), login("3", "Near", "Work", ""));
    try {
      await start({ unlocked: true, hasCopy: true });
      expect(outline()).toEqual(["Work/", "Top"]);
      expect(node("Work").getAttribute("aria-expanded")).toBe("false");
      expect(node("Work").querySelector(".count")!.textContent).toBe("2");
      await click(node("Work"));
      expect(outline(), "the folders inside are closed too").toEqual(["Work/", ["Servers/", "Near"], "Top"]);
      await click(node("Servers"));
      await click(node("Old"));
      expect(outline()).toEqual(["Work/", ["Servers/", ["Old/", ["Deep"]], "Near"], "Top"]);
      await click(node("Servers"));
      expect(outline()).toEqual(["Work/", ["Servers/", "Near"], "Top"]);
      await click(node("Work"));
      const search = $("search") as HTMLInputElement;
      search.value = "deep";
      search.dispatchEvent(new Event("input"));
      expect(outline(), "a search opens what it finds").toEqual(["Work/", ["Servers/", ["Old/", ["Deep"]]]]);
      search.value = "";
      search.dispatchEvent(new Event("input"));
      expect(outline()).toEqual(["Work/", "Top"]);
      await click(node("Work"));
      await click(document.querySelector("#list [data-lock]")!);
      expect(document.body.textContent).not.toContain("Servers");
      await submit("unlock-form", "unlock-password", "right");
      expect(outline(), "what was opened is forgotten at lock").toEqual(["Work/", "Top"]);
    } finally { ITEMS.splice(0, ITEMS.length, ...before); }
  });

  it("puts two or more logins of one website together inside their folder, closed until tapped", async () => {
    const before = ITEMS.splice(0, ITEMS.length,
      login("1", "Work mail", "", "mail.google.com", "work@example.com"),
      login("2", "Home mail", "", "accounts.google.com", "home@example.com"),
      login("3", "Only one", "", "github.com"),
      login("4", "BBC", "", "www.bbc.co.uk"),
      login("5", "Other co.uk", "", "shop.other.co.uk"),
      login("6", "Folder mail", "Work", "google.com"),
      { ...login("7", "Not a login", "", "google.com"), kind: "note" });
    try {
      await start({ unlocked: true, hasCopy: true });
      expect(outline()).toEqual(["Work/", "google.com/", "Only one", "BBC", "Other co.uk", "Not a login"]);
      expect(node("google.com").textContent).toContain("2 logins");
      await click(node("Work"));
      await click(node("google.com"));
      expect(outline()).toEqual(["Work/", ["Folder mail"], "google.com/", ["Work mail", "Home mail"], "Only one", "BBC", "Other co.uk", "Not a login"]);
      await click(row("Home mail"));
      expect(calls).toContainEqual(["vault_detail", { id: "2" }]);
    } finally { ITEMS.splice(0, ITEMS.length, ...before); }
  });

  it("offers one-tap copy of a login's user name and password", async () => {
    await start({ unlocked: true, hasCopy: true });
    await openMail();
    const quick = [...$("quick").querySelectorAll("button")];
    expect(quick.map((b) => b.textContent)).toEqual(["Copy username", "Copy password"]);
    await click(quick[1]);
    expect(calls).toContainEqual(["vault_copy", { id: "m", key: "password" }]);
    expect(calls.some(([c]) => c === "vault_reveal")).toBe(false);
  });

  it("saves a setting, applies the theme and says so to the phone's bars", async () => {
    await start({ unlocked: true, hasCopy: true });
    await click($("open-settings"));
    expect(shownScreen()).toEqual([]);
    expect($("settings").hidden).toBe(false);
    const choice = (setting: string, value: string) => document.querySelector<HTMLElement>(`[data-setting="${setting}"] [data-value="${value}"]`)!;
    expect(choice("autoLockS", "60").getAttribute("aria-checked")).toBe("true");
    await click(choice("autoLockS", "300"));
    await click(choice("theme", "dark"));
    await click($("set-background"));
    expect(stored).toEqual({ autoLockS: 300, lockOnBackground: false, clipboardS: 30, theme: "dark", siteIcons: false });
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(calls).toContainEqual(["vault_bars", { light: false }]);
    expect($("set-background").getAttribute("aria-checked")).toBe("false");
    $("dock").querySelector<HTMLElement>('[data-tab="home"]')!.click();
    window.dispatchEvent(new PopStateEvent("popstate"));
    await settle();
    expect(shownScreen()).toEqual(["list"]);
  });

  it("turns fingerprint unlock on only with the password, and then offers it on the lock screen", async () => {
    await start({ unlocked: true, hasCopy: true });
    await click($("open-settings"));
    await click($("set-finger"));
    expect($("finger-form").hidden).toBe(false);
    expect(calls.some(([c]) => c === "vault_fingerprint_enable")).toBe(false);
    await submit("finger-form", "finger-password", "wrong");
    expect($("set-finger").getAttribute("aria-checked")).toBe("false");
    expect(($("finger-password") as HTMLInputElement).value).toBe("");
    await submit("finger-form", "finger-password", "right");
    expect($("set-finger").getAttribute("aria-checked")).toBe("true");
    await click(document.querySelector("#settings [data-lock]")!);
    expect(shownScreen()).toEqual(["locked"]);
    expect($("finger-unlock").hidden).toBe(false);
    await click($("finger-unlock"));
    expect(shownScreen()).toEqual(["list"]);
    await click($("open-settings"));
    await click($("set-finger"));
    expect(calls.some(([c]) => c === "vault_fingerprint_disable")).toBe(true);
    expect($("set-finger").getAttribute("aria-checked")).toBe("false");
  });

  const prompts = () => calls.filter(([c]) => c === "vault_fingerprint_unlock").length;

  it("brings up the fingerprint prompt by itself when the app starts locked", async () => {
    fingerprint = true;
    await start({ unlocked: false, hasCopy: true });
    expect(prompts()).toBe(1);
    expect(shownScreen()).toEqual(["list"]);
  });

  it("brings up no prompt while fingerprint unlock is off", async () => {
    await start({ unlocked: false, hasCopy: true });
    await hide(true);
    await hide(false);
    expect(prompts()).toBe(0);
  });

  it("brings up no prompt while the vault is open", async () => {
    fingerprint = true;
    stored.lockOnBackground = false;
    await start({ unlocked: true, hasCopy: true });
    await hide(true);
    await hide(false);
    expect(prompts()).toBe(0);
  });

  it("asks once per arrival: not after Cancel or Lock, again after the app was left", async () => {
    fingerprint = true;
    const plain = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      const answer = plain(cmd, args);
      if (cmd === "vault_fingerprint_unlock") { unlocked = false; await answer; throw { code: "cancelled", message: "Fingerprint cancelled.", ids: [] }; }
      return answer;
    });
    await start({ unlocked: false, hasCopy: true });
    expect(prompts()).toBe(1);
    expect(shownScreen()).toEqual(["locked"]);
    expect(document.querySelector("#locked [data-status]")!.textContent).toBe("");
    document.dispatchEvent(new Event("visibilitychange")); // still in front: nothing new
    await settle();
    expect(prompts()).toBe(1);
    await hide(true);
    expect(prompts()).toBe(1);
    await hide(false);
    expect(prompts()).toBe(2);
    invoke.mockImplementation(plain);
    await click($("finger-unlock"));
    expect(shownScreen()).toEqual(["list"]);
    await click(document.querySelector("#list [data-lock]")!);
    expect(shownScreen()).toEqual(["locked"]);
    expect(prompts(), "Lock stays locked").toBe(3);
    await hide(true);
    await hide(false);
    expect(prompts()).toBe(4);
    expect(shownScreen()).toEqual(["list"]);
  });

  it("doesn't count the page being covered by the fingerprint prompt itself as leaving", async () => {
    fingerprint = true;
    let cancel: () => void = () => {};
    const plain = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd !== "vault_fingerprint_unlock") return plain(cmd, args);
      calls.push([cmd, args]);
      await new Promise<void>((r) => { cancel = r; });
      throw { code: "cancelled", message: "Fingerprint cancelled.", ids: [] };
    });
    await start({ unlocked: false, hasCopy: true });
    await hide(true); // the prompt covers the page
    cancel(); // and is answered before the page is back
    await settle();
    await hide(false);
    invoke.mockImplementation(plain);
    expect(prompts(), "a cancelled prompt doesn't come straight back").toBe(1);
    expect(shownScreen()).toEqual(["locked"]);
  });

  it("can't turn fingerprint unlock on when the phone has none enrolled", async () => {
    available = false;
    await start({ unlocked: true, hasCopy: true });
    await click($("open-settings"));
    expect(($("set-finger") as HTMLButtonElement).disabled).toBe(true);
    expect($("finger-note").textContent).toContain("Add a fingerprint");
  });

  it("empties the page as soon as the app is left, when that locks", async () => {
    await start({ unlocked: true, hasCopy: true });
    await openMail();
    await click(byLabel("Show Password"));
    await hide(true);
    expect(shownScreen()).toEqual(["locked"]);
    for (const left of [SECRET, "Mail", "me@example.com"]) expect(document.body.textContent).not.toContain(left);
    expect(calls.some(([c]) => c === "vault_left"), "and the Rust side is told too").toBe(true);
    await hide(false);
  });

  it("tells the Rust side about touches only while the vault is open", async () => {
    await start({ unlocked: false, hasCopy: true });
    document.dispatchEvent(new Event("pointerdown"));
    expect(calls.some(([c]) => c === "vault_touch")).toBe(false);
    await submit("unlock-form", "unlock-password", "right");
    document.dispatchEvent(new Event("pointerdown"));
    document.dispatchEvent(new Event("pointerdown"));
    expect(calls.filter(([c]) => c === "vault_touch")).toHaveLength(1);
  });

  it("shows the Drive account, the exact free space, Notiq's share and the PCs, and locking takes it all off", async () => {
    await start({ unlocked: true, hasCopy: true });
    expect($("sync-sub").textContent).toContain(ACCOUNT);
    await click($("sync-strip"));
    expect($("drive").hidden).toBe(false);
    expect($("drive-name").textContent).toBe("Demo Person");
    expect($("drive-email").textContent).toBe(ACCOUNT);
    expect($("drive-free").textContent).toBe("13.96 GB free");
    expect($("drive-used").textContent).toBe("1.04 GB of 15 GB used");
    expect($("drive-notiq-size").textContent).toBe("48.2 KB");
    expect([...$("drive-devices").querySelectorAll(".row-title")].map((e) => e.textContent)).toEqual(["Work PC", "Unnamed PC"]);
    await click(document.querySelector("#drive [data-lock]")!);
    expect(shownScreen()).toEqual(["locked"]);
    for (const left of [ACCOUNT, "Demo Person", "Work PC", "GB"]) expect(document.body.textContent).not.toContain(left);
  });

  it("says to refresh when the copy has no Drive details yet, and leaves out what Google didn't give", async () => {
    driveData = { cloud: null, devices: [], refreshedMs: 1_700_000_000_000 };
    await start({ unlocked: true, hasCopy: true });
    await click($("sync-strip"));
    expect($("drive-email").textContent).toContain("Refresh to see");
    for (const id of ["drive-space", "drive-notiq", "drive-pcs"]) expect($(id).hidden).toBe(true);
  });

  it("goes back from Google Drive to where it was opened", async () => {
    await start({ unlocked: true, hasCopy: true });
    await click($("open-settings"));
    await click($("settings-drive"));
    expect($("drive").hidden).toBe(false);
    history.replaceState({ entry: true }, ""); // what the phone's history holds after one step back
    window.dispatchEvent(new PopStateEvent("popstate"));
    await settle();
    expect($("settings").hidden).toBe(false);
    expect($("drive").hidden).toBe(true);
    history.replaceState(null, "");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await settle();
    expect(shownScreen()).toEqual(["list"]);
  });

  it("turns the refresh arrows while a refresh runs", async () => {
    await start({ unlocked: true, hasCopy: true });
    let done: () => void = () => {};
    const plain = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "vault_refresh") await new Promise<void>((r) => { done = r; });
      return plain(cmd, args);
    });
    await click($("refresh"));
    expect($("refresh").classList.contains("spinning")).toBe(true);
    expect($("sync-sub").textContent).toContain("Syncing");
    expect([...document.querySelectorAll(".spinning")].map((e) => e.id), "nothing else turns, the Drive cloud included").toEqual(["refresh"]);
    done();
    await settle();
    // Read at once: all tests share one page, and an earlier test's toast timer may still be due.
    expect($("toast").textContent).toBe("Up to date.");
    await new Promise((r) => setTimeout(r, 900));
    invoke.mockImplementation(plain);
    expect($("refresh").classList.contains("spinning")).toBe(false);
    expect($("sync-sub").textContent).toContain(ACCOUNT);
  });

  it("has a drawing for every icon the page and the script ask for", async () => {
    await start({ unlocked: true, hasCopy: true });
    const set = (window as unknown as { NOTIQ_ICONS: Record<string, unknown[]> }).NOTIQ_ICONS;
    const asked = [
      ...[...html.matchAll(/data-icon="(\w+)"/g)].map((m) => m[1]),
      ...[...script.matchAll(/(?:icon\(|setIcon\(\w+, )"(\w+)"/g)].map((m) => m[1]),
      "login", "card", "ssh", "wifi", "secret", "identity", "codes", "note", "cert", "database", "cloud", "license", "wallet",
    ];
    expect(asked.length).toBeGreaterThan(20);
    expect(asked.filter((name) => !set[name]?.length)).toEqual([]);
  });

  /** Holds back the Rust side's answer to one command until released. */
  const holdBack = (command: string) => {
    let release: () => void = () => {};
    const plain = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      const answer = plain(cmd, args); // decided now, delivered later
      if (cmd === command) await new Promise<void>((r) => { release = r; });
      return answer;
    });
    return async () => { invoke.mockImplementation(plain); release(); await settle(); };
  };

  it("empties the page when the app is left while a refresh is running", async () => {
    await start({ unlocked: true, hasCopy: true });
    await click($("sync-strip"));
    const release = holdBack("vault_refresh");
    await click($("drive-refresh"));
    unlocked = false; // what Android's report makes the Rust side do
    await hide(true);
    expect(shownScreen()).toEqual(["locked"]);
    for (const left of [ACCOUNT, "Work PC", "Mail"]) expect(document.body.textContent).not.toContain(left);
    expect($("drive-meter-fill").style.width).toBe("");
    await hide(false);
    await release();
    expect(shownScreen()).toEqual(["locked"]);
    for (const left of [ACCOUNT, "Work PC", "Mail"]) expect(document.body.textContent).not.toContain(left);
  });

  it("draws the vault again after Google's own screen covered a refresh and it stayed unlocked", async () => {
    await start({ unlocked: true, hasCopy: true });
    const release = holdBack("vault_refresh");
    await click($("refresh"));
    await hide(true);
    expect(calls.some(([c]) => c === "vault_left")).toBe(false);
    await hide(false);
    expect(shownScreen()).toEqual(["list"]);
    await release();
    expect(shownScreen()).toEqual(["list"]);
    expect(outline()).toEqual(["Work/", "<img src=x>"]);
  });

  it("does not put Settings over the lock screen when its answer arrives late", async () => {
    await start({ unlocked: true, hasCopy: true });
    const release = holdBack("vault_drive");
    await click($("open-settings"));
    await click(document.querySelector("#list [data-lock]")!);
    await release();
    expect(shownScreen()).toEqual(["locked"]);
    expect($("settings").hidden).toBe(true);
    expect(document.body.textContent).not.toContain(ACCOUNT);
  });

  it("marks the pressed copy button as done without changing its words", async () => {
    await start({ unlocked: true, hasCopy: true });
    await openMail();
    const quick = $("quick").querySelectorAll("button")[1];
    await click(quick);
    expect(quick.classList.contains("copied")).toBe(true);
    expect(quick.textContent).toBe("Copy password");
  });
});
