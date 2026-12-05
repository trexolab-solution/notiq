import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  ArrowLeft, ArrowLeftRight, ArrowRight, BookOpen, Check, ChevronRight, Cloud, ExternalLink, FolderOpen, Globe, Lock,
  PenLine, Play, Puzzle, Server, ShieldCheck, Smartphone, Sparkles, SquareTerminal, TriangleAlert, Wifi,
} from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Dialog, DialogButton, DialogFooter } from "./Dialog";
import { GuideMap } from "./GuideMap";
import { QrCode } from "./QrCode";
import { GUIDE_CHAPTERS, GUIDE_GROUPS, GUIDE_LINKS, type GuideAction, type GuideChapter, type GuideIcon } from "../../config/guide";
import { guideDialog } from "../../lib/guideDialog";
import { guideDone, markGuideDone } from "../../lib/guideProgress";
import { requestOpenSettings } from "../../lib/settingsEvents";

const ICONS: Record<GuideIcon, (size: number) => React.ReactNode> = {
  pencil: (n) => <PenLine size={n} />, vault: (n) => <Lock size={n} />, cloud: (n) => <Cloud size={n} />, phone: (n) => <Smartphone size={n} />,
  server: (n) => <Server size={n} />, files: (n) => <FolderOpen size={n} />, terminal: (n) => <SquareTerminal size={n} />,
  tunnel: (n) => <ArrowLeftRight size={n} />, puzzle: (n) => <Puzzle size={n} />, wifi: (n) => <Wifi size={n} />,
  sparkles: (n) => <Sparkles size={n} />, shield: (n) => <ShieldCheck size={n} />,
};

/** The last part of a path like "Title bar → cloud button", for the label on the picture. Nothing for "Anywhere". */
export function captionOf(where: string): string | undefined {
  const last = where.split("→").pop()?.trim();
  return !last || /^anywhere$/i.test(last) ? undefined : last;
}

/** The Guide: pick a chapter, then go through a few steps, each lit on a picture of the app. Opened by `guideDialog.open()`. */
export function GuideDialog({ chapters = GUIDE_CHAPTERS }: { chapters?: GuideChapter[] }) {
  const open = useSyncExternalStore(guideDialog.subscribe, guideDialog.isOpen, guideDialog.isOpen);
  return open ? <Guide chapters={chapters} /> : null;
}

function Guide({ chapters }: { chapters: GuideChapter[] }) {
  // null: the list of chapters. A number: that chapter.
  const [ci, setCi] = useState<number | null>(() => {
    const i = chapters.findIndex((c) => c.id === guideDialog.chapter());
    return i >= 0 ? i : null;
  });
  const [done, setDone] = useState(guideDone);
  const close = () => guideDialog.close();

  // Stable, and a no-op for a chapter already ticked, so the last step's effect runs once.
  const finish = useCallback((id: string) => {
    markGuideDone(id);
    setDone((d) => (d.has(id) ? d : new Set(d).add(id)));
  }, []);

  return (
    <Dialog title="Guide" icon={<BookOpen size={16} />} size={940} onClose={close} closeOnBackdrop={false} data-testid="guide">
      {ci === null
        ? <Hub chapters={chapters} done={done} onOpen={setCi} />
        : <Chapter key={chapters[ci].id} chapters={chapters} index={ci} onFinish={finish} onOpen={setCi} onBack={() => setCi(null)} />}
      <DialogFooter
        divided
        start={ci === null ? <span className="gd-count">{done.size} of {chapters.length} chapters done</span> : undefined}
      >
        <DialogButton icon={<Globe size={13} />} onClick={() => { void openUrl(GUIDE_LINKS.site + "guide.html").catch(() => {}); }}>Guide on the website</DialogButton>
        <DialogButton variant="primary" onClick={close}>Close</DialogButton>
      </DialogFooter>
    </Dialog>
  );
}

/* ── The list of chapters ──────────────────────────────────────────────────── */

function Hub({ chapters, done, onOpen }: { chapters: GuideChapter[]; done: Set<string>; onOpen: (i: number) => void }) {
  const firstOpen = chapters.findIndex((c) => !done.has(c.id));
  const next = Math.max(0, firstOpen);
  const count = chapters.filter((c) => done.has(c.id)).length;
  const pct = chapters.length ? count / chapters.length : 0;
  const R = 15, C = 2 * Math.PI * R;
  return (
    <div className="gd-hub">
      <header className="gd-hero">
        <div className="gd-hero-text">
          <h3>Get started with Notiq</h3>
          <p>Pick what you want to do. Each chapter takes about a minute, and shows where to look in the app.</p>
        </div>
        <div className="gd-hero-side">
          <span className="gd-ring-wrap" role="img" aria-label={`${count} of ${chapters.length} chapters done`}>
            <svg width="38" height="38" viewBox="0 0 38 38" aria-hidden>
              <circle cx="19" cy="19" r={R} className="gd-ring-bg" />
              <circle cx="19" cy="19" r={R} className="gd-ring-fg" strokeDasharray={C} strokeDashoffset={C * (1 - pct)} transform="rotate(-90 19 19)" />
            </svg>
            <b>{count}/{chapters.length}</b>
          </span>
          <DialogButton variant="primary" icon={<Play size={12} />} onClick={() => onOpen(next)}>
            {count === 0 ? "Start" : firstOpen < 0 ? "Replay" : "Continue"}: {chapters[next].title}
          </DialogButton>
        </div>
      </header>
      <div className="gd-groups">
        {GUIDE_GROUPS.map((g) => {
          const items = chapters.map((c, i) => ({ c, i })).filter(({ c }) => c.group === g.id);
          if (!items.length) return null;
          return (
            <section key={g.id} className="gd-group" aria-label={g.title}>
              <h4>{g.title}<span>{g.blurb}</span></h4>
              <ul>
                {items.map(({ c, i }) => (
                  <li key={c.id}>
                    <button type="button" className="gd-card" onClick={() => onOpen(i)} data-done={done.has(c.id) ? "" : undefined}>
                      <span className="gd-tile" aria-hidden>{ICONS[c.icon](16)}</span>
                      <span className="gd-card-text"><b>{c.title}</b><em>{c.tagline}</em></span>
                      <span className="gd-card-meta">
                        {done.has(c.id) ? <span className="gd-tick" aria-label="Done"><Check size={11} /></span> : <span>{c.steps.length} steps</span>}
                        <ChevronRight size={14} aria-hidden />
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}

/* ── One chapter ───────────────────────────────────────────────────────────── */

function Chapter({ chapters, index, onFinish, onOpen, onBack }: {
  chapters: GuideChapter[]; index: number; onFinish: (id: string) => void; onOpen: (i: number) => void; onBack: () => void;
}) {
  const chapter = chapters[index];
  const [si, setSi] = useState(0);
  const step = chapter.steps[si];
  const last = si === chapter.steps.length - 1;
  const go = (to: number) => setSi(Math.max(0, Math.min(chapter.steps.length - 1, to)));
  const caption = useMemo(() => captionOf(step.where), [step.where]);

  // Reaching the last step counts as having been through the chapter.
  useEffect(() => { if (last) onFinish(chapter.id); }, [last, chapter.id, onFinish]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const target = e.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if (e.key === "ArrowRight" || e.key === "ArrowDown") { e.preventDefault(); setSi((i) => Math.min(chapter.steps.length - 1, i + 1)); }
      else if (e.key === "ArrowLeft" || e.key === "ArrowUp") { e.preventDefault(); setSi((i) => Math.max(0, i - 1)); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [chapter.steps.length]);

  const run = (a: GuideAction) => {
    if (a.kind === "url") { void openUrl(a.url).catch(() => {}); return; }
    guideDialog.close();
    if (a.kind === "settings") requestOpenSettings(a.section);
    else window.dispatchEvent(new Event("app:command-palette"));
  };

  return (
    <div className="gd-chapter">
      <div className="gd-bar">
        <button type="button" className="gd-back" onClick={onBack}><ArrowLeft size={13} aria-hidden /> All chapters</button>
        <div className="gd-bar-title">
          <span className="gd-tile gd-tile--sm" aria-hidden>{ICONS[chapter.icon](14)}</span>
          <div><h3>{chapter.title}</h3><p>{chapter.tagline}</p></div>
        </div>
        <span className="gd-of">Step {si + 1} of {chapter.steps.length}</span>
      </div>

      <div className="gd-split">
        <div className="gd-left">
          <ol className="gd-steps" aria-label="Steps">
            {chapter.steps.map((s, i) => {
              const state = i < si ? "done" : i === si ? "now" : "next";
              return (
                <li key={s.label} className="gd-stepitem" data-state={state}>
                  <button type="button" className="gd-stepbtn" onClick={() => go(i)} aria-current={i === si ? "step" : undefined}>
                    <span className="gd-bullet" aria-hidden>{state === "done" ? <Check size={11} /> : i + 1}</span>
                    <span className="gd-steplabel">{s.label}</span>
                  </button>
                  {i === si && (
                    <div className="gd-stepbody" key={`${chapter.id}-${i}`}>
                      <p className="gd-text">{s.text}</p>
                      <p className="gd-path" aria-label={`Where: ${s.where}`}>
                        {s.where.split("→").map((part, k, all) => (
                          <span key={k}>{part.trim()}{k < all.length - 1 && <ChevronRight size={11} aria-hidden />}</span>
                        ))}
                      </p>
                      {s.action && <DialogButton icon={s.action.kind === "url" ? <ExternalLink size={12} /> : <ArrowRight size={12} />} onClick={() => run(s.action!)}>{s.action.label}</DialogButton>}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
          {last && chapter.care && <p className="gd-care"><TriangleAlert size={13} aria-hidden /> {chapter.care}</p>}
          <div className="gd-nav">
            <DialogButton icon={<ArrowLeft size={13} />} disabled={si === 0} onClick={() => go(si - 1)}>Back</DialogButton>
            {!last
              ? <DialogButton variant="primary" onClick={() => go(si + 1)}>Next<ArrowRight size={13} aria-hidden style={{ marginLeft: 4 }} /></DialogButton>
              : index < chapters.length - 1
                ? <DialogButton variant="primary" onClick={() => onOpen(index + 1)}>Next: {chapters[index + 1].title}<ArrowRight size={13} aria-hidden style={{ marginLeft: 4 }} /></DialogButton>
                : <DialogButton variant="primary" onClick={onBack}>All chapters</DialogButton>}
          </div>
        </div>

        <div className="gd-right">
          <GuideMap key={`${chapter.id}-${step.view}`} view={step.view} spot={step.spot} sample={step.sample} caption={caption} />
          {chapter.id === "phone" && step.spot === "download" && (
            <div className="gd-qr" data-testid="guide-qr">
              <QrCode value={GUIDE_LINKS.phoneApk} size={92} label="QR code for the Notiq Android app download" />
              <p>Scan with your phone camera<br /><span>or open the link below on the phone</span></p>
            </div>
          )}
          {chapter.link && last && (
            <DialogButton icon={<ExternalLink size={13} />} onClick={() => { void openUrl(chapter.link!.url).catch(() => {}); }}>{chapter.link.label}</DialogButton>
          )}
        </div>
      </div>
    </div>
  );
}
