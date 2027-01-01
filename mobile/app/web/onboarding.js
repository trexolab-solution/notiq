"use strict";

// ── first start ──

/** Step 1 connects Google Drive; step 2, with the account shown, asks for the master password. */
function drawSetup() {
  const done = !!connected;
  $("setup-progress").textContent = done ? tr("2 of 4 · Download vault") : tr("1 of 4 · Connect Google Drive");
  $("setup-connect").hidden = done;
  $("setup-unlock").hidden = !done;
  $("setup-title").textContent = tr(done ? "Unlock your vault" : "Your vault, on your phone");
  $("setup-lead").textContent = tr(done ? "Enter the master password you use on your PC."
    : "Fill logins, copy passwords and read 2-step codes from the vault you made on your PC.");
  $("setup").querySelector(".logo").hidden = done;
  const [first, second] = [$("step-connect"), $("step-unlock")];
  first.toggleAttribute("data-done", done);
  (done ? second : first).setAttribute("aria-current", "step");
  (done ? first : second).removeAttribute("aria-current");
  const who = connected ? connected.name || connected.email : "";
  if (who) $("connected-avatar").textContent = [...who][0].toUpperCase();
  else setIcon($("connected-avatar"), "cloud");
  $("connected-name").textContent = connected ? who || "Google Drive" : "";
  $("connected-email").textContent = connected ? (connected.name && connected.email ? connected.email : "Vault found") : "";
}


/** The card on the list that walks through what is still missing, one screen at a time. */
function drawAutofillSetup() {
  let later = false;
  try { later = localStorage.getItem(SETUP_LATER_KEY) === "1"; } catch (e) { /* asked again */ }
  const missing = needsAutofill();
  $("autofill-setup").hidden = later || !missing || listTab !== "home";
  const [title, words, go] = !autofillOn
    ? ["Fill logins in other apps", "Choose Notiq as the phone's autofill service. Android asks you to confirm.", "Turn on autofill"]
    : autofillChromeOff
      ? ["One more step for Chrome", "In Chrome's settings choose “Autofill using another service”, then let Chrome restart.", "Open Chrome settings"]
      : ["Keep autofill ready", "This phone freezes apps in the background. Turn on “Autostart” and set Battery saver to “No restrictions”.", "Open app settings"];
  $("autofill-setup-title").textContent = tr(title);
  $("autofill-setup-text").textContent = tr(words);
  $("autofill-setup-go").textContent = tr(go);
}

/** Opens the next setup screen, then looks again at what is on. */
async function setUpAutofill() {
  if (autofillOn === true && !autofillChromeOff && needsBackground()) return openBattery();
  try { await invoke("vault_autofill_settings"); } catch (e) { /* the card stays */ }
  await lookAgain();
}

async function openBattery() {
  keep("batteryReview", true);
  try { await invoke("vault_background_settings"); } catch (e) { keep("batteryReview", false); say(messageOf(e), "error"); return; }
  await lookAgain();
  reviewBattery();
}

async function lookAgain() {
  try { await loadSettings(); } catch (e) { return; }
  drawAutofillSetup();
  if (!$("settings").hidden) drawSettings();
  if (!$("onboard").hidden) onboard("autofill");
}

// ── after the first download ──

/** Which of the two optional steps is up: "finger", "autofill" or neither. */
let onboarding = null;

const needsBackground = () => autofillBackground && !kept(BACKGROUND_KEY);
const needsAutofill = () => autofillOn === false || (autofillOn === true && (autofillChromeOff || needsBackground()));

async function startOnboarding() {
  try { await loadSettings(); } catch (e) { return; }
  if (!inside()) return;
  onboard(!fingerprintOn && fingerprintAvailable ? "finger" : "autofill");
}

/** Shows a step, or goes on to the vault when nothing is left to set up. */
function onboard(step) {
  onboarding = step === "autofill" && !needsAutofill() ? null : step;
  if (step === "autofill") keep(PENDING_KEY, !!onboarding);
  if (!onboarding) { if (!$("onboard").hidden) screen("list"); window.scrollTo(0, 0); return; }
  $("onboard-progress").textContent = step === "finger" ? tr("3 of 4 · Fingerprint") : tr("4 of 4 · Autofill");
  $("onboard-finger").hidden = step !== "finger";
  $("onboard-autofill").hidden = step !== "autofill";
  for (const [id, on] of [["step-finger", step === "finger"], ["step-autofill", step === "autofill"]]) {
    if (on) $(id).setAttribute("aria-current", "step"); else $(id).removeAttribute("aria-current");
  }
  $("step-finger").toggleAttribute("data-done", step === "autofill");
  if (step === "autofill") drawTodo();
  screen("onboard");
  window.scrollTo(0, 0);
}

function drawTodo() {
  const done = [autofillOn === true, autofillOn === true && !autofillChromeOff];
  [$("todo-android"), $("todo-chrome")].forEach((li, n) => {
    li.toggleAttribute("data-done", done[n]);
    const mark = li.querySelector(".todo-mark");
    if (done[n]) setIcon(mark, "check"); else mark.textContent = String(n + 1);
  });
  $("todo-background").hidden = !autofillBackground;
  $("todo-background").toggleAttribute("data-done", !needsBackground());
  if (!needsBackground()) setIcon($("todo-background").querySelector(".todo-mark"), "check");
  else $("todo-background").querySelector(".todo-mark").textContent = "3";
  $("onboard-go").textContent = tr(!autofillOn ? "Turn on autofill" : autofillChromeOff ? "Open Chrome settings" : "Open app settings");
}
