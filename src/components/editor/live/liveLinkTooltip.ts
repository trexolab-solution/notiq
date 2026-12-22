import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import { EditorView, hoverTooltip, ViewPlugin } from "@codemirror/view";
import { openUrl } from "@tauri-apps/plugin-opener";
import { resolveNoteHref } from "../../../lib/resolveNote";
import { requestSshLink, sshLinkName } from "../../../lib/sshLinks";
import { isContentTab } from "../../../lib/tabKinds";
import { useAppStore } from "../../../store";
import { definitions } from "./liveDecorations";

/** The link at `pos` and the address it goes to, or null. */
export function linkAt(state: EditorState, pos: number, side: -1 | 1 = 1): { from: number; to: number; url: string } | null {
  for (let n: ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]> | null = syntaxTree(state).resolveInner(pos, side); n; n = n.parent) {
    if (n.name === "LinkReference") return null;
    if (n.name === "Image" || (n.name === "URL" && n.parent?.name === "Image")) continue;   // a linked image is its link
    if (n.name !== "Link" && n.name !== "Autolink" && !(n.name === "URL" && n.parent?.name !== "Link" && n.parent?.name !== "Autolink")) continue;
    const text = (a: number, b: number) => state.doc.sliceString(a, b);
    const url = n.name === "URL" ? n : n.getChild("URL");
    let address = url ? text(url.from, url.to) : "";
    if (!address) {
      // [text][label], [text][] or [text]: the address is on the definition line
      const label = n.getChild("LinkLabel");
      const marks = n.getChildren("LinkMark");
      const key = (label ? text(label.from + 1, label.to - 1) : "") || (marks.length >= 2 ? text(marks[0].to, marks[1].from) : "");
      address = definitions(state).refs.get(key.toLowerCase()) ?? "";
    }
    address = address.replace(/^<|>$/g, "");
    return address ? { from: n.from, to: n.to, url: address } : null;
  }
  return null;
}

/** Hovering a link shows where it goes, with a button to copy that. */
export const liveLinkTooltip = hoverTooltip((view, pos, side) => {
  const link = linkAt(view.state, pos, side);
  if (!link) return null;
  return {
    pos: link.from,
    end: link.to,
    above: true,
    create() {
      const dom = document.createElement("div");
      dom.className = "cm-live-linktip";
      const url = document.createElement("span");
      url.textContent = link.url;
      const copy = document.createElement("button");
      copy.type = "button";
      copy.textContent = "Copy";
      copy.addEventListener("mousedown", (e) => e.preventDefault());
      copy.addEventListener("click", () => {
        void navigator.clipboard.writeText(link.url).then(() => { copy.textContent = "Copied"; }, () => {});
      });
      dom.append(url, copy);
      return { dom };
    },
  };
});

/** Where a heading that `#slug` points at starts, or -1. */
export function headingPos(state: EditorState, slug: string): number {
  const norm = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").trim().replace(/\s/g, "-");
  for (let n = 1; n <= state.doc.lines; n++) {
    const line = state.doc.line(n);
    const h = /^#{1,6}\s+(.*)$/.exec(line.text);
    if (h && norm(h[1]) === slug.toLowerCase()) return line.from;
  }
  return -1;
}

/** Opens a link the way Preview does: web and mail outside, ssh in the terminal, notes in their tab. */
export function followLink(view: EditorView, href: string) {
  let url = href;
  try { url = decodeURIComponent(href); } catch { /* keep as written */ }
  const external = /^www\./i.test(url) ? `https://${href}` : /^[^\s/:@]+@[^\s/@]+\.[^\s/@]+$/.test(url) ? `mailto:${href}` : /^(https?|mailto):/i.test(url) ? href : "";
  if (external) { openUrl(external).catch(console.error); return; }
  const server = sshLinkName(url);
  if (server) { requestSshLink(server); return; }
  if (url.startsWith("#")) {
    const pos = headingPos(view.state, url.slice(1));
    if (pos >= 0) view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: "start" }) });
    return;
  }
  const { tabs, setActiveTab } = useAppStore.getState();
  const content = tabs.filter(isContentTab);
  const title = url.replace(/^note:\/\//i, "").toLowerCase();
  const tab = content.find((t) => t.title.toLowerCase() === title) ?? resolveNoteHref(url, content);
  if (tab) setActiveTab(tab.id);
}

/**
 * A click on a drawn link opens it. While the cursor is inside the link its source is showing, and a plain click
 * edits it as usual; Ctrl/Cmd+click opens either way.
 */
export const liveLinkClick = ViewPlugin.define((view) => {
  const handle = (e: MouseEvent) => {
    const target = e.target as Element;
    const anchor = target.closest("a");
    // An <a> in a drawn table or HTML block must never navigate the app window.
    if (anchor) e.preventDefault();
    const drawn = target.closest(".cm-live-link, .cm-live-wikilink, .cm-live-image");
    if ((!anchor && !drawn) || e.button !== 0 || target.closest("summary")) return;
    let href = anchor?.getAttribute("href") ?? "";
    if (!anchor) {
      const pos = view.posAtDOM(drawn!);
      const wiki = drawn!.classList.contains("cm-live-wikilink");
      const link = wiki ? null : linkAt(view.state, pos);
      if (link) {
        const editing = view.hasFocus && view.state.selection.ranges.some((r) => r.from <= link.to && r.to >= link.from);
        if (editing && !e.ctrlKey && !e.metaKey) return;
        href = link.url;
      } else if (wiki) href = `note://${drawn!.textContent ?? ""}`;
    }
    if (!href) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.type === "mousedown") followLink(view, href);
  };
  view.dom.addEventListener("mousedown", handle, true);
  view.dom.addEventListener("click", handle, true);
  return { destroy() { view.dom.removeEventListener("mousedown", handle, true); view.dom.removeEventListener("click", handle, true); } };
});
