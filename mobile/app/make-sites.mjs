// Writes web/sites.js: the desktop app's own rule for which website a host belongs to (src/lib/publicSuffix.ts and its
// table), so both apps group logins the same way. The phone's page has no bundler of its own.
// Run after either of those files changes:  node mobile/app/make-sites.mjs
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));

await build({
  entryPoints: [join(here, "..", "..", "src", "lib", "publicSuffix.ts")],
  outfile: join(here, "web", "sites.js"),
  bundle: true,
  format: "iife",
  globalName: "NOTIQ_SITES",
  target: "es2020",
  minify: true,
  charset: "utf8",
  banner: { js: "// Made by ../make-sites.mjs from src/lib/publicSuffix.ts. Don't edit by hand." },
  // A top-level `var` is already a property of window in a classic script.
});
console.log("web/sites.js written");
