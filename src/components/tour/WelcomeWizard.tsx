import { useLayoutEffect, useState } from "react";
import {
  ArrowLeft, ArrowRight, Check, Clock3, Code2, FileText, FolderOpen, KeyRound,
  LayoutGrid, LockKeyhole, Moon, Server, ShieldCheck, SquareTerminal, Sun,
} from "lucide-react";
import { markTourCompleted } from "../../lib/firstRun";
import { applyTheme } from "../../lib/themes";
import { useAppStore } from "../../store";
import { useVaultStore } from "../../store/vaultStore";
import { Dialog, DialogButton, DialogFooter } from "../ui/Dialog";
import { WhatsNewDemo } from "../ui/WhatsNewDemos";
import { RestoreBackupDialog } from "../vault/RestoreBackupDialog";

const steps = [
  ["Welcome to Notiq", "Write notes, work in a terminal and manage your servers from one workspace."],
  ["Choose your workspace", "What will you use most? We’ll show that feature first. All tools stay available."],
  ["Make it yours", "Preview a theme now. You can change it anytime in Settings."],
  ["Secure your workspace", "Use a vault for passwords, SSH keys and private notes. Setup starts after this tour."],
  ["Explore Notiq", "Choose a feature to see it in action."],
  ["You’re ready", "Start with the welcome note. Find the guided tour anytime in Settings → General."],
] as const;

const workspaces = [
  ["Notes", "Write and link ideas", FileText, "editor"],
  ["Developer", "Edit code and run commands", Code2, "terminal"],
  ["Server management", "Connect over SSH and SFTP", Server, "servers"],
  ["All-in-one", "Explore the full workspace", LayoutGrid, "files"],
] as const;
const features = [
  ["editor", "Notes", FileText, "Write, format and organize notes in tabs."],
  ["servers", "SSH", Server, "Connect to saved servers from your vault."],
  ["files", "SFTP", FolderOpen, "Browse and transfer files over SSH."],
  ["terminal", "Terminal", SquareTerminal, "Run commands without leaving your workspace."],
  ["autofill", "Autofill", KeyRound, "Use saved logins with the Notiq browser extension."],
] as const;
const vaultOptions = [
  ["create", "Create a vault", "Set a master password on this device.", LockKeyhole],
  ["restore", "Open an existing vault", "Restore from a Notiq backup file.", FolderOpen],
  ["unlock", "Unlock your vault", "Open the vault already on this device.", KeyRound],
  ["later", "Maybe later", "Continue without changing your vault.", Clock3],
] as const;
type VaultChoice = typeof vaultOptions[number][0];
type Signature = "midnight" | "ivory";

function WorkspacePreview({ ready }: { ready: boolean }) {
  return <div className="welcome-art" aria-hidden>
    <div className="welcome-note">
      <b><FileText size={14}/> Project notes</b>
      <strong>Launch plan</strong>
      <span><Check size={13}/> Review changes</span>
      <span><Check size={13}/> Update documentation</span>
      <span><Check size={13}/> Prepare release</span>
    </div>
    <div className="welcome-shell">
      <b><SquareTerminal size={14}/> Terminal</b>
      <code>$ npm run build</code><code>✓ Build complete</code>
    </div>
    <div className="welcome-seal">{ready ? <Check size={27}/> : <ShieldCheck size={27}/>}</div>
  </div>;
}

export default function WelcomeWizard({ onClose }: { onClose: () => void }) {
  const current = useAppStore(s => s.themeId);
  const exists = useVaultStore(s => s.exists);
  const unlocked = useVaultStore(s => s.unlocked);
  const [step, setStep] = useState(0);
  const [workspace, setWorkspace] = useState(3);
  const [theme, setTheme] = useState<Signature | null>(null);
  const [vault, setVault] = useState<VaultChoice>("later");
  const [restoring, setRestoring] = useState(false);
  const [demo, setDemo] = useState<typeof features[number][0]>("files");
  const selectedTheme = theme ?? current;
  const choice = unlocked || (vault !== "later" && exists !== (vault === "unlock")) ? "later" : vault;
  const [title, subtitle] = steps[step];
  const last = step === steps.length - 1;

  // A preview only changes the document. Skip and unmount restore the latest saved theme.
  useLayoutEffect(() => {
    if (!theme || restoring) return;
    applyTheme(theme);
    return () => applyTheme(useAppStore.getState().themeId);
  }, [theme, restoring, current]);

  function finish(skip = false) {
    markTourCompleted();
    if (!skip && theme && theme !== current) useAppStore.getState().setTheme(theme);
    if (!skip && choice === "restore") {
      setRestoring(true);
      return;
    }
    onClose();
    if (!skip && choice !== "later") void useVaultStore.getState().ensureUnlocked();
  }
  function next() {
    if (last) finish();
    else setStep(step + 1);
  }
  if (restoring) return <RestoreBackupDialog onClose={() => {
    onClose();
    const state = useVaultStore.getState();
    if (state.exists && !state.unlocked) state.setDialog("unlock");
  }}/>;

  return <Dialog title="Notiq" icon={<img src="/favicon.png" width={20} alt=""/>}
    className="intro-panel welcome" size={660} data-testid="welcome-wizard"
    onClose={() => finish(true)} closeOnBackdrop={false} onPrimary={next}
    headerActions={<span className="welcome-count">Step {step + 1} of {steps.length}</span>}>
    <div className="welcome-progress" aria-hidden>
      {steps.map(([label], i) => <i key={label} data-filled={i <= step}/>)}
    </div>
    <section className="welcome-step" key={step}>
      {(step === 0 || last) && <WorkspacePreview ready={last}/>}
      <div aria-live="polite">
        <h2>{title}</h2>
        <p>{step === 3 && unlocked ? "Your vault is already unlocked on this device." : subtitle}</p>
      </div>
      {step === 1 && <div className="welcome-grid">
        {workspaces.map(([name, hint, Icon, feature], i) =>
          <button key={name} aria-pressed={workspace === i} onClick={() => { setWorkspace(i); setDemo(feature); }}>
            <Icon size={21}/><strong>{name}</strong><small>{hint}</small>
          </button>)}
      </div>}
      {step === 2 && <div className="welcome-grid">
        {(["midnight", "ivory"] as const).map(id =>
          <button key={id} aria-pressed={selectedTheme === id} onClick={() => setTheme(id)}>
            <span className="welcome-swatch" data-theme={id} aria-hidden>
              <span><FileText size={12}/> Notes</span><b>Project brief</b><i/><i/><i/>
            </span>
            <strong>{id === "midnight" ? <><Moon size={15}/> Midnight</> : <><Sun size={15}/> Ivory</>}</strong>
          </button>)}
      </div>}
      {step === 3 && (unlocked ? <ShieldCheck size={54}/> : <div className="welcome-vault">
        {vaultOptions.filter(([id]) => id === "later" || (id === "unlock") === exists).map(([id, name, hint, Icon]) =>
          <button key={id} aria-pressed={choice === id} onClick={() => setVault(id)}>
            <Icon size={19}/><span><strong>{name}</strong><small>{hint}</small></span>
          </button>)}
      </div>)}
      {step === 4 && <div className="welcome-features">
        <div>{features.map(([id, name, Icon]) =>
          <button key={id} aria-pressed={demo === id} onClick={() => setDemo(id)}><Icon size={14}/>{name}</button>)}</div>
        <WhatsNewDemo key={demo} id={demo}/>
        <small aria-live="polite">{features.find(([id]) => id === demo)?.[3]}</small>
      </div>}
      {last && choice !== "later" && <strong className="welcome-next">Up next · {vaultOptions.find(([id]) => id === choice)?.[1]}</strong>}
    </section>
    <DialogFooter divided start={<DialogButton variant="ghost" onClick={() => finish(true)}>Skip setup</DialogButton>}>
      {step > 0 && <DialogButton icon={<ArrowLeft size={14}/>} onClick={() => setStep(step - 1)}>Back</DialogButton>}
      <DialogButton variant="primary" onClick={next}>{last ? "Start using Notiq" : "Next"}<ArrowRight size={14}/></DialogButton>
    </DialogFooter>
  </Dialog>;
}
