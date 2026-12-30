// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { isTourCompleted, resetTour } from "../../lib/firstRun";
import { applyTheme } from "../../lib/themes";
import WelcomeWizard from "./WelcomeWizard";

const { app, vault } = vi.hoisted(() => ({
  app: { themeId: "midnight", setTheme: vi.fn() },
  vault: { exists: false, unlocked: false, ensureUnlocked: vi.fn(), setDialog: vi.fn() },
}));
vi.mock("../../store", () => ({
  useAppStore: Object.assign((select: (s: typeof app) => unknown) => select(app), { getState: () => app }),
}));
vi.mock("../../store/vaultStore", () => ({
  useVaultStore: Object.assign((select: (s: typeof vault) => unknown) => select(vault), { getState: () => vault }),
}));
vi.mock("../vault/RestoreBackupDialog", () => ({
  RestoreBackupDialog: ({ onClose }: { onClose: () => void }) => <button onClick={onClose}>Close restore</button>,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
const close = vi.fn(() => root.render(null));
beforeEach(async () => {
  vi.clearAllMocks();
  resetTour();
  applyTheme("midnight");
  vault.exists = false;
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(<WelcomeWizard onClose={close}/>));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  resetTour();
});

async function walk(...labels: string[]) {
  for (const label of labels) {
    const button = Array.from(document.querySelectorAll("button")).find(b =>
      (b.querySelector("strong") ?? b).textContent?.trim() === label);
    expect(button, label).toBeTruthy();
    await act(async () => button!.click());
  }
}

it("previews the theme, keeps choices on Back and defers setup until Finish", async () => {
  await walk("Next", "Developer", "Next", "Ivory", "Next", "Create a vault", "Next");
  expect(document.documentElement.dataset.theme).toBe("ivory");
  expect(document.querySelector(".wn-stage")?.getAttribute("data-demo")).toBe("terminal");
  await walk("SSH", "Back", "Next", "Next");
  expect(vault.ensureUnlocked).not.toHaveBeenCalled();
  expect(app.setTheme).not.toHaveBeenCalled();
  expect(isTourCompleted()).toBe(false);
  await walk("Start using Notiq");
  expect(isTourCompleted()).toBe(true);
  expect(app.setTheme).toHaveBeenCalledWith("ivory");
  expect(vault.ensureUnlocked).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
});

it("discards preview and vault intent on Skip", async () => {
  await walk("Next", "Next", "Ivory", "Next", "Create a vault", "Skip setup");
  expect(document.documentElement.dataset.theme).toBe("midnight");
  expect(app.setTheme).not.toHaveBeenCalled();
  expect(vault.ensureUnlocked).not.toHaveBeenCalled();
  expect(isTourCompleted()).toBe(true);
});

it("hands off to backup restore and offers unlock only after a vault exists", async () => {
  await walk("Next", "Next", "Next", "Open an existing vault", "Next", "Next", "Start using Notiq");
  expect(vault.setDialog).not.toHaveBeenCalled();
  vault.exists = true;
  await walk("Close restore");
  expect(vault.setDialog).toHaveBeenCalledWith("unlock");
});

it("keeps an existing vault untouched by default", async () => {
  vault.exists = true;
  await walk("Next", "Next", "Next");
  expect(document.body.textContent).toContain("Unlock your vault");
  expect(document.body.textContent).not.toContain("Create a vault");
  await walk("Next", "Next", "Start using Notiq");
  expect(vault.ensureUnlocked).not.toHaveBeenCalled();
  expect(app.setTheme).not.toHaveBeenCalled();
});
