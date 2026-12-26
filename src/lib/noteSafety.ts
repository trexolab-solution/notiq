// What a note's own HTML may do once drawn. A note can come from someone else (a shared entry, a downloaded file), so it
// must not restyle the app, hide text behind a Run button or draw a look-alike of the app's own screens.

export const SAFE_STYLE = ["color", "background-color", "text-align", "font-weight", "font-style", "text-decoration"];

/** The declarations of a style attribute that only change how text looks. */
export function safeStyle(css: string): string {
  const out: string[] = [];
  for (const part of css.split(";")) {
    const i = part.indexOf(":");
    const prop = part.slice(0, i).trim().toLowerCase(), value = part.slice(i + 1).trim();
    if (i > 0 && SAFE_STYLE.includes(prop) && /^[#\w\s.,%()-]+$/.test(value) && !/url|expression/i.test(value)) out.push(`${prop}: ${value}`);
  }
  return out.join("; ");
}

interface Node { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: Node[] }

const textOf = (n: Node): string => (n.type === "text" ? n.value ?? "" : n.tagName === "br" ? "\n" : (n.children ?? []).map(textOf).join(""));

/**
 * Rehype plugin, after the sanitiser and before highlighting and KaTeX (whose own markup needs its styles): cuts every
 * style down to `safeStyle`, and makes a code block plain text, so what Run and Copy take is what is on screen.
 */
export function rehypeNoteSafety() {
  return (tree: unknown) => {
    (function walk(node: Node, inPre: boolean) {
      if (typeof node.properties?.style === "string") {
        const css = safeStyle(node.properties.style);
        if (css) node.properties.style = css; else delete node.properties.style;
      }
      if (inPre && node.tagName === "code") {
        node.children = [{ type: "text", value: textOf(node) }];
        return;
      }
      node.children?.forEach((c) => walk(c, inPre || node.tagName === "pre"));
    })(tree as Node, false);
  };
}
