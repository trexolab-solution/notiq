import { useEffect, useState } from "react";
import { SquareTerminal } from "lucide-react";
import { DialogButton } from "../../components/ui/DialogParts";
import { ARM_MS, approvalRows, AutoApprove, RUN_AND_AUTO, RememberConnection, CommandBlock, ReasonNote, QUESTIONS, Facts, ServerLine, Details } from "../../components/vault/SshTerminalApproval";
import type { PromptEvent, PromptState } from "../promptMachine";
import { Panel, type Refs } from "./Panel";

interface SshStageProps {
  refs: Refs;
  state: Extract<PromptState, { stage: "ssh" }>;
  dispatch: (ev: PromptEvent) => void;
  onDeny: () => void;
}

/**
 * A program on this PC (the terminal's ssh, scp, VS Code...) waits to sign in to a saved server through Notiq.
 * Asked here, in the same small window as a browser request, so the main window never comes forward; the answer
 * hands the focus straight back to the terminal. "Started by" is a hint of where the connection came from, not proof.
 */
export function SshStage({ refs, state, dispatch, onDeny }: SshStageProps) {
  const { request, remember, busy } = state;
  const trust = request.kind === "trust";
  const words = QUESTIONS[request.kind];
  // A program picks the moment this appears: a click already on its way must not land on Allow.
  const [armed, setArmed] = useState(false);
  useEffect(() => { const t = setTimeout(() => setArmed(true), ARM_MS); return () => clearTimeout(t); }, []);
  /** The second click of a double click must not land on the request that has just taken this one's place. */
  const once = (run: () => void) => (e: React.MouseEvent) => { if (e.detail <= 1) run(); };
  return (
    <Panel refs={refs} host="" title={words.title} icon={<SquareTerminal size={16} />}
           sub={words.about}
           onClose={onDeny} defaultFocus="cancel"
           footer={<>
             <DialogButton cancel disabled={busy} onClick={once(onDeny)}>{words.deny}</DialogButton>
             <DialogButton variant="primary" disabled={!armed || !request.target || (trust && !request.hostKey)} loading={busy}
                           loadingText="Connecting..." onClick={once(() => dispatch({ type: "allow" }))}>
               {request.kind === "run" && remember ? RUN_AND_AUTO : words.allow}
             </DialogButton>
           </>}>
      {trust && <p className="af-detail">Check that the fingerprint below belongs to the machine named under &ldquo;Key of&rdquo; before you trust it.</p>}
      <ServerLine title={request.title} target={request.target} />
      {request.kind === "run" && <CommandBlock command={request.command ?? ""} />}
      {request.kind === "run" && !!request.reason && <ReasonNote reason={request.reason} />}
      {trust ? <Facts rows={approvalRows(request)} /> : <Details rows={approvalRows(request)} />}
      {request.kind === "connect" && <RememberConnection checked={remember} onChange={(on) => dispatch({ type: "sshRemember", on })} />}
      {request.kind === "run" && <AutoApprove alias={request.alias} checked={remember} onChange={(on) => dispatch({ type: "sshRemember", on })} />}
    </Panel>
  );
}
