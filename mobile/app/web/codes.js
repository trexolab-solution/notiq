"use strict";

/** A ring that empties as a code runs out, with the seconds in it. Its colour says how long is left. */
function countdown() {
  const el = make("span", "ring");
  el.setAttribute("role", "timer");
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 36 36");
  svg.setAttribute("aria-hidden", "true");
  const [track, arc] = ["ring-track", "ring-arc"].map((name) => {
    const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    for (const [key, value] of Object.entries({ class: name, cx: "18", cy: "18", r: "15.5", pathLength: "100" })) circle.setAttribute(key, value);
    return circle;
  });
  svg.append(track, arc);
  const number = make("span", "ring-number");
  el.append(svg, number);
  let shown = null;
  return {
    el,
    /** Returns the level: "ok", "soon" or "low". */
    set(left, period) {
      // The arc heads for where it will be a second from now, so it moves without steps.
      const gone = 100 - (Math.max(0, left - 1) / period) * 100;
      // A new code fills the ring at once instead of winding back.
      arc.style.transition = shown !== null && gone < shown ? "none" : "";
      shown = gone;
      arc.style.strokeDashoffset = String(gone);
      number.textContent = String(left);
      el.setAttribute("aria-label", `New code in ${left} seconds`);
      el.dataset.level = left <= 5 ? "low" : left <= 10 ? "soon" : "ok";
      return el.dataset.level;
    },
  };
}


function stopCodes() {
  clearInterval(codesTimer);
  codesTimer = null;
  codes.clear();
  $("codes").replaceChildren();
}

function drawCodes() {
  stopCodes();
  if (document.hidden) return; // drawn when the app is back
  const words = $("search").value.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = items.filter((i) => i.hasTotp && words.every((w) => i.search.includes(w)))
    .sort((a, b) => Number(!!b.starred) - Number(!!a.starred));
  $("empty").hidden = shown.length > 0;
  $("empty").textContent = items.some((i) => i.hasTotp) ? "Nothing matches." : "No 2-step codes in this vault.";
  $("codes").replaceChildren(...shown.map((i) => {
    const li = make("li");
    const row = make("button", "item code-row");
    row.type = "button";
    row.dataset.id = i.id;
    const text = make("span", "item-text");
    text.append(make("span", "item-title", i.title), make("span", "item-sub", i.subtitle || i.folder));
    const timer = countdown();
    row.countdown = timer;
    row.append(badgeOf(i), text, make("span", "code-value", "··· ···"), timer.el);
    row.setAttribute("aria-label", `Copy the 2-step code of ${i.title}`);
    if (i.starred) row.prepend(make("span", "star", "★"));
    row.addEventListener("click", () => {
      if (codes.get(i.id)?.failed) { codes.delete(i.id); tickCodes(); }
      else copyCode(i.id, row);
    });
    li.appendChild(row);
    return li;
  }));
  codesTimer = setInterval(tickCodes, 1000);
  tickCodes();
}

/** Counts down, and asks for a new code only when the one shown has run out. */
async function tickCodes() {
  const mine = view;
  for (const row of $("codes").querySelectorAll(".code-row")) {
    const id = row.dataset.id;
    let code = codes.get(id);
    if (!code || (!code.asking && Date.now() >= code.until)) {
      if (code?.failed) continue;
      codes.set(id, { asking: true });
      try {
        const now = await invoke("vault_totp", { id });
        if (mine !== view || !row.isConnected) return;
        code = { text: `${now.code.slice(0, 3)} ${now.code.slice(3)}`, until: Date.now() + now.remaining * 1000, period: now.period || 30 };
        codes.set(id, code);
      } catch (e) {
        if (mine !== view || !row.isConnected) return;
        if (e?.code === "locked") { await sync(); return; }
        codes.set(id, { failed: true });
        row.querySelector(".code-value").textContent = tr("Retry");
        row.setAttribute("aria-label", tr("Retry") + " · " + row.querySelector(".item-title").textContent);
        row.countdown.el.hidden = true;
        continue;
      }
    }
    if (code.asking || code.failed) continue;
    row.countdown.el.hidden = false;
    row.setAttribute("aria-label", tr("Copy code") + " · " + row.querySelector(".item-title").textContent);
    const left = Math.max(0, Math.ceil((code.until - Date.now()) / 1000));
    row.querySelector(".code-value").textContent = code.text;
    row.dataset.level = row.countdown.set(left, code.period);
  }
}


function startTotp(id, has, mine) {
  clearInterval(totpTimer);
  $("totp").hidden = !has;
  $("totp-code").textContent = "";
  $("totp-ring").replaceChildren();
  delete $("totp").dataset.level;
  if (!has) return;
  const timer = countdown();
  $("totp-ring").appendChild(timer.el);
  const update = async () => {
    try {
      const now = await invoke("vault_totp", { id });
      if (mine !== view) return;
      $("totp-code").textContent = `${now.code.slice(0, 3)} ${now.code.slice(3)}`;
      $("totp").dataset.level = timer.set(now.remaining, now.period || 30);
    } catch (e) {
      if (mine !== view) return;
      $("totp-code").textContent = tr("Unavailable");
      delete $("totp").dataset.level;
      if (e?.code === "locked") await sync();
    }
  };
  totpTimer = setInterval(update, 1000);
  update();
}
