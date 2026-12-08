import { useEffect, useState, useSyncExternalStore } from "react";
import { Check, Copy, FolderOpen, Globe, KeyRound, Loader2, ShieldCheck, Sparkles, Timer, Wand2 } from "lucide-react";
import { Dialog, DialogBody, DialogButton, DialogFooter } from "./Dialog";
import { Stepper, type StepDef } from "./Stepper";
import { extensionGuide } from "../../lib/extensionGuide";
import {
  autofillExtensionDir, autofillOpenBrowserExtensions, autofillOpenExtensionDir, type ExtensionBrowser,
} from "../../lib/autofill";
import { toast } from "../../lib/toast";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useExtensionStatus } from "../../hooks/useExtensionStatus";

type StepKey = "benefits" | "install" | "connect";
const STEPS: readonly StepDef<StepKey>[] = [
  { key: "benefits", label: "Benefits" },
  { key: "install", label: "Install" },
  { key: "connect", label: "Connect" },
];

const BENEFITS = [
  { icon: <KeyRound size={15} />, title: "Logins and passkeys", text: "Fill a saved login or sign in with a passkey in one click." },
  { icon: <Timer size={15} />, title: "2FA codes", text: "Codes are filled for you, and the Codes tab shows them all. No phone needed." },
  { icon: <Wand2 size={15} />, title: "Password generator", text: "Create a strong password on a sign-up page and save it." },
  { icon: <ShieldCheck size={15} />, title: "You approve every request", text: "Nothing is filled until you confirm it in Notiq." },
  { icon: <Sparkles size={15} />, title: "Stays on your PC", text: "Your vault never leaves this computer or goes to a server." },
];

const BROWSERS: { id: ExtensionBrowser; label: string }[] = [
  { id: "chrome", label: "Chrome" }, { id: "edge", label: "Edge" }, { id: "brave", label: "Brave" }, { id: "firefox", label: "Firefox" },
];

/** The "Set up the browser extension" guide. Opened by `extensionGuide.open()`. */
export function ExtensionGuideDialog() {
  const open = useSyncExternalStore(extensionGuide.subscribe, extensionGuide.isOpen, extensionGuide.isOpen);
  return open ? <Guide /> : null;
}

function Guide() {
  const [step, setStep] = useState<StepKey>("benefits");
  const [browser, setBrowser] = useState<ExtensionBrowser>("chrome");
  const index = STEPS.findIndex((s) => s.key === step);
  const close = () => extensionGuide.close();
  // Poll only on the last step: that is the "Waiting for the extension…" screen.
  const status = useExtensionStatus({ pollMs: step === "connect" ? 2000 : undefined, enabled: step === "connect" });
  const [openedAt] = useState(() => Date.now());
  const connected = status.connected && (status.lastSeenMs ?? 0) > 0;

  return (
    <Dialog onClose={close} size="lg" title="Set up the browser extension" icon="shield" data-testid="extension-guide">
      <DialogBody>
        <div className="flex flex-col gap-4">
          <Stepper steps={STEPS} current={step} label="Extension setup" />
          {step === "benefits" && <BenefitsStep />}
          {step === "install" && <InstallStep browser={browser} onBrowser={setBrowser} />}
          {step === "connect" && <ConnectStep connected={connected} seenDuringGuide={(status.lastSeenMs ?? 0) >= openedAt} />}
        </div>
      </DialogBody>
      <DialogFooter divided>
        {index === 0 ? (
          <DialogButton onClick={close}>Not now</DialogButton>
        ) : (
          <DialogButton onClick={() => setStep(STEPS[index - 1].key)}>Back</DialogButton>
        )}
        {step !== "connect" ? (
          <DialogButton variant="primary" onClick={() => setStep(STEPS[index + 1].key)}>
            {step === "benefits" ? "Show me how" : "Next"}
          </DialogButton>
        ) : (
          <DialogButton variant="primary" onClick={close}>{connected ? "Done" : "Finish later"}</DialogButton>
        )}
      </DialogFooter>
    </Dialog>
  );
}

// ─── step 1: why ─────────────────────────────────────────────────────────────

function BenefitsStep() {
  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
      <div className="sm:w-[46%] shrink-0"><AutofillIllustration /></div>
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <div>
          <h3 className="text-[15px] font-semibold text-[var(--color-text)]">Fill passwords in your browser with one click</h3>
          <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--color-text-muted)]">
            The Notiq extension connects your browser to your vault. It takes about a minute to set up.
          </p>
        </div>
        <ul className="flex flex-col gap-2.5">
          {BENEFITS.map((b) => (
            <li key={b.title} className="flex items-start gap-2.5">
              <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[color-mix(in_srgb,var(--color-primary)_14%,transparent)] text-[var(--color-primary)]">{b.icon}</span>
              <span className="text-[12.5px] leading-snug text-[var(--color-text-muted)]">
                <b className="block text-[13px] font-semibold text-[var(--color-text)]">{b.title}</b>{b.text}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

// ─── step 2: install ─────────────────────────────────────────────────────────

function InstallStep({ browser, onBrowser }: { browser: ExtensionBrowser; onBrowser: (b: ExtensionBrowser) => void }) {
  const [dir, setDir] = useState<string | null | undefined>(undefined);
  const { copied, copy } = useCopyToClipboard();
  useEffect(() => { autofillExtensionDir().then(setDir).catch(() => setDir(null)); }, []);
  const run = async (f: () => Promise<void>) => { try { await f(); } catch (e) { toast.error(String(e)); } };
  const firefox = browser === "firefox";
  const label = BROWSERS.find((b) => b.id === browser)!.label;

  return (
    <div className="flex flex-col gap-3">
      <div role="tablist" aria-label="Browser" className="inline-flex self-start rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-0.5">
        {BROWSERS.map((b) => (
          <button key={b.id} type="button" role="tab" aria-selected={browser === b.id} onClick={() => onBrowser(b.id)}
                  className={`cursor-pointer rounded-md px-3 py-1 text-xs font-medium ${browser === b.id ? "bg-[var(--color-primary)] text-[var(--color-on-primary)]" : "text-[var(--color-text-muted)] hover:text-[var(--color-text)]"}`}>
            {b.label}
          </button>
        ))}
      </div>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
        <div className="sm:w-[46%] shrink-0"><InstallIllustration firefox={firefox} /></div>
        <ol className="flex min-w-0 flex-1 flex-col gap-3 text-[12.5px] leading-snug text-[var(--color-text-muted)]">
          <Item n={1} title={`Open ${label}'s extensions page`}>
            <Act icon={<Globe size={12} />} onClick={() => void run(() => autofillOpenBrowserExtensions(browser))}>
              {firefox ? "Open the debugging page" : `Open ${label} extensions`}
            </Act>
          </Item>
          {firefox ? (
            <>
              <Item n={2} title="Choose Load Temporary Add-on">
                Download <code>notiq-autofill-…-firefox.zip</code> from the Notiq release page, unzip it, then pick its <code>manifest.json</code>. It lasts until Firefox restarts.
              </Item>
              <Item n={3} title="Restart Firefox once">Then continue to the last step.</Item>
            </>
          ) : (
            <>
              <Item n={2} title="Turn on Developer mode">It is the switch at the top right of the page.</Item>
              <Item n={3} title="Click Load unpacked and choose the Notiq folder">
                {dir === null ? (
                  <span className="text-[var(--color-warning)]">The extension files were not found next to this install. Use the <code>…-chrome.zip</code> from the release page.</span>
                ) : (
                  <>
                    <code title={dir ?? undefined} className="mb-1.5 block break-all rounded-md border border-[var(--color-border)] bg-[var(--color-bg)] px-2 py-1 text-[11px] text-[var(--color-text)]">{dir ?? "…"}</code>
                    <span className="flex flex-wrap gap-2">
                      <Act icon={<Copy size={12} />} disabled={!dir} onClick={() => dir && void copy(dir)}>{copied ? "Copied" : "Copy path"}</Act>
                      <Act icon={<FolderOpen size={12} />} disabled={!dir} onClick={() => void run(autofillOpenExtensionDir)}>Open folder</Act>
                    </span>
                  </>
                )}
              </Item>
            </>
          )}
        </ol>
      </div>
    </div>
  );
}

function Item({ n, title, children }: { n: number; title: string; children?: React.ReactNode }) {
  return (
    <li className="flex gap-2.5">
      <span aria-hidden className="mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--color-bg-tertiary)] text-[11px] font-semibold text-[var(--color-text)]">{n}</span>
      <div className="min-w-0 flex-1">
        <b className="block text-[13px] font-semibold text-[var(--color-text)]">{title}</b>
        {children && <div className="mt-1">{children}</div>}
      </div>
    </li>
  );
}

function Act({ icon, onClick, disabled, children }: { icon: React.ReactNode; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[var(--color-border)] bg-[var(--color-bg)] px-2.5 py-1 text-xs font-medium text-[var(--color-text)] hover:border-[var(--color-primary)] disabled:cursor-default disabled:opacity-50">
      {icon}{children}
    </button>
  );
}

// ─── step 3: connect ─────────────────────────────────────────────────────────

function ConnectStep({ connected, seenDuringGuide }: { connected: boolean; seenDuringGuide: boolean }) {
  return (
    <div className="flex flex-col items-center gap-3 py-4 text-center" role="status" aria-live="polite">
      <div className="w-full max-w-[18rem]"><ConnectIllustration connected={connected} /></div>
      {connected ? (
        <>
          <h3 className="flex items-center gap-1.5 text-[15px] font-semibold text-[var(--color-success)]"><Check size={16} aria-hidden /> Extension connected</h3>
          <p className="max-w-sm text-[12.5px] leading-relaxed text-[var(--color-text-muted)]">
            {seenDuringGuide ? "All set. " : "Already set up. "}
            Open a sign-in page and click the Notiq icon: you approve the fill here in Notiq.
          </p>
        </>
      ) : (
        <>
          <h3 className="flex items-center gap-1.5 text-[15px] font-semibold text-[var(--color-text)]"><Loader2 size={15} className="animate-spin" aria-hidden /> Waiting for the extension…</h3>
          <p className="max-w-sm text-[12.5px] leading-relaxed text-[var(--color-text-muted)]">
            Click the Notiq icon in your browser toolbar (pin it from the puzzle-piece menu if you don't see it). This turns green when it connects.
          </p>
        </>
      )}
    </div>
  );
}

// ─── illustrations (inline SVG; theme colours via CSS variables) ─────────────

const frame = { fill: "var(--color-bg)", stroke: "var(--color-border)" } as const;

function Svg({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <svg viewBox="0 0 240 150" role="img" aria-label={label} className="h-auto w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)]">
      {children}
    </svg>
  );
}

function AutofillIllustration() {
  return (
    <Svg label="A sign-in page with a Notiq button that fills the username and password">
      <rect x="12" y="12" width="216" height="126" rx="8" {...frame} />
      <rect x="12" y="12" width="216" height="18" rx="8" fill="var(--color-bg-tertiary)" />
      <circle cx="24" cy="21" r="2.5" fill="var(--color-text-muted)" opacity=".5" />
      <circle cx="33" cy="21" r="2.5" fill="var(--color-text-muted)" opacity=".5" />
      <rect x="46" y="16" width="130" height="10" rx="5" fill="var(--color-bg)" />
      <rect x="196" y="15" width="22" height="12" rx="4" fill="var(--color-primary)" />
      <path d="M207 18.5l3 1.5v2.2c0 1.6-1.2 2.6-3 3.2-1.8-.6-3-1.6-3-3.2V20z" fill="var(--color-on-primary)" />
      <rect x="40" y="44" width="70" height="7" rx="3.5" fill="var(--color-text)" opacity=".8" />
      <rect x="40" y="60" width="100" height="16" rx="4" {...frame} />
      <rect x="46" y="66" width="52" height="5" rx="2.5" fill="var(--color-text-muted)" opacity=".6" />
      <rect x="40" y="82" width="100" height="16" rx="4" {...frame} />
      <g fill="var(--color-text-muted)" opacity=".7">{[0, 1, 2, 3, 4, 5, 6, 7].map((i) => <circle key={i} cx={50 + i * 7} cy="90" r="2" />)}</g>
      <rect x="40" y="106" width="48" height="16" rx="4" fill="var(--color-primary)" />
      <rect x="150" y="56" width="68" height="50" rx="6" fill="var(--color-bg)" stroke="var(--color-primary)" />
      <circle cx="162" cy="69" r="5" fill="var(--color-primary)" opacity=".2" />
      <rect x="171" y="65" width="38" height="4" rx="2" fill="var(--color-text)" opacity=".75" />
      <rect x="171" y="72" width="26" height="3" rx="1.5" fill="var(--color-text-muted)" opacity=".6" />
      <rect x="158" y="84" width="52" height="14" rx="4" fill="var(--color-success)" />
      <path d="M176 91l3 3 6-6" stroke="var(--color-on-primary)" strokeWidth="1.8" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

function InstallIllustration({ firefox }: { firefox: boolean }) {
  return (
    <Svg label={firefox ? "The Firefox debugging page with Load Temporary Add-on highlighted" : "The browser extensions page with Developer mode on and Load unpacked highlighted"}>
      <rect x="12" y="12" width="216" height="126" rx="8" {...frame} />
      <rect x="12" y="12" width="216" height="18" rx="8" fill="var(--color-bg-tertiary)" />
      <rect x="30" y="16" width="130" height="10" rx="5" fill="var(--color-bg)" />
      <rect x="38" y="19.5" width="60" height="3" rx="1.5" fill="var(--color-text-muted)" opacity=".6" />
      {firefox ? (
        <>
          <rect x="26" y="44" width="110" height="7" rx="3.5" fill="var(--color-text)" opacity=".8" />
          <rect x="26" y="62" width="104" height="22" rx="5" fill="var(--color-bg)" stroke="var(--color-primary)" strokeWidth="1.5" />
          <rect x="34" y="70" width="88" height="6" rx="3" fill="var(--color-primary)" opacity=".85" />
          <rect x="26" y="94" width="188" height="30" rx="5" {...frame} />
        </>
      ) : (
        <>
          <rect x="26" y="40" width="64" height="7" rx="3.5" fill="var(--color-text)" opacity=".8" />
          <rect x="150" y="38" width="64" height="11" rx="5.5" fill="var(--color-bg-tertiary)" />
          <rect x="177" y="40" width="35" height="7" rx="3.5" fill="var(--color-primary)" />
          <circle cx="206" cy="43.5" r="2.6" fill="var(--color-on-primary)" />
          <rect x="146" y="35" width="72" height="17" rx="6" fill="none" stroke="var(--color-primary)" strokeWidth="1.5" strokeDasharray="3 2" />
          <rect x="26" y="60" width="64" height="18" rx="5" fill="var(--color-bg)" stroke="var(--color-primary)" strokeWidth="1.5" />
          <rect x="34" y="66" width="48" height="6" rx="3" fill="var(--color-primary)" opacity=".85" />
          <rect x="26" y="90" width="188" height="34" rx="5" {...frame} />
        </>
      )}
      <rect x="34" y="100" width="20" height="20" rx="5" fill="var(--color-primary)" opacity=".25" />
      <rect x="62" y="102" width="60" height="5" rx="2.5" fill="var(--color-text)" opacity=".7" />
      <rect x="62" y="111" width="96" height="4" rx="2" fill="var(--color-text-muted)" opacity=".5" />
    </Svg>
  );
}

function ConnectIllustration({ connected }: { connected: boolean }) {
  const tone = connected ? "var(--color-success)" : "var(--color-primary)";
  return (
    <Svg label={connected ? "Browser and Notiq connected" : "Browser and Notiq waiting to connect"}>
      <rect x="22" y="38" width="76" height="74" rx="8" {...frame} />
      <rect x="22" y="38" width="76" height="14" rx="8" fill="var(--color-bg-tertiary)" />
      <rect x="30" y="60" width="44" height="5" rx="2.5" fill="var(--color-text-muted)" opacity=".5" />
      <rect x="30" y="72" width="60" height="5" rx="2.5" fill="var(--color-text-muted)" opacity=".5" />
      <rect x="72" y="41" width="20" height="9" rx="3" fill="var(--color-primary)" />
      <text x="60" y="130" textAnchor="middle" fontSize="9" fill="var(--color-text-muted)">Browser</text>
      <rect x="142" y="38" width="76" height="74" rx="8" {...frame} />
      <circle cx="180" cy="68" r="12" fill={tone} opacity=".2" />
      <path d="M180 60l8 3.5v5c0 4.5-3.2 7.6-8 9-4.8-1.4-8-4.5-8-9v-5z" fill={tone} />
      <rect x="156" y="90" width="48" height="5" rx="2.5" fill="var(--color-text-muted)" opacity=".5" />
      <text x="180" y="130" textAnchor="middle" fontSize="9" fill="var(--color-text-muted)">Notiq</text>
      <path d="M104 75h32" stroke={tone} strokeWidth="2" strokeLinecap="round" strokeDasharray={connected ? undefined : "4 4"} />
    </Svg>
  );
}
