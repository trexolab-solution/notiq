// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { HostKeyDialog } from "./HostKeyDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("HostKeyDialog", () => {
  it("shows both keys and answers with the button pressed", () => {
    const onAnswer = vi.fn();
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    act(() => { root.render(<HostKeyDialog host={{ host: "h", port: 22, alg: "ssh-ed25519", fp: "SHA256:new", old: "SHA256:old" }} onAnswer={onAnswer} />); });
    expect(document.body.textContent).toContain("SHA256:old");
    expect(document.body.textContent).toContain("SHA256:new");
    const press = (label: string) => act(() => { [...document.querySelectorAll("button")].find((b) => b.textContent === label)!.click(); });
    press("Keep saved key");
    press("Replace and connect");
    expect(onAnswer.mock.calls).toEqual([[false], [true]]);
    act(() => { root.unmount(); });
  });

  it("asks about a first key with one fingerprint", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    act(() => { root.render(<HostKeyDialog host={{ host: "h", port: 22, alg: "ssh-ed25519", fp: "SHA256:first" }} onAnswer={() => {}} />); });
    expect(document.body.textContent).toContain("Trust this server?");
    expect(document.body.textContent).not.toContain("Saved key");
    act(() => { root.unmount(); });
  });
});
