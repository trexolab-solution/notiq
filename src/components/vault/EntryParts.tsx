import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { discardNewItem, isNewItem, newItemState, NEW_ITEM_DIALOG } from "../../lib/newItem";
import { CircleCheck, Eye, EyeOff, History, Pencil, TriangleAlert, X, type LucideIcon } from "lucide-react";
import { Button } from "../ui/Button";
import { Tooltip } from "../ui/Tooltip";
import { EntrySaveButton } from "./EntrySaveButton";
import { DockedPanel } from "./DockedPanel";
import { EntryContext, useEntryContext, useEntryReadOnly } from "./entryContext";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { useAppStore } from "../../store";
import { setEntryEditing, setEntrySection, useEntryEditing, useEntryUi } from "../../lib/entryUi";
import { setCodeDraft } from "../../lib/codeDrafts";
import { vaultErrorMessage, vaultReadFile } from "../../lib/vault";
import { toast } from "../../lib/toast";
import { HistoryPanel } from "./HistoryPanel";
import { SyncChangeBanner, type CompareRequest } from "./SyncChangeBanner";
import type { Tab } from "../../types";
import { clipboardClearLabel, getClipboardClearSeconds } from "../../lib/vaultPrefs";

/** Shared building blocks for the structured vault entry editors. */

function useLatestRef<T>(value: T) {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}

export const fieldLabel = "block text-xs mb-1 text-[var(--color-text-muted)]";
export const textArea = "w-full rounded-md px-2.5 py-2 text-sm bg-[var(--color-bg-tertiary)] border border-[var(--color-border)] outline-none focus:border-[var(--color-primary)] focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]/40";

/**
 * Lets the header's History button toggle the panel that `EntryLayout` renders beside the form, and
 * tells the sticky header whether the form has scrolled under it.
 */
const HistoryToggle = createContext<{
  open: boolean; toggle: () => void; scrolled: boolean;
  /** Opens History comparing the version a sync replaced with the current one. */
  compare: (c: CompareRequest) => void;
} | null>(null);

/**
 * Root of a structured entry editor: the form in its own scroll area on the left and, while open, the
 * History panel on the right (overlaying the form when the tab is too narrow for both).
 */
export function EntryLayout({ tab, children }: { tab: Tab; children: React.ReactNode }) {
  // Keyed by tab: an editor instance can be reused when switching between entries of the same kind.
  const [openFor, setOpenFor] = useState<string | null>(null);
  const open = openFor === tab.id && !!tab.filePath;
  const rootRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const el = rootRef.current;
    if (!open || !el) return;
    setWidth(el.clientWidth);
    const obs = new ResizeObserver(() => setWidth(el.clientWidth));
    obs.observe(el);
    return () => obs.disconnect();
  }, [open]);

  // "Show changes" from the sync banner: History in compare mode (for this tab only).
  const [compareReq, setCompareReq] = useState<{ tabId: string; req: CompareRequest } | null>(null);
  const comparing = open && compareReq?.tabId === tab.id ? compareReq.req : null;
  const toggle = () => { setCompareReq(null); setOpenFor((id) => (id === tab.id ? null : tab.id)); };
  const compare = (req: CompareRequest) => { setCompareReq({ tabId: tab.id, req }); setOpenFor(tab.id); };
  const close = () => { setOpenFor(null); setCompareReq(null); };
  const readOnly = !useEntryEditing(tab);

  return (
    <EntryContext.Provider value={{ tabId: tab.id, path: tab.filePath, readOnly }}>
    <HistoryToggle.Provider value={{ open, toggle, scrolled, compare }}>
      <div ref={rootRef} data-tour="editor" className="relative flex-1 min-h-0 flex bg-[var(--color-editor-bg)]">
        {/* `data-entry-drop`: the area files can be dropped on to attach them (AttachmentsPanel), and the
            positioned box its drop highlight is drawn over. */}
        {/* `data-entry-mode="view"` is also what styles the fields as values (styles/vault.css). */}
        <div data-entry-drop="" data-entry-mode={readOnly ? "view" : "edit"}
             className="relative flex-1 min-w-0 flex flex-col">
          {/* `@container`: the parts below size themselves by this area's width (it shrinks when History is open
              or the tab is narrow), not the window's. */}
          <div className="@container flex-1 min-h-0 overflow-y-auto"
               onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 0)}>{children}</div>
        </div>
        {open && (
          <HistoryPanel key={tab.filePath} tab={tab} containerWidth={width} onClose={close}
                        compare={comparing} onExitCompare={() => setCompareReq(null)} />
        )}
      </div>
    </HistoryToggle.Provider>
    </EntryContext.Provider>
  );
}

/** View mode: "Edit". Edit mode: "Cancel" (which asks before dropping unsaved changes) and "Save". */
function EntryModeButtons({ tab }: { tab: Tab }) {
  const editing = useEntryEditing(tab);
  const [confirming, setConfirming] = useState(false);

  /** Set while "Save / Discard" is asked about a new item. */
  const [askingNew, setAskingNew] = useState(false);

  const closeNew = async () => {
    setAskingNew(false);
    if (await discardNewItem(tab.id)) useAppStore.getState().removeTab(tab.id);
  };

  const cancel = async () => {
    const state = isNewItem(tab) ? await newItemState(tab.id) : "saved";
    if (state === "filled") setAskingNew(true);
    else if (state === "blank") await closeNew();
    else if (useAppStore.getState().tabs.find((t) => t.id === tab.id)?.isDirty ?? tab.isDirty) setConfirming(true);
    else setEntryEditing(tab.id, false);
  };

  const discard = async () => {
    setConfirming(false);
    if (!tab.filePath) return;
    try {
      const file = await vaultReadFile(tab.filePath);
      setCodeDraft(tab.id, "");
      useAppStore.getState().reloadTabFromDisk(tab.id, file.content);
      useAppStore.getState().markTabClean(tab.id);
      setEntryEditing(tab.id, false);
    } catch (e) {
      toast.error(`Couldn't discard the changes: ${vaultErrorMessage(e)}`);
    }
  };

  if (!editing) {
    return (
      <Tooltip content="Unlock this item's fields for changes">
        <Button size="sm" variant="primary" icon={<Pencil size={13} />} className="shrink-0"
                onClick={() => { useAppStore.getState().makeTabPermanent(tab.id); setEntryEditing(tab.id, true); }}>
          Edit
        </Button>
      </Tooltip>
    );
  }
  return (
    <>
      <Tooltip content={tab.newItem ? "Leave this new item" : tab.isDirty ? "Discard unsaved changes" : "Stop editing"}>
        <Button size="sm" icon={<X size={13} />} className="shrink-0" disabled={!tab.filePath}
                onClick={() => { void cancel(); }}>
          Cancel
        </Button>
      </Tooltip>
      <EntrySaveButton tab={tab} />
      {askingNew && (
        <ConfirmDialog {...NEW_ITEM_DIALOG}
          onConfirm={() => { setAskingNew(false); void useAppStore.getState().saveTabToFile(tab.id); }}
          onDiscard={() => { void closeNew(); }}
          onCancel={() => setAskingNew(false)}
        />
      )}
      {confirming && (
        <ConfirmDialog
          title="Discard changes?"
          message="The item goes back to its last saved version. Changes you haven't saved are lost."
          confirmLabel="Discard changes"
          cancelLabel="Keep editing"
          danger
          onConfirm={() => { void discard(); }}
          onCancel={() => setConfirming(false)}
        />
      )}
    </>
  );
}

/**
 * Editor title row: kind icon + name, and Save / History on the right. It sticks to the top of the
 * form's scroll area (the negative margins widen its background over the column padding), with a
 * divider once the form has scrolled under it.
 */
export function EntryHeader({ icon: Icon, title, tab, badge, picture }: {
  icon: LucideIcon;
  title: string;
  tab: Tab;
  /** A finished `data:` picture (a login's website icon) shown in place of the icon. */
  picture?: string;
  /** Small label after the title (e.g. the detected card network). */
  badge?: string | null;
}) {
  const history = useContext(HistoryToggle);
  const stuck = !!history?.scrolled;
  return (
    <>
      <div data-entry-header="" className={`sticky top-0 z-20 -mx-4 px-4 @md:-mx-6 @md:px-6 -my-2 py-2 flex items-center gap-2 bg-[var(--color-editor-bg)] border-b transition-colors motion-reduce:transition-none ${
        stuck ? "border-[var(--color-border)]" : "border-transparent"}`}>
        {picture
          ? <img src={picture} alt="" aria-hidden width={18} height={18} className="shrink-0 rounded-[3px]" />
          : <Icon size={18} className="shrink-0" style={{ color: "var(--color-primary)" }} />}
        <h1 className="min-w-0 truncate text-base font-semibold">{title}</h1>
        {badge && (
          <span className="shrink-0 text-[11px] px-1.5 py-0.5 rounded bg-[var(--color-bg-tertiary)] border border-[var(--color-border)] text-[var(--color-text-muted)]">
            {badge}
          </span>
        )}
        <div className="flex-1 min-w-0" />
        {tab.isDirty && (
          <span role="status" className="hidden @sm:inline-flex shrink-0 items-center h-6 px-2.5 rounded-full text-[11px] font-medium border border-[var(--color-warning)]/40 bg-[var(--color-warning)]/10 text-[var(--color-warning)]">
            Unsaved changes
          </span>
        )}
        <EntryModeButtons tab={tab} />
        <Tooltip content="Earlier saved versions of this entry">
          <Button size="sm" icon={<History size={13} />} disabled={!tab.filePath || !history}
                  aria-label="History" aria-pressed={history?.open ?? false} onClick={history?.toggle}
                  className="shrink-0 aria-pressed:bg-[var(--color-bg-tertiary)] aria-pressed:text-[var(--color-text)]">
            {/* Icon only when the form is narrow. */}
            <span className="hidden @sm:inline">History</span>
          </Button>
        </Tooltip>
      </div>
      <SyncChangeBanner path={tab.filePath} onShowChanges={history?.compare} />
    </>
  );
}

/**
 * Whether the element is at least `min` px wide, followed live (the History panel and the tab's size change it).
 * False until measured, so the narrow layout is the default.
 */
export function useWide(min: number): [React.RefObject<HTMLDivElement>, boolean] {
  const ref = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const read = () => setWide(el.clientWidth >= min);
    read();
    const obs = new ResizeObserver(read);
    obs.observe(el);
    return () => obs.disconnect();
  }, [min]);
  return [ref, wide];
}

/** Whether the element `ref` already points at is at least `min` px wide, followed live. */
function useIsAtLeast(ref: React.RefObject<HTMLElement>, min: number): boolean {
  const [is, setIs] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const read = () => setIs(el.clientWidth >= min);
    read();
    const obs = new ResizeObserver(read);
    obs.observe(el);
    return () => obs.disconnect();
  }, [ref, min]);
  return is;
}

/** The form column every structured editor uses: one rhythm (24px between sections) and one width. */
export const formColumn = "max-w-3xl mx-auto px-4 @md:px-6 py-6 @md:py-8 flex flex-col gap-6 text-[var(--color-text)]";

/** The bordered surface every section of an entry editor sits on. */
export const cardClass = "rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-secondary)]/25 p-4 @md:p-6";

/**
 * A section as a card: a heading, one muted line under it that says what the section is for (`hint`), and its
 * fields. `aside` sits beside the heading (buttons wrap under it when the form is narrow).
 */
export function Section({ title, hint, aside, children }: { title: string; hint?: React.ReactNode; aside?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className={`flex flex-col gap-4 ${cardClass}`}>
      <div className="flex flex-col gap-0.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
          <h2 className="flex-1 min-w-[8rem] text-sm font-semibold">{title}</h2>
          {aside}
        </div>
        {hint && <p className="text-xs text-[var(--color-text-muted)]">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

/** A badge for a card's heading row: whether the entry is ready to use, or what is still missing. */
export function StatusBadge({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  const Icon = ok ? CircleCheck : TriangleAlert;
  return (
    <div role="status" data-status={ok ? "ok" : "warn"}
         className={`inline-flex shrink-0 items-center gap-1.5 h-6 rounded-full border px-2.5 text-[11px] font-medium ${ok
           ? "border-[var(--color-success)]/30 bg-[var(--color-success)]/10 text-[var(--color-success)]"
           : "border-[var(--color-warning)]/40 bg-[var(--color-warning)]/10 text-[var(--color-warning)]"}`}>
      <Icon size={12} className="shrink-0" aria-hidden />
      <span className="whitespace-nowrap">{children}</span>
    </div>
  );
}

export interface NavItem { id: string; label: string; badge?: string | number }

/**
 * The section switcher: a vertical rail beside the form when it is wide, a scrolling tab bar above it when it is
 * narrow. Only the selected section is shown; the others stay mounted (hidden), so nothing is lost on a switch.
 */
export function SectionNav({ items, value, onChange, vertical, label = "Sections" }: {
  items: NavItem[]; value: string; onChange: (id: string) => void; vertical: boolean; label?: string;
}) {
  const ref = useRef<HTMLElement>(null);
  // Keep the existing scrollable tabs. Compare their content with the full row
  // so the overflow menu can disappear again when the pane grows.
  const [overflow, setOverflow] = useState(false);
  const [fade, setFade] = useState<{ start: boolean; end: boolean }>({ start: false, end: false });
  useEffect(() => {
    const el = ref.current;
    if (!el || vertical) return;
    const read = () => {
      setFade({ start: el.scrollLeft > 1, end: el.scrollWidth - el.scrollLeft - el.clientWidth > 1 });
      setOverflow(el.scrollWidth > (el.parentElement?.clientWidth ?? el.clientWidth) + 1);
    };
    read();
    el.addEventListener("scroll", read, { passive: true });
    const obs = typeof ResizeObserver !== "undefined" ? new ResizeObserver(read) : null;
    obs?.observe(el);
    for (const tab of el.children) obs?.observe(tab);
    return () => { el.removeEventListener("scroll", read); obs?.disconnect(); };
  }, [vertical, items.length]);
  useEffect(() => {
    if (vertical) return;
    ref.current?.querySelector<HTMLElement>("[aria-current]")?.scrollIntoView?.({ inline: "nearest", block: "nearest" });
  }, [value, vertical, overflow]);
  const mask = fade.start || fade.end
    ? `linear-gradient(to right, ${fade.start ? "transparent, #000 28px" : "#000, #000 0"}, ${fade.end ? "#000 calc(100% - 28px), transparent" : "#000 100%, #000"})`
    : undefined;
  const tabs = (
    <nav ref={ref} aria-label={label} data-section-nav={vertical ? "rail" : "tabs"}
         style={vertical || !mask ? undefined : { maskImage: mask, WebkitMaskImage: mask }}
         className={vertical ? "flex flex-col gap-0.5" : "flex flex-1 min-w-0 overflow-x-auto border-b border-[var(--color-border)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"}>
      {items.map((it) => {
        const on = it.id === value;
        return (
          <button key={it.id} type="button" aria-current={on ? "page" : undefined} onClick={() => onChange(it.id)}
                  className={`cursor-pointer whitespace-nowrap text-[13px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]/50 ${vertical
                    ? `flex items-center gap-2 text-left px-3 py-2 rounded-md ${on
                      ? "bg-[var(--color-bg-tertiary)] text-[var(--color-text)]"
                      : "text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-bg-tertiary)]/60"}`
                    : `shrink-0 px-3 py-2.5 border-b-2 -mb-px rounded-t ${on
                      ? "border-[var(--color-primary)] text-[var(--color-text)]"
                      : "border-transparent text-[var(--color-text-muted)] hover:text-[var(--color-text)]"}`}`}>
            {it.label}
            {!!it.badge && <span className={`text-[11px] font-normal text-[var(--color-text-muted)] ${vertical ? "ml-auto" : "ml-1"}`}>{it.badge}</span>}
          </button>
        );
      })}
    </nav>
  );
  if (vertical) return tabs;
  return (
    <div className="flex items-center gap-2 min-w-0">
      {tabs}
      {overflow && (
        <label className="entry-section-menu">
          All sections &#9662;
          <select aria-label="All sections" value={value} onChange={(e) => onChange(e.target.value)}>
            {items.map((it) => <option key={it.id} value={it.id}>{it.label}</option>)}
          </select>
        </label>
      )}
    </div>
  );
}

const SHOW_PANEL = "sectioned-form:show";

/**
 * Makes sure the section holding the element with this id is the one shown, so it can be scrolled to and focused
 * (a field in a hidden section can't take focus). Returns the element, or null when there is none.
 */
export function revealField(id: string): HTMLElement | null {
  const el = document.getElementById(id);
  const panel = el?.closest<HTMLElement>("[data-panel]");
  if (el && panel?.hidden) panel.dispatchEvent(new CustomEvent(SHOW_PANEL, { bubbles: true, detail: panel.dataset.panel }));
  return el;
}

export interface FormPanel extends NavItem {
  /** The section's content: one or more `Section` cards. */
  content: React.ReactNode;
  /**
   * While the form has its column on the right, this panel leaves the sections and stays there, in view beside
   * whichever section is open. Narrower (one column, sections as tabs), it is a section like the others.
   */
  dock?: boolean;
}

/** From this width the column on the right (with a docked panel in it) gets its full width. */
export const DOCK_WIDTH = 1100;

/**
 * The frame of a structured entry editor that is split into sections: one section is shown at a time, picked from
 * a rail beside the form when it is wide and from a tab bar above it when it is not. Every section stays mounted
 * (hidden) while another is shown, so drafts, reveals and drops are not lost on a switch.
 *
 * `side` is a short summary or action box (e.g. an SSH command): a sticky column on the right when wide, a bar
 * pinned to the bottom when narrow.
 */
export function SectionedForm({ header, panels, side, footer }: {
  header: React.ReactNode;
  panels: FormPanel[];
  side?: (wide: boolean) => React.ReactNode;
  footer?: React.ReactNode;
}) {
  const [shellRef, wide] = useWide(900);
  const docked = panels.find((p) => p.dock);
  // The docked panel sits in the right column whenever there is one: hiding it among the sections as soon as the
  // window narrowed a little made it look gone. The column is narrower until there is room for its full width.
  const spacious = useIsAtLeast(shellRef, DOCK_WIDTH);
  const roomy = wide && !!docked;
  /** Where the docked panel goes now: the column on the right, or its place among the sections. */
  const [sideSlot, setSideSlot] = useState<HTMLElement | null>(null);
  const [sectionSlot, setSectionSlot] = useState<HTMLElement | null>(null);
  const sections = roomy ? panels.filter((p) => !p.dock) : panels;
  // Inside an entry the shown section is remembered, so it is still there after a visit to another tab.
  const entry = useEntryContext();
  const [local, setLocal] = useState(panels[0]?.id ?? "");
  const remembered = useEntryUi((s) => (entry ? s.sections[entry.tabId] ?? (entry.path ? s.sections[entry.path] : undefined) : undefined));
  const picked = entry ? remembered ?? panels[0]?.id ?? "" : local;
  const entryRef = useLatestRef(entry);
  const setPicked = useCallback((id: string) => {
    const e = entryRef.current;
    if (e) setEntrySection(e.tabId, e.path, id); else setLocal(id);
  }, [entryRef]);
  // A section that went away (the list changes with the entry's kind) falls back to the first one.
  const current = sections.some((p) => p.id === picked) ? picked : sections[0]?.id ?? "";
  useEffect(() => {
    const el = shellRef.current;
    if (!el) return;
    const on = (e: Event) => { const id = (e as CustomEvent<string>).detail; if (id) setPicked(id); };
    el.addEventListener(SHOW_PANEL, on);
    return () => el.removeEventListener(SHOW_PANEL, on);
  }, [shellRef, setPicked]);
  const nav = sections.map(({ id, label, badge }) => ({ id, label, badge }));
  const sideBox = side?.(wide) ?? null;
  return (
    <div ref={shellRef} className="min-h-full">
      <div className={wide ? `${roomy && spacious ? "max-w-[96rem]" : "max-w-6xl"} mx-auto px-6 py-8 flex flex-col gap-6 text-[var(--color-text)]` : `${formColumn} min-h-full`}>
        {header}
        {!wide && <SectionNav items={nav} value={current} onChange={setPicked} vertical={false} />}
        <div className={wide ? `flex items-start ${roomy ? "gap-6" : "gap-8"}` : "contents"}>
          {wide && (
            <div className="sticky top-16 w-44 shrink-0">
              <SectionNav items={nav} value={current} onChange={setPicked} vertical />
            </div>
          )}
          <div className={wide ? "flex-1 min-w-0 max-w-2xl flex flex-col gap-6" : "contents"}>
            {panels.map((p) => (p.dock ? (
              roomy ? null : <div key={p.id} ref={setSectionSlot} data-panel={p.id} hidden={p.id !== current} />
            ) : (
              <div key={p.id} data-panel={p.id} hidden={p.id !== current}><div className="flex flex-col gap-6">{p.content}</div></div>
            )))}
            {footer}
          </div>
          {roomy ? (
            // Scrolls on its own when it is taller than the window, so it stays beside the form.
            <aside aria-label="Summary" className={`sticky top-16 ${spacious ? "w-[24rem]" : "w-72"} shrink-0 flex flex-col gap-4 max-h-[calc(100vh-6rem)] overflow-y-auto`}>
              {sideBox}
              <div ref={setSideSlot} data-dock="" />
            </aside>
          ) : wide && sideBox && <aside aria-label="Summary" className="sticky top-16 w-72 shrink-0 flex flex-col gap-4">{sideBox}</aside>}
        </div>
        {!wide && sideBox && (
          <div data-form-bar="" className="sticky bottom-0 z-10 mt-auto -mx-4 @md:-mx-6 -mb-6 @md:-mb-8 px-4 @md:px-6 py-2.5 bg-[var(--color-editor-bg)] border-t border-[var(--color-border)]">
            {sideBox}
          </div>
        )}
        {docked && (
          <DockedPanel key={docked.id} slot={roomy ? sideSlot : sectionSlot} place={roomy ? "side" : "section"}>{docked.content}</DockedPanel>
        )}
      </div>
    </div>
  );
}

/** A row of mutually exclusive choices that reads as one control (Password / SSH key / Both). */
export function Segmented<T extends string>({ options, value, onChange, label }: {
  options: { value: T; label: string }[]; value: T; onChange: (v: T) => void; label: string;
}) {
  return (
    <div role="group" aria-label={label} className="flex gap-1 p-1 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-tertiary)]/60">
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)}
                className={`flex-1 min-h-8 px-2 rounded-md text-[13px] font-medium cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]/50 border ${o.value === value
                  ? "bg-[var(--color-bg)] text-[var(--color-text)] border-[var(--color-border)]"
                  : "text-[var(--color-text-muted)] hover:text-[var(--color-text)] border-transparent"}`}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** A group inside a section (e.g. "Password" and "Private key" under Sign in): a small title and its fields. */
export function SubGroup({ title, hint, children }: { title: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-3 border-t border-[var(--color-border)] pt-5">
      <div className="flex flex-col gap-0.5">
        <h3 className="text-sm font-semibold">{title}</h3>
        {hint && <p className="text-xs text-[var(--color-text-muted)]">{hint}</p>}
      </div>
      {children}
    </div>
  );
}

/**
 * An input (or textarea) with its icon actions (copy, show / hide, …) inside its right edge, so the field uses the
 * whole row and no empty slot is left beside it. The input keeps clear of the actions by their measured width.
 * `top` pins the actions to the top corner, for a textarea.
 */
export function InputWithActions({ actions, top, children }: { actions?: React.ReactNode; top?: boolean; children: React.ReactNode }) {
  const actionsRef = useRef<HTMLDivElement>(null);
  const [pad, setPad] = useState(0);
  const has = !!actions;
  useLayoutEffect(() => {
    const el = actionsRef.current;
    if (!has || !el) { setPad(0); return; }
    const read = () => setPad(el.offsetWidth + 8);
    read();
    if (typeof ResizeObserver === "undefined") return;
    const obs = new ResizeObserver(read);
    obs.observe(el);
    return () => obs.disconnect();
  }, [has]);
  return (
    <div className="relative min-w-0" style={has ? ({ "--act-w": `${pad}px` } as React.CSSProperties) : undefined}>
      <div className={has ? "[&>input]:pr-[var(--act-w)] [&>textarea]:pr-[var(--act-w)]" : undefined}>{children}</div>
      {has && (
        <div ref={actionsRef} data-input-actions=""
             className={`absolute right-1 flex items-center gap-0.5 ${top ? "top-1" : "top-1/2 -translate-y-1/2"} [&_button:hover:not(:disabled)]:bg-[var(--color-bg-secondary)] [&_button:hover:not(:disabled)]:text-[var(--color-text)]`}>
          {actions}
        </div>
      )}
    </div>
  );
}

/**
 * One labelled field, its actions inside the input's right edge. `hint` follows the label in muted text
 * ("· optional").
 */
export function FieldRow({ htmlFor, text, hint, children, actions, help, error, hideLabel }: {
  htmlFor: string; text: string; hint?: string; children: React.ReactNode; actions?: React.ReactNode;
  /** The group heading already names the field: keep the label for screen readers only. */
  hideLabel?: boolean;
  /** Muted line under the input. */
  help?: React.ReactNode;
  /** Replaces `help` (red). */
  error?: string | null;
}) {
  return (
    <div>
      <label className={hideLabel ? "sr-only" : fieldLabel} htmlFor={htmlFor}>
        {text}{hint && <span className="ml-1.5 opacity-70">{hint}</span>}
      </label>
      <InputWithActions actions={actions}>{children}</InputWithActions>
      {error ? <p className="text-xs mt-1 text-[var(--color-danger)]" role="alert">{error}</p>
        : help ? <p className="text-xs mt-1 text-[var(--color-text-muted)]">{help}</p> : null}
    </div>
  );
}

export function RevealButton({ shown, onToggle, name }: { shown: boolean; onToggle: () => void; name: string }) {
  return (
    <Tooltip content={shown ? `Hide ${name}` : `Show ${name}`}>
      <Button size="sm" aria-label={shown ? `Hide ${name}` : `Show ${name}`} aria-pressed={shown}
              className="!p-0 h-7 w-7 justify-center shrink-0 aria-pressed:text-[var(--color-primary)]"
              icon={shown ? <EyeOff size={13} /> : <Eye size={13} />} onClick={onToggle} />
    </Tooltip>
  );
}

/** The clipboard half of the save hint, from Settings → Vault → "Clear copied secrets after". */
export const clearHint = (secs: number) =>
  secs > 0 ? `Copied values are cleared from the clipboard after ${clipboardClearLabel(secs)}.` : "Copied values stay on the clipboard.";

export function SaveHint() {
  const readOnly = useEntryReadOnly();
  return (
    <p className="text-xs text-[var(--color-text-muted)]">
      {readOnly ? "You are viewing this item. Press Edit to change it." : "Changes are stored in the vault when you press Save (Ctrl+S), and the item takes this Name."} {clearHint(getClipboardClearSeconds())}
    </p>
  );
}
