import { SearchQuery, closeSearchPanel, findNext, findPrevious, getSearchQuery, openSearchPanel, replaceAll, replaceNext, search, setSearchQuery } from "@codemirror/search";
import { EditorView, ViewPlugin, runScopeHandlers, type Panel, type ViewUpdate } from "@codemirror/view";

const MAX_COUNT = 1000;

/** "3 of 12" for the current query: which match the selection is on, out of how many. */
export function matchCount(view: Pick<EditorView, "state">): string {
  const query = getSearchQuery(view.state);
  if (!query.search) return "";
  if (!query.valid) return "Invalid";
  const { from, to } = view.state.selection.main;
  let total = 0, current = 0;
  const cursor = query.getCursor(view.state);
  for (let m = cursor.next(); !m.done && total < MAX_COUNT; m = cursor.next()) {
    total++;
    if (m.value.from === from && m.value.to === to) current = total;
  }
  if (!total) return "No results";
  return `${current || "?"} of ${total}${total === MAX_COUNT ? "+" : ""}`;
}

const svg = (path: string) => `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
const ICONS = {
  chevron: svg('<path d="m6 4 4 4-4 4"/>'),
  previous: svg('<path d="M8 13V3M4 7l4-4 4 4"/>'),
  next: svg('<path d="M8 3v10M4 9l4 4 4-4"/>'),
  close: svg('<path d="m4 4 8 8M12 4l-8 8"/>'),
  replace: svg('<path d="M3 3.5h5a2 2 0 0 1 2 2V8M8 6.5 10 8.5l2-2"/><rect x="2.5" y="10" width="4.5" height="4" rx=".8"/>'),
  replaceAll: svg('<path d="M3 3.5h6a2 2 0 0 1 2 2V8M9 6.500 11 8.500l2-2"/><rect x="2" y="10" width="4.500" height="4" rx=".8"/><rect x="8.500" y="10" width="4.500" height="4" rx=".8"/>'),
};

/** An icon (or a short glyph for the match toggles) as a button. */
function button(label: string, title: string, onClick: () => void) {
  const b = document.createElement("button");
  b.type = "button";
  b.innerHTML = label;
  b.title = title;
  b.setAttribute("aria-label", title);
  b.addEventListener("mousedown", (e) => e.preventDefault());   // the input keeps the focus
  b.addEventListener("click", onClick);
  return b;
}

/** Find and replace as in VS Code: a small box at the top right, the replace row behind a chevron. */
class FindPanel implements Panel {
  dom = document.createElement("div");
  top = true;
  private find = document.createElement("input");
  private replace = document.createElement("input");
  private count = document.createElement("span");
  private replaceRow = document.createElement("div");
  private chevron: HTMLButtonElement;
  private toggles: { key: "caseSensitive" | "wholeWord" | "regexp"; el: HTMLButtonElement }[] = [];

  constructor(private view: EditorView) {
    const query = getSearchQuery(view.state);
    this.dom.className = "cm-live-find";
    this.find.value = query.search;
    this.replace.value = query.replace;
    this.find.placeholder = "Find";
    this.find.setAttribute("aria-label", "Find");
    this.find.setAttribute("main-field", "true");   // openSearchPanel focuses this one
    this.replace.placeholder = "Replace";
    this.replace.setAttribute("aria-label", "Replace");
    this.count.className = "cm-live-find-count";
    this.chevron = button(ICONS.chevron, "Toggle replace (Ctrl+H)", () => this.showReplace(this.replaceRow.hidden));
    this.chevron.className = "cm-live-find-chevron";

    const toggle = (key: FindPanel["toggles"][number]["key"], label: string, title: string) => {
      const el = button(label, title, () => { el.setAttribute("aria-pressed", String(el.getAttribute("aria-pressed") !== "true")); this.commit(); });
      el.className = "cm-live-find-toggle";
      el.setAttribute("aria-pressed", String(query[key]));
      this.toggles.push({ key, el });
      return el;
    };
    const box = (input: HTMLInputElement, ...extra: HTMLElement[]) => {
      const el = document.createElement("div");
      el.className = "cm-live-find-box";
      el.append(input, ...extra);
      return el;
    };
    const findRow = document.createElement("div");
    findRow.append(
      box(
        this.find,
        toggle("caseSensitive", "Aa", "Match case (Alt+C)"), toggle("wholeWord", "<u>ab</u>", "Whole word (Alt+W)"), toggle("regexp", ".*", "Regular expression (Alt+R)"),
      ),
      this.count,
      button(ICONS.previous, "Previous match (Shift+Enter)", () => this.step(findPrevious)),
      button(ICONS.next, "Next match (Enter)", () => this.step(findNext)),
      button(ICONS.close, "Close (Escape)", () => { closeSearchPanel(view); view.focus(); }),
    );
    this.replaceRow.append(
      box(this.replace),
      button(ICONS.replace, "Replace (Enter)", () => this.step(replaceNext)),
      button(ICONS.replaceAll, "Replace all (Ctrl+Alt+Enter)", () => this.step(replaceAll)),
    );
    this.replaceRow.hidden = true;
    const rows = document.createElement("div");
    rows.className = "cm-live-find-rows";
    rows.append(findRow, this.replaceRow);
    this.dom.append(this.chevron, rows);

    this.find.addEventListener("input", () => { this.commit(); this.showFirst(); });
    this.replace.addEventListener("input", () => this.commit());
    this.dom.addEventListener("keydown", (e) => this.keydown(e));
  }

  showReplace(show: boolean) {
    this.replaceRow.hidden = !show;
    this.chevron.classList.toggle("open", show);
    if (show) this.replace.focus(); else this.find.focus();
  }

  private commit() {
    const on = (key: string) => this.toggles.find((t) => t.key === key)!.el.getAttribute("aria-pressed") === "true";
    const query = new SearchQuery({ search: this.find.value, replace: this.replace.value, caseSensitive: on("caseSensitive"), wholeWord: on("wholeWord"), regexp: on("regexp") });
    if (!query.eq(getSearchQuery(this.view.state))) this.view.dispatch({ effects: setSearchQuery.of(query) });
  }

  /** While typing, go to the first match at or after where the search started. */
  private showFirst() {
    const query = getSearchQuery(this.view.state);
    if (!query.search || !query.valid) return;
    const at = this.view.state.selection.main.from;
    const after = query.getCursor(this.view.state, at).next();
    const match = after.done ? query.getCursor(this.view.state).next() : after;
    if (!match.done) this.view.dispatch({ selection: { anchor: match.value.from, head: match.value.to }, effects: EditorView.scrollIntoView(match.value.from, { y: "center" }) });
  }

  private step(command: (view: EditorView) => boolean) {
    this.commit();
    command(this.view);
  }

  private keydown(e: KeyboardEvent) {
    const alt = e.altKey && !e.ctrlKey ? { KeyC: "caseSensitive", KeyW: "wholeWord", KeyR: "regexp" }[e.code] : undefined;
    if (alt) { e.preventDefault(); this.toggles.find((t) => t.key === alt)!.el.click(); return; }
    if (e.key === "Enter") {
      e.preventDefault();
      if (e.target === this.replace) this.step(e.ctrlKey && e.altKey ? replaceAll : replaceNext);
      else this.step(e.shiftKey ? findPrevious : findNext);
      return;
    }
    // Escape, F3, Ctrl+F … come from the search keymap.
    if (runScopeHandlers(this.view, e, "search-panel")) e.preventDefault();
  }

  mount() { this.find.focus(); this.find.select(); this.showCount(this.view); }

  update(u: ViewUpdate) {
    const query = getSearchQuery(u.state);
    if (!query.eq(getSearchQuery(u.startState))) {
      if (this.find.value !== query.search) this.find.value = query.search;
      this.showCount(u.view);
    } else if (u.docChanged || u.selectionSet) this.showCount(u.view);
  }

  /** The count keeps its place, so the buttons never move; red when the text is not there. */
  private showCount(view: EditorView) {
    const text = matchCount(view);
    this.count.textContent = text || "No results";
    this.dom.classList.toggle("none", text === "No results" || text === "Invalid");
  }
}

const panels = new WeakMap<EditorView, FindPanel>();

export function openFind(view: EditorView, replace: boolean) {
  openSearchPanel(view);
  const panel = panels.get(view);
  if (panel) { panel.showReplace(replace); if (!replace) { const input = panel.dom.querySelector("input")!; input.focus(); input.select(); } }
  return true;
}

/**
 * Ctrl+F and Ctrl+H open this panel even when the focus is not in the text (after clicking an image or a table),
 * where the webview would otherwise open its own find bar. Other text fields keep their keys.
 */
const findKeys = ViewPlugin.define((view) => {
  const onKey = (e: KeyboardEvent) => {
    const key = e.key.toLowerCase();
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || (key !== "f" && key !== "h")) return;
    const target = e.target as HTMLElement;
    const elsewhere = !view.dom.contains(target) && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
    if (elsewhere || !view.dom.isConnected) return;
    e.preventDefault();
    e.stopPropagation();
    openFind(view, key === "h");
  };
  window.addEventListener("keydown", onKey, true);
  return { destroy() { window.removeEventListener("keydown", onKey, true); } };
});

export const liveSearch = [
  search({ top: true, createPanel: (view) => { const p = new FindPanel(view); panels.set(view, p); return p; } }),
  findKeys,
];
