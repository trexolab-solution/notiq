// Writes web/icons.js: only the Lucide icons the phone app draws, taken from the lucide-react package the desktop
// app already uses. The phone's page has no bundler, so nothing else of the library goes into the APK.
// Run after changing the list below:  node mobile/app/make-icons.mjs
import { copyFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const library = dirname(createRequire(import.meta.url).resolve("lucide-react/package.json"));

/** The app's name for an icon, and Lucide's. */
const ICONS = {
  back: "arrow-left", chevron: "chevron-right", search: "search", refresh: "refresh-cw", settings: "settings",
  lock: "lock", finger: "fingerprint-pattern", copy: "copy", check: "check", eye: "eye", eyeOff: "eye-off",
  cloud: "cloud", pc: "laptop", folder: "folder", unplug: "unplug", home: "house", recent: "rotate-ccw-clock", shield: "shield-check",
  // one for each kind of entry
  login: "user-round", card: "credit-card", ssh: "square-terminal", wifi: "wifi", secret: "key-round",
  cert: "file-key", database: "database", license: "scroll-text", wallet: "wallet",
  identity: "id-card", codes: "list-checks", note: "file-text",
};

const drawn = {};
for (const [name, lucide] of Object.entries(ICONS)) {
  const { __iconData } = await import(pathToFileURL(join(library, "dist", "esm", "icons", `${lucide}.mjs`)).href);
  // `key` is React's own; the rest are plain SVG attributes.
  drawn[name] = __iconData.node.map(([tag, { key, ...attributes }]) => [tag, attributes]);
}

const lines = Object.entries(drawn).map(([name, shapes]) => `  ${name}: ${JSON.stringify(shapes)},`);
writeFileSync(join(here, "web", "icons.js"), `// Made by ../make-icons.mjs from Lucide (https://lucide.dev), ISC licence: see icons.LICENSE.txt. Don't edit by hand.
"use strict";
window.NOTIQ_ICONS = {
${lines.join("\n")}
};
`);
copyFileSync(join(library, "LICENSE"), join(here, "web", "icons.LICENSE.txt"));
console.log(`${lines.length} icons written`);
