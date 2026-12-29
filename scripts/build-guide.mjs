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

export async function guideContent() {
  const { GUIDE_CHAPTERS: chapters } = await loadGuide();
  const index = chapters.map((c) => `<li><a href="#${c.id}">${esc(c.title)}</a></li>`).join("");
  const body = `<div class="sealed-field doc-head-wrap">
    <div class="container doc-head">
      <h1>Get started with Notiq</h1>
      <p class="meta">${chapters.length} short chapters, a few steps each. The same guide is inside the app: Settings → General → Guide, or Ctrl+Shift+P → Open the Guide.</p>
    </div>
  </div>
  <div class="container guide">
    <nav aria-label="Chapters"><ul class="g-index">${index}</ul></nav>
${chapters.map(chapterHtml).join("\n")}
  </div>`;
  return { body, schema: jsonLd(ld(chapters)) };
}

// Vite emits this shell with versioned asset URLs, navigation and footer.
// Updating chapters alone still works without the website dependencies.
export async function render() {
  const { body, schema } = await guideContent();
  const shell = readFileSync(join(root, "website", "guide-template.html"), "utf8").replace(/\r\n/g, "\n");
  if (!shell.includes("<!--guide-body-->") || !shell.includes("<!--guide-schema-->")) {
    throw new Error("Invalid guide shell. Rebuild the website first.");
  }
  return shell.replace("<!--guide-body-->", () => body).replace("<!--guide-schema-->", () => schema);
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
