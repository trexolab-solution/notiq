// Notiq Autofill popup — the Codes tab: the current 2-step code of every login that has one (popupkit.js has the
// pure part). Off until the user turns it on ("codesOn" in chrome.storage.local). The app computes the codes and
// sends only them with the seconds left, never a secret; the list lives only in this popup's memory. A code is
// fetched again when it runs out. Settings → "Open the popup on" can make this the tab the popup opens on.
(() => {
  "use strict";
  const NP = globalThis.NotiqPopup;
  const $ = (id) => document.getElementById(id);
  const viewEl = $("viewCodes");
  if (!NP || !viewEl || !NP.validCodes) return;

  const el = {
    off: $("codesOff"), enable: $("codesEnable"), filter: $("codeFilter"), list: $("codeList"), count: $("codesCount"),
    empty: $("codesEmpty"), state: $("codesState"), action: $("codesAction"), actionText: $("codesActionText"), msg: $("codesMsg"),
    on: $("codesOn"), start: $("startTab"), scan: $("codeScan"),
  };
  const TEXT = {
    locked: "Your vault is locked. Unlock it to see your codes.",
    app_not_running: "Notiq isn't running. Open the app on this computer, then try again.",
    no_host: "Notiq isn't set up for this browser yet. Start the Notiq app once, then restart the browser.",
    incognito_off: "Notiq is off in private windows. Turn it on in the extension's details to use it here.",
    rate_limited: "Too many requests. Wait a moment, then try again.",
    unknown_op: "This needs a newer Notiq app. Update Notiq, then try again.",
    empty: "No login in your vault has a 2-step code yet. Add one in Notiq.",
  };
  const R = 15, CIRC = 2 * Math.PI * R;

  let enabled = false;
  let codes = [];       // validated rows, each with `until` (ms when its code runs out)
  let host = "";
  let tick = 0, fetching = false, refetchAt = 0, msgTimer = 0;

  const say = (text, cls = "") => {
    clearTimeout(msgTimer);
    el.msg.className = cls;
    el.msg.textContent = text;
    if (text && cls === "ok") msgTimer = setTimeout(() => { el.msg.textContent = ""; }, 2500);
  };
  function state(kind, text, action) {
    el.empty.hidden = !kind;
    if (!kind) return;
    el.empty.dataset.kind = kind;
    el.state.textContent = text || "";
    el.action.hidden = !action;
    if (action) el.actionText.textContent = action === "unlock" ? "Unlock" : "Try again";
    el.action.dataset.action = action || "";
  }

  function ring(row) {
    const box = document.createElement("span");
    box.className = "ring";
    box.setAttribute("aria-hidden", "true");
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 34 34");
    for (const cls of ["bg", "fg"]) {
      const c = document.createElementNS(ns, "circle");
      c.setAttribute("class", cls);
      c.setAttribute("cx", "17"); c.setAttribute("cy", "17"); c.setAttribute("r", String(R));
      if (cls === "fg") c.setAttribute("stroke-dasharray", String(CIRC));
      svg.appendChild(c);
    }
    const b = document.createElement("b");
    box.append(svg, b);
    row.appendChild(box);
  }

  function render() {
    const shown = NP.filterCodes(codes, el.filter.value, host);
    el.list.textContent = "";
    el.filter.hidden = codes.length < 4;
    el.count.textContent = codes.length ? (shown.length === codes.length ? `${codes.length}` : `${shown.length} of ${codes.length}`) : "";
    for (const c of shown) {
      const li = document.createElement("li");
      const b = document.createElement("button");
      b.type = "button";
      b.className = "code-row";
      b.dataset.account = c.account;
      const who = document.createElement("span");
      who.className = "who";
      const t = document.createElement("span");
      t.className = "t";
      const tt = document.createElement("span");
      tt.textContent = c.title;
      tt.style.cssText = "overflow:hidden;text-overflow:ellipsis";
      t.appendChild(tt);
      if (c.here) {
        const here = document.createElement("span");
        here.className = "here";
        here.textContent = "This site";
        t.appendChild(here);
      }
      const u = document.createElement("span");
      u.className = "u";
      u.textContent = c.username || c.hosts[0] || "";
      who.append(t, u);
      const val = document.createElement("span");
      val.className = "val";
      b.append(who, val);
      ring(b);
      b.addEventListener("click", () => copy(c, b));
      li.appendChild(b);
      el.list.appendChild(li);
    }
    paint();
    if (!codes.length) state("empty", TEXT.empty);
    else if (!shown.length) state("nomatch", `No codes match “${el.filter.value.trim().slice(0, 60)}”.`);
    else state("");
  }

  // Updates every row's code, seconds and ring; fetches again once a code has run out.
  function paint() {
    const now = Date.now();
    let expired = false;
    for (const b of el.list.querySelectorAll(".code-row")) {
      const c = codes.find((x) => x.account === b.dataset.account);
      if (!c) continue;
      const left = Math.max(0, Math.ceil((c.until - now) / 1000));
      if (left === 0) expired = true;
      b.querySelector(".val").textContent = left ? NP.groupCode(c.code) : "··· ···";
      b.querySelector(".ring b").textContent = left ? String(left) : "";
      b.querySelector(".ring .fg").setAttribute("stroke-dashoffset", String(CIRC * (1 - left / c.period)));
      b.dataset.low = left <= 5 ? "true" : "false";
      b.setAttribute("aria-label", `${c.title}${c.username ? `, ${c.username}` : ""}: code ${c.code.split("").join(" ")}, ${left} seconds left. Click to copy.`);
    }
    if (expired && Date.now() >= refetchAt) load(true);
  }

  async function copy(c, b) {
    if (Date.now() >= c.until) { say("That code just ran out. Copy the new one.", "err"); return; }
    try {
      await navigator.clipboard.writeText(c.code);
      say(`Code for ${c.title} copied.`, "ok");
      b.classList.add("done");
      setTimeout(() => b.classList.remove("done"), 1200);
    } catch {
      say("Couldn't copy the code. Try again.", "err");
    }
  }

  function load(quiet = false) {
    if (!enabled || fetching) return;
    fetching = true;
    refetchAt = Date.now() + 1500; // at most one fetch per rollover
    if (!quiet) { el.list.textContent = ""; el.count.textContent = ""; state("loading", "Loading your codes…"); }
    chrome.runtime.sendMessage({ type: "codes" }, (res) => {
      fetching = false;
      if (chrome.runtime.lastError || !res) { codes = []; render(); state("error", TEXT.app_not_running, "retry"); return; }
      if (!res.ok) {
        if (res.error === "codes_off") { setEnabled(false); return; }
        codes = []; el.list.textContent = ""; el.count.textContent = ""; el.filter.hidden = true;
        state("error", TEXT[res.error] || TEXT.app_not_running, res.error === "locked" ? "unlock" : "retry");
        return;
      }
      const list = NP.validCodes(res.codes) || [];
      const now = Date.now();
      codes = list.map((c) => ({ ...c, until: now + c.remaining * 1000 }));
      host = typeof res.host === "string" ? res.host : "";
      render();
    });
  }

  function start() {
    stop();
    if (!enabled || viewEl.hidden) return;
    load();
    tick = setInterval(paint, 1000);
  }
  function stop() { clearInterval(tick); tick = 0; }

  function setEnabled(on) {
    enabled = on;
    el.on.checked = on;
    el.off.hidden = on;
    if (!on) { stop(); codes = []; el.list.textContent = ""; el.count.textContent = ""; el.filter.hidden = true; state(""); say(""); }
    else start();
  }

  el.enable.addEventListener("click", () => { chrome.storage.local.set({ codesOn: true }); setEnabled(true); });
  el.on.addEventListener("change", () => { chrome.storage.local.set({ codesOn: el.on.checked }); setEnabled(el.on.checked); });
  el.start.addEventListener("change", () => chrome.storage.local.set({ startTab: el.start.value === "codes" ? "codes" : "main" }));
  // "Scan QR": the app reads a 2-step QR code on the visible page and asks in Notiq where to save it.
  if (el.scan) el.scan.addEventListener("click", () => {
    el.scan.disabled = true;
    say("Looking for a QR code on this page…");
    chrome.runtime.sendMessage({ type: "scan" }, (res) => {
      el.scan.disabled = false;
      const r = NP.scanText(chrome.runtime.lastError ? null : res);
      if (r.ok) { say(r.text, "ok"); return; }
      say(r.text || TEXT[r.error] || TEXT.app_not_running, "err");
    });
  });
  el.filter.addEventListener("input", render);
  el.filter.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { const first = el.list.querySelector(".code-row"); if (first) { e.preventDefault(); first.click(); } }
    else if (e.key === "ArrowDown") { const first = el.list.querySelector(".code-row"); if (first) { e.preventDefault(); first.focus(); } }
  });
  el.list.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const rows = [...el.list.querySelectorAll(".code-row")];
    const at = rows.indexOf(document.activeElement);
    if (at < 0) return;
    e.preventDefault();
    const to = at + (e.key === "ArrowDown" ? 1 : -1);
    if (to < 0) { if (!el.filter.hidden) el.filter.focus(); }
    else if (rows[to]) rows[to].focus();
  });
  el.action.addEventListener("click", () => {
    if (el.action.dataset.action !== "unlock") { load(); return; }
    state("loading", "Waiting for you to unlock Notiq…");
    chrome.runtime.sendMessage({ type: "unlock" }, (res) => {
      if (chrome.runtime.lastError || !res || !res.ok) { state("error", TEXT.locked, "unlock"); return; }
      load();
    });
  });

  // The tab shows and hides by its `hidden` attribute (popup.js switches views): run the clock only while it shows.
  new MutationObserver(() => (viewEl.hidden ? stop() : start())).observe(viewEl, { attributes: true, attributeFilter: ["hidden"] });

  chrome.storage.local.get(["codesOn", "startTab"], (s) => {
    const on = !!(s && s.codesOn === true);
    el.start.value = s && s.startTab === "codes" ? "codes" : "main";
    setEnabled(on);
    // Open on the Codes tab when that is the choice (and the tab is on).
    if (on && el.start.value === "codes" && typeof showView === "function") {
      showView("codes", { fromTab: true });
      const tab = $("tabCodes");
      if (tab) tab.focus();
    }
  });
})();
