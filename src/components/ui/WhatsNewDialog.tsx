import { Fragment, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ArrowLeft, ArrowRight, BookOpen, ExternalLink, Sparkles } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Dialog, DialogButton, DialogFooter } from "./Dialog";
import { WhatsNewDemo } from "./WhatsNewDemos";
import { RELEASES_URL, WHATS_NEW_SLIDES, WHATS_NEW_VERSION, type WhatsNewSlide } from "../../config/whatsNew";
import { whatsNewDialog } from "../../lib/whatsNewDialog";
import { guideDialog } from "../../lib/guideDialog";
import { OPEN_SETTINGS_EVENT } from "../../lib/settingsEvents";

/** "What's New": the release as a few slides, each with a small animated picture. Opened by `whatsNewDialog.open()`. */
export function WhatsNewDialog({ slides = WHATS_NEW_SLIDES }: { slides?: WhatsNewSlide[] }) {
  const open = useSyncExternalStore(whatsNewDialog.subscribe, whatsNewDialog.isOpen, whatsNewDialog.isOpen);
  return open ? <Walk slides={slides} /> : null;
}

function Walk({ slides }: { slides: WhatsNewSlide[] }) {
  const [index, setIndex] = useState(0);
  const last = index === slides.length - 1;
  const endOfRelease = slides[index]?.group === "new" && slides[index + 1]?.group === "also";
  const slide = slides[index];
  const close = () => whatsNewDialog.close();
  const go = (to: number) => setIndex(Math.max(0, Math.min(slides.length - 1, to)));

  const active = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (document.activeElement?.closest(".wn-index")) active.current?.focus({ preventScroll: true });
    active.current?.scrollIntoView?.({ block: "nearest" });
  }, [index]);

  // Arrow keys move between slides (Escape and Tab are the dialog's own).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const target = e.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      const inIndex = document.activeElement?.closest(".wn-index");
      if (e.key === "ArrowRight" || (inIndex && e.key === "ArrowDown")) { e.preventDefault(); setIndex((i) => Math.min(slides.length - 1, i + 1)); }
      if (e.key === "ArrowLeft" || (inIndex && e.key === "ArrowUp")) { e.preventDefault(); setIndex((i) => Math.max(0, i - 1)); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [slides.length]);

  if (!slide) return null;

  const act = () => {
    if (!slide.action) return;
    close();
    window.dispatchEvent(new CustomEvent(OPEN_SETTINGS_EVENT, { detail: { section: slide.action.settings } }));
  };

  return (
    <Dialog title={`What's new in Notiq ${WHATS_NEW_VERSION}`} icon={<Sparkles size={16} />} size={864} className="intro-panel wn-panel"
            headerActions={<DialogButton variant="ghost" icon={<ExternalLink size={13} />} onClick={() => { void openUrl(RELEASES_URL).catch(() => {}); }}>Release notes</DialogButton>} onClose={close} closeOnBackdrop={false}
            onPrimary={() => (last ? close() : go(index + 1))} data-testid="whats-new">
      <div className="wn-body">
        <nav className="wn-index" aria-label="Release highlights and features">
          {slides.map((s, i) => (
            <Fragment key={s.id}>
              {slides[i - 1]?.group !== s.group && <h4>{s.group === "new" ? "In this release" : "Explore Notiq"}</h4>}
              <button type="button" className="wn-dot" ref={i === index ? active : undefined}
                      tabIndex={i === index ? 0 : -1}
                      aria-current={i === index ? "step" : undefined} onClick={() => go(i)}>
                <span>{String(i + 1).padStart(2, "0")}</span>{s.title}
              </button>
            </Fragment>
          ))}
        </nav>
        <select className="wn-picker" aria-label="Choose a feature" value={index} onChange={e => go(Number(e.target.value))}>
          {slides.map((s, i) => <option key={s.id} value={i}>{i + 1}. {s.title}</option>)}
        </select>
        <article key={slide.id} className="wn-text" aria-live="polite">
          <WhatsNewDemo id={slide.demo} />
          <p className="wn-badge" data-group={slide.group}>{slide.group === "new" ? `New in ${WHATS_NEW_VERSION}` : "Also in Notiq"}</p>
          <h3 className="wn-title">{slide.title}</h3>
          <p className="wn-copy">{slide.body}</p>
          {slide.action && (
            <button type="button" className="wn-link" onClick={act}>{slide.action.label}<ArrowRight size={12} aria-hidden /></button>
          )}
        </article>
      </div>
      <DialogFooter divided start={
        <DialogButton variant="ghost" icon={<BookOpen size={13} />} onClick={() => { close(); guideDialog.open(); }}>Open the Guide</DialogButton>
      }>
        <span className="wn-count">{index + 1} / {slides.length}</span>
        {index > 0 && <DialogButton icon={<ArrowLeft size={13} />} onClick={() => go(index - 1)}>Back</DialogButton>}
        {endOfRelease && <DialogButton onClick={close}>Done</DialogButton>}
        {last
          ? <DialogButton variant="primary" onClick={close}>Done</DialogButton>
          : <DialogButton variant="primary" onClick={() => go(index + 1)}>Next<ArrowRight size={13} aria-hidden style={{ marginLeft: 4 }} /></DialogButton>}
      </DialogFooter>
    </Dialog>
  );
}
