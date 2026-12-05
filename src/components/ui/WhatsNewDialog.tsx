import { useEffect, useState, useSyncExternalStore } from "react";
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
  const slide = slides[index];
  const close = () => whatsNewDialog.close();
  const go = (to: number) => setIndex(Math.max(0, Math.min(slides.length - 1, to)));

  // Arrow keys move between slides (Escape and Tab are the dialog's own).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const target = e.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if (e.key === "ArrowRight") { e.preventDefault(); setIndex((i) => Math.min(slides.length - 1, i + 1)); }
      if (e.key === "ArrowLeft") { e.preventDefault(); setIndex((i) => Math.max(0, i - 1)); }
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
    <Dialog title={`What's new in Notiq ${WHATS_NEW_VERSION}`} icon={<Sparkles size={16} />} size={580} onClose={close} closeOnBackdrop={false}
            onPrimary={() => (last ? close() : go(index + 1))} data-testid="whats-new">
      <div className="wn-body">
        {/* Keyed: each slide's picture starts from its first step. */}
        <WhatsNewDemo key={slide.id} id={slide.demo} />
        <div className="wn-text" key={`${slide.id}-text`} aria-live="polite">
          <p className="wn-badge" data-group={slide.group}>{slide.group === "new" ? `New in ${WHATS_NEW_VERSION}` : "Also in Notiq"}</p>
          <h3 className="wn-title">{slide.title}</h3>
          <p className="wn-copy">{slide.body}</p>
          {slide.action && (
            <button type="button" className="wn-link" onClick={act}>{slide.action.label}<ArrowRight size={12} aria-hidden /></button>
          )}
        </div>
      </div>
      <DialogFooter
        divided
        start={
          <div className="wn-dots" role="group" aria-label={`Slide ${index + 1} of ${slides.length}`}>
            {slides.map((s, i) => (
              <button key={s.id} type="button" className="wn-dot" data-active={i === index ? "" : undefined}
                      aria-label={`Go to slide ${i + 1}: ${s.title}`} aria-current={i === index ? "step" : undefined} onClick={() => go(i)} />
            ))}
          </div>
        }
      >
        {last && (
          <DialogButton icon={<BookOpen size={13} />} onClick={() => { close(); guideDialog.open(); }}>Open the Guide</DialogButton>
        )}
        {last && (
          <DialogButton icon={<ExternalLink size={13} />} onClick={() => { void openUrl(RELEASES_URL).catch(() => {}); }}>Release notes</DialogButton>
        )}
        {index > 0 && <DialogButton icon={<ArrowLeft size={13} />} onClick={() => go(index - 1)}>Back</DialogButton>}
        {last
          ? <DialogButton variant="primary" onClick={close}>Done</DialogButton>
          : <DialogButton variant="primary" onClick={() => go(index + 1)}>Next<ArrowRight size={13} aria-hidden style={{ marginLeft: 4 }} /></DialogButton>}
      </DialogFooter>
    </Dialog>
  );
}
