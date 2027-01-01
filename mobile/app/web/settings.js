"use strict";

// ── settings ──

function applyTheme() {
  const root = document.documentElement;
  if (settings.theme === "system") delete root.dataset.theme; else root.dataset.theme = settings.theme;
  const dark = settings.theme === "dark" || (settings.theme === "system" && !!window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
  invoke("vault_bars", { light: !dark }).catch(() => {});
}

async function applyInsets() {
  try {
    const i = await invoke("vault_insets");
    if (!i) return;
    for (const side of ["top", "bottom", "left", "right"]) document.documentElement.style.setProperty(`--${side}`, `${Math.round(i[side])}px`);
  } catch (e) { /* the style sheet's own values stay */ }
}

async function loadSettings() {
  const got = await invoke("vault_settings");
  if (!got) return;
  settings = got.settings;
  fingerprintAvailable = got.fingerprintAvailable;
  autofillOn = got.autofillOn ?? null;
  autofillChromeOff = got.autofillChromeOff === true;
  autofillBackground = got.autofillBackground === true;
  leaveLockWatched = got.leaveLockWatched !== false;
  // The warning stays unless the Rust side says this is not a test build.
  const release = got.testBuild === false;
  $("test-build").hidden = release;
  document.documentElement.classList.toggle("release", release);
  $("about-version").textContent = got.version ? `Version ${got.version}` : "";
  applyTheme();
}

function drawSettings() {
  drawTools();
  document.querySelectorAll("[data-setting]").forEach((group) => {
    group.querySelectorAll("button").forEach((b) => b.setAttribute("aria-checked", String(String(settings[group.dataset.setting]) === b.dataset.value)));
    group.querySelectorAll("button").forEach((b) => b.setAttribute("role", "radio"));
  });
  $("set-background").setAttribute("aria-checked", String(settings.lockOnBackground));
  $("set-icons").setAttribute("aria-checked", String(!!settings.siteIcons));
  $("background-note").textContent = leaveLockWatched ? tr("Another app, home, or screen off")
    : "Android isn't reporting this on this phone. Rely on the time above and lock by hand.";
  $("autofill-section").hidden = autofillOn === null;
  $("background-row").hidden = !(autofillOn && autofillBackground);
  $("set-autofill").hidden = autofillOn === true && !autofillChromeOff;
  $("set-autofill").textContent = tr(autofillOn ? "Open Chrome" : "Turn on");
  $("autofill-note").textContent = !autofillOn ? "Fill logins after you unlock. Nothing is saved or changed."
    : autofillChromeOff ? "On, but Chrome isn't using it. In Chrome's settings, choose “Autofill using another service”."
      : "On. Change it in the phone's settings.";
  $("set-finger").setAttribute("aria-checked", String(fingerprintOn));
  $("set-finger").disabled = !fingerprintOn && !fingerprintAvailable;
  $("finger-note").textContent = fingerprintOn ? "On. A new fingerprint on the phone or a new master password turns it off."
    : fingerprintAvailable ? "Off" : "Add a fingerprint in the phone's settings first";
  $("copy-note").textContent = refreshedMs ? `Encrypted. Last refreshed ${when(refreshedMs)}` : "Encrypted";
  $("settings-drive-sub").textContent = (drive && drive.cloud && drive.cloud.email) || "Account, storage and synced PCs";
}

async function openSettings() {
  say("");
  closeDisconnect(); // a password typed on another screen doesn't wait there
  const mine = ++view;
  try { await loadSettings(); } catch (e) { say(messageOf(e), "error"); return; }
  if (mine !== view) return;
  const status = await invoke("vault_status");
  if (mine !== view) return;
  if (!status.unlocked) { await sync(); return; }
  fingerprintOn = status.fingerprint;
  await loadDrive(mine);
  if (mine !== view) return;
  drawSettings();
  listTab = "settings";
  screen("settings");
  window.scrollTo(0, 0);
  if (!history.state || (history.state.tab !== true && history.state.entry !== true)) history.pushState({ tab: true }, "");
}

async function change(patch, password = null) {
  const next = { ...settings, ...patch };
  try {
    await invoke("vault_set_settings", { settings: next, password });
    settings = next;
    applyTheme();
    say("");
  } catch (e) { say(messageOf(e), "error"); await sync(); }
  drawSettings();
}
