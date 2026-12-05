#!/usr/bin/env node
// Writes docs/guide.html (the Guide on the website) from the same chapters the app shows (src/config/guide.ts),
// so the two never say different things.
//   node scripts/build-guide.mjs          write the page
//   node scripts/build-guide.mjs --check  fail (exit 1) when the page on disk is out of date
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import qrcode from "qrcode-generator";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SITE = "https://trexolab-solution.github.io/notiq";
const OUT = join(root, "docs", "guide.html");

/** The chapters, read straight from the TypeScript source. */
async function loadGuide() {
  const source = readFileSync(join(root, "src/config/guide.ts"), "utf8");
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(js).toString("base64")}`);
}

const esc = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const jsonLd = (o) => JSON.stringify(o, null, 2).replace(/</g, "\\u003c");
const ARROW = " → ";

const CSS = `
.guide { padding-top: 40px; padding-bottom: 96px; }
.g-index { display: flex; flex-wrap: wrap; gap: 8px; margin: 0 0 40px; padding: 0; list-style: none; }
.g-index a { display: inline-block; padding: 6px 12px; border: 1px solid var(--line-2); border-radius: 999px; font-size: 14px; color: var(--ink-2); text-decoration: none; background: var(--surface); }
.g-index a:hover { color: var(--ink); border-color: var(--gold); }
.g-chapter { padding: 40px 0; border-top: 1px solid var(--line); scroll-margin-top: 84px; }
.g-chapter h2 { margin: 0; font-size: clamp(1.4rem, 2.6vw, 1.9rem); letter-spacing: -.02em; }
.g-tag { margin: 6px 0 24px; color: var(--muted); }
.g-flow { display: grid; grid-template-columns: repeat(var(--n), minmax(0, 1fr)); gap: 14px; margin: 0; padding: 0; list-style: none; counter-reset: s; }
.g-step { position: relative; padding: 16px 16px 14px; border: 1px solid var(--line-2); border-radius: 10px; background: var(--surface); }
.g-step::after { content: ""; position: absolute; top: 31px; left: calc(100% + 1px); width: 12px; height: 2px; background: var(--line-2); }
.g-step:last-child::after { display: none; }
.g-num { display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px; border-radius: 999px; font-size: 13px; font-weight: 700; background: var(--code-bg); color: var(--ink-2); border: 1px solid var(--line-2); }
.g-step h3 { margin: 10px 0 4px; font-size: 1.02rem; }
.g-step p { margin: 0; font-size: 14.5px; line-height: 1.55; color: var(--ink-2); }
.g-qr { display: flex; align-items: center; gap: 14px; margin: 18px 0 0; }
.g-qr svg { border-radius: 8px; border: 1px solid var(--line-2); }
.g-qr figcaption { font-size: 13.5px; color: var(--muted); max-width: 18ch; }
.g-where { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin-top: 12px !important; font-size: 12.5px !important; color: var(--muted) !important; }
.g-where span { padding: 2px 8px; border-radius: 999px; background: var(--code-bg); }
.g-where i { font-style: normal; opacity: .7; }
.g-care { margin: 18px 0 0; padding: 12px 14px; border-radius: 8px; border: 1px solid color-mix(in srgb, var(--gold) 45%, transparent); background: color-mix(in srgb, var(--gold) 9%, transparent); font-size: 14.5px; color: var(--ink-2); }
.g-care b { color: var(--gold-text); }
.g-link { margin: 18px 0 0; }
.g-flow.n3 .g-step { animation: g-hi-3 7.2s infinite; }
.g-flow.n4 .g-step { animation: g-hi-4 9.6s infinite; }
.g-flow.n5 .g-step { animation: g-hi-5 12s infinite; }
.g-flow .g-step:nth-child(1) { animation-delay: 0s; }
.g-flow .g-step:nth-child(2) { animation-delay: 2.4s; }
.g-flow .g-step:nth-child(3) { animation-delay: 4.8s; }
.g-flow .g-step:nth-child(4) { animation-delay: 7.2s; }
.g-flow .g-step:nth-child(5) { animation-delay: 9.6s; }
@keyframes g-hi-3 { 0%, 31% { border-color: var(--gold); box-shadow: 0 0 0 4px color-mix(in srgb, var(--gold) 20%, transparent); transform: translateY(-2px); } 36%, 100% { border-color: var(--line-2); box-shadow: none; transform: none; } }
@keyframes g-hi-4 { 0%, 23% { border-color: var(--gold); box-shadow: 0 0 0 4px color-mix(in srgb, var(--gold) 20%, transparent); transform: translateY(-2px); } 27%, 100% { border-color: var(--line-2); box-shadow: none; transform: none; } }
@keyframes g-hi-5 { 0%, 18% { border-color: var(--gold); box-shadow: 0 0 0 4px color-mix(in srgb, var(--gold) 20%, transparent); transform: translateY(-2px); } 22%, 100% { border-color: var(--line-2); box-shadow: none; transform: none; } }
@media (max-width: 860px) {
  .g-flow { grid-template-columns: 1fr; }
  .g-step::after { display: none; }
}
@media (prefers-reduced-motion: reduce) { .g-flow .g-step { animation: none !important; } }
`;

const HEAD_ICONS = {
  gh: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.403 5.403 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4"/><path d="M9 18c-4.51 2-5-2-7-2"/></svg>',
};

/** A QR code as inline SVG (black on white, so any camera reads it). */
function qrSvg(value) {
  const qr = qrcode(0, "M");
  qr.addData(value);
  qr.make();
  const n = qr.getModuleCount();
  let d = "";
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`;
  const box = n + 8;
  return `<svg role="img" aria-label="QR code for the Notiq Android app download" width="132" height="132" viewBox="0 0 ${box} ${box}" shape-rendering="crispEdges"><rect width="${box}" height="${box}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}

function chapterHtml(c) {
  const n = c.steps.length;
  const steps = c.steps.map((s, i) => {
    const where = s.where.split(ARROW).map((p) => `<span>${esc(p)}</span>`).join("<i>→</i>");
    return `        <li class="g-step"><span class="g-num">${i + 1}</span><h3>${esc(s.label)}</h3><p>${esc(s.text)}</p><p class="g-where" aria-label="Where: ${esc(s.where)}">${where}</p></li>`;
  }).join("\n");
  const care = c.care ? `\n      <p class="g-care"><b>Good to know.</b> ${esc(c.care)}</p>` : "";
  const qr = c.id === "phone" ? `
      <figure class="g-qr">${qrSvg(c.link?.url ?? "")}<figcaption>Scan with your phone camera to download the app.</figcaption></figure>` : "";
  const link = c.link ? `\n      <p class="g-link"><a class="btn btn-gold" href="${esc(c.link.url)}">${esc(c.link.label)}</a></p>` : "";
  return `    <section class="g-chapter" id="${c.id}" aria-labelledby="g-${c.id}">
      <h2 id="g-${c.id}">${esc(c.title)}</h2>
      <p class="g-tag">${esc(c.tagline)}</p>
      <ol class="g-flow n${n}" style="--n:${n}">
${steps}
      </ol>${qr}${care}${link}
    </section>`;
}

function ld(chapters) {
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebPage",
        "@id": `${SITE}/guide.html#page`,
        url: `${SITE}/guide.html`,
        name: "Notiq guide: get started, step by step",
        description: "A short, visual guide to Notiq: the Markdown editor, the encrypted vault, sync between PCs, the Android app, SSH servers, the built-in terminal and file manager, SSH from your own terminal, tunnels and browser autofill.",
        inLanguage: "en",
        isPartOf: { "@id": `${SITE}/#website` },
        about: { "@id": `${SITE}/#app` },
        breadcrumb: { "@id": `${SITE}/guide.html#crumbs` },
      },
      {
        "@type": "BreadcrumbList",
        "@id": `${SITE}/guide.html#crumbs`,
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Notiq", item: `${SITE}/` },
          { "@type": "ListItem", position: 2, name: "Guide", item: `${SITE}/guide.html` },
        ],
      },
      ...chapters.map((c) => ({
        "@type": "HowTo",
        "@id": `${SITE}/guide.html#${c.id}`,
        name: `Notiq: ${c.title}`,
        description: c.tagline,
        step: c.steps.map((s, i) => ({
          "@type": "HowToStep",
          position: i + 1,
          name: s.label,
          text: s.text,
          url: `${SITE}/guide.html#${c.id}`,
        })),
      })),
    ],
  };
}

export async function render() {
  const { GUIDE_CHAPTERS: chapters } = await loadGuide();
  const index = chapters.map((c) => `<li><a href="#${c.id}">${esc(c.title)}</a></li>`).join("");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Notiq guide: get started with notes, vault, SSH and tunnels</title>
<meta name="description" content="A short visual guide to Notiq: Markdown notes, the encrypted vault, sync between PCs, the Android app, SSH servers, terminal and file manager, SSH from your own terminal, and tunnels.">
<meta name="robots" content="index,follow,max-image-preview:large">
<meta name="author" content="TrexoLab">
<link rel="canonical" href="${SITE}/guide.html">
<meta property="og:type" content="article">
<meta property="og:site_name" content="Notiq">
<meta property="og:title" content="Notiq guide: get started, step by step">
<meta property="og:description" content="Every part of Notiq in a few steps each: notes, vault, sync, phone app, SSH, terminal, file manager, tunnels and autofill.">
<meta property="og:url" content="${SITE}/guide.html">
<meta property="og:image" content="${SITE}/og.png">
<meta property="og:image:alt" content="Notiq desktop Markdown editor with its encrypted Secure Vault">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="Notiq guide: get started, step by step">
<meta name="twitter:description" content="Every part of Notiq in a few steps each.">
<meta name="twitter:image" content="${SITE}/og.png">
<link rel="icon" href="favicon.ico" sizes="any">
<link rel="apple-touch-icon" href="apple-touch-icon.png">
<meta name="color-scheme" content="dark light">
<meta name="theme-color" content="#0a1222">
<script type="application/ld+json">
${jsonLd(ld(chapters))}
</script>
<script>
(function(){try{var t=localStorage.getItem('notiq-site-theme');if(t==='light'||t==='dark')document.documentElement.setAttribute('data-theme',t);}catch(e){}})();
</script>
<link rel="stylesheet" href="style.css">
<style>${CSS}</style>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>

<header class="site-head sealed-field">
  <div class="head-in">
    <a class="brand" href="./" aria-label="Notiq home"><img src="logo.png" alt="" width="28" height="28"><span>Notiq</span></a>
    <nav class="nav" aria-label="Primary">
      <a href="./#features">Features</a>
      <a href="./#vault">Vault</a>
      <a href="./#sync">Sync</a>
      <a href="./#autofill">Autofill</a>
      <a href="./#security">Security</a>
      <a href="guide.html" aria-current="page">Guide</a>
      <a href="./#download">Download</a>
      <a href="privacy.html">Privacy</a>
    </nav>
    <div class="head-actions">
      <a class="icon-link" href="https://github.com/trexolab-solution/notiq" aria-label="Notiq on GitHub">${HEAD_ICONS.gh}<span class="gh-label">GitHub</span></a>
      <button class="icon-btn theme-toggle" type="button" id="themeToggle" aria-label="Switch theme" title="Toggle theme">
        <svg class="i sun" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2m-7.07-17.07 1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg><svg class="i moon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>
      </button>
      <a class="btn btn-gold btn-sm head-dl" href="./#download">Download</a>
    </div>
  </div>
</header>

<main id="main">
  <div class="sealed-field doc-head-wrap">
    <div class="container doc-head">
      <h1>Get started with Notiq</h1>
      <p class="meta">${chapters.length} short chapters, a few steps each. The same guide is inside the app: Settings → General → Guide, or Ctrl+Shift+P → Open the Guide.</p>
    </div>
  </div>
  <div class="container guide">
    <nav aria-label="Chapters"><ul class="g-index">${index}</ul></nav>
${chapters.map(chapterHtml).join("\n")}
  </div>
</main>

<footer class="site-foot sealed-field">
  <div class="container foot-in">
    <a class="brand" href="./"><img src="logo.png" alt="" width="24" height="24"><span>Notiq</span></a>
    <nav aria-label="Footer">
      <a href="./">Home</a>
      <a href="privacy.html">Privacy policy</a>
      <a href="extension-privacy.html">Extension privacy policy</a>
      <a href="https://github.com/trexolab-solution/notiq">Source on GitHub</a>
      <a href="https://github.com/trexolab-solution/notiq/issues">Report an issue</a>
      <a href="https://github.com/trexolab-solution/notiq/blob/main/LICENSE">MIT license</a>
    </nav>
    <p class="foot-note">This site sets no cookies and loads nothing from third parties.</p>
  </div>
</footer>

<script>
(function(){var r=document.documentElement,b=document.getElementById('themeToggle');
function cur(){return r.getAttribute('data-theme')||(matchMedia('(prefers-color-scheme: light)').matches?'light':'dark');}
function sync(){b.setAttribute('aria-label',cur()==='dark'?'Switch to light theme':'Switch to dark theme');}
b.addEventListener('click',function(){var n=cur()==='dark'?'light':'dark';r.setAttribute('data-theme',n);try{localStorage.setItem('notiq-site-theme',n);}catch(e){}sync();});sync();})();
</script>
</body>
</html>
`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const html = await render();
  if (process.argv.includes("--check")) {
    let now = "";
    try { now = readFileSync(OUT, "utf8"); } catch { /* missing */ }
    if (now.replace(/\r\n/g, "\n") !== html) { console.error("docs/guide.html is out of date. Run: node scripts/build-guide.mjs"); process.exit(1); }
    console.log("docs/guide.html is up to date.");
  } else {
    writeFileSync(OUT, html);
    console.log(`Wrote docs/guide.html (${html.length} bytes).`);
  }
}
