import { readFileSync } from "node:fs";
export function checkHighlights(version) {
  const source = readFileSync(new URL("../src/config/whatsNew.ts", import.meta.url), "utf8");
  const entries = source.split("export const WHATS_NEW_SLIDES")[1]?.split('group: "also"')[0] ?? "";
  const slides = [
    ...entries.matchAll(
      /id: "([^"]+)",\s*group: "new",\s*demo: "([^"]+)",\s*title: "([^"]+)",\s*body: "([^"]+)"/g,
    ),
  ];
  if (
    !source.includes(`SLIDES_FOR = "${version}"`) ||
    slides.length < 3 ||
    slides.length > 5 ||
    new Set(slides.map((s) => s[2])).size !== slides.length ||
    slides.some(
      ([, id, , title, body]) =>
        !id.startsWith(version + "-") || title.length < 6 || body.length < 30 || /TODO|lorem/i.test(body),
    )
  ) {
    throw Error(
      `Update src/config/whatsNew.ts for ${version} with 3–5 versioned slides and distinct demos before releasing.`,
    );
  }
}
