import { useEffect, useState } from "react";
import { SquareTerminal } from "lucide-react";
import { DialogButton, DialogCheckbox } from "../../components/ui/DialogParts";
import { ARM_MS, approvalRows, Facts } from "../../components/vault/SshTerminalApproval";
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
  // A program picks the moment this appears: a click already on its way must not land on Allow.
  const [armed, setArmed] = useState(false);
  useEffect(() => { const t = setTimeout(() => setArmed(true), ARM_MS); return () => clearTimeout(t); }, []);
  /** The second click of a double click must not land on the request that has just taken this one's place. */
  const once = (run: () => void) => (e: React.MouseEvent) => { if (e.detail <= 1) run(); };
  return (
    <Panel refs={refs} host="" title={trust ? "Trust this server?" : "Allow this connection?"} icon={<SquareTerminal size={16} />}
           sub={trust ? "This is the first time you connect to this server through Notiq." : "A program on this PC wants to connect to this server."}
           onClose={onDeny} defaultFocus="cancel"
           footer={<>
             <DialogButton cancel disabled={busy} onClick={once(onDeny)}>{trust ? "Cancel" : "Deny"}</DialogButton>
             <DialogButton variant="primary" disabled={!armed || !request.target || (trust && !request.hostKey)} loading={busy}
                           loadingText="Connecting..." onClick={once(() => dispatch({ type: "allow" }))}>
               {trust ? "Trust and connect" : "Allow"}
             </DialogButton>
           </>}>
      {trust && <p className="af-detail">Check that the fingerprint below belongs to the machine named under &ldquo;Key of&rdquo; before you trust it.</p>}
      <Facts rows={approvalRows(request)} />
      {!trust && (
        <DialogCheckbox checked={remember} onChange={(on) => dispatch({ type: "sshRemember", on })}
                        label="Don't ask again for 10 minutes, for any program on this PC" />
      )}
    </Panel>
  );
}
