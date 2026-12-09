import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const check = vi.fn();
const relaunch = vi.fn(async () => {});
vi.mock("@tauri-apps/plugin-updater", () => ({ check: (...a: unknown[]) => check(...a) }));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: () => relaunch() }));
vi.mock("./tauriWindow", () => ({ isTauri: true }));

type Fake = { version: string; body: string; date: string; download: ReturnType<typeof vi.fn>; install: ReturnType<typeof vi.fn>; downloadAndInstall: ReturnType<typeof vi.fn> };
let fake: Fake;

async function fresh() {
  vi.resetModules();
  return (await import("./updater")).updater;
}

beforeEach(() => {
  vi.stubEnv("DEV", false);
  relaunch.mockClear();
  fake = {
    version: "9.0.0", body: "Summary.\n\n- One.", date: "2026-12-05",
    download: vi.fn(async (on?: (e: unknown) => void) => {
      on?.({ event: "Started", data: { contentLength: 100 } });
      on?.({ event: "Progress", data: { chunkLength: 50 } });
      on?.({ event: "Finished" });
    }),
    install: vi.fn(async () => {}),
    downloadAndInstall: vi.fn(async () => {}),
  };
  check.mockReset();
  check.mockResolvedValue(fake);
});
afterEach(() => vi.unstubAllEnvs());

describe("updater: background download", () => {
  it("downloads a found update without installing it, then installs on restart only", async () => {
    const updater = await fresh();
    expect(await updater.check()).toBe("available");
    expect(updater.getState().notes).toBe("Summary.\n\n- One.");

    await updater.download();
    expect(updater.getState()).toMatchObject({ status: "staged", background: false, progress: 1 });
    expect(fake.download).toHaveBeenCalledTimes(1);
    expect(fake.install).not.toHaveBeenCalled();
    expect(fake.downloadAndInstall).not.toHaveBeenCalled();
    expect(relaunch).not.toHaveBeenCalled();

    await updater.install();
    expect(fake.install).toHaveBeenCalledTimes(1);
    expect(fake.downloadAndInstall).not.toHaveBeenCalled();
    expect(fake.download).toHaveBeenCalledTimes(1);
    expect(updater.getState().status).toBe("ready");
    expect(relaunch).toHaveBeenCalledTimes(1);
  });

  it("marks the download as Notiq's own while it runs", async () => {
    const updater = await fresh();
    await updater.check();
    let during: { status: string; background: boolean } | null = null;
    fake.download.mockImplementation(async () => { during = { ...updater.getState() }; });
    await updater.download();
    expect(during).toMatchObject({ status: "downloading", background: true });
  });

  it("stays quiet when an automatic download fails, and says so when a click started it", async () => {
    const updater = await fresh();
    await updater.check();
    fake.download.mockRejectedValueOnce(new Error("network down"));
    await updater.download();
    expect(updater.getState()).toMatchObject({ status: "available", error: null, background: false, byUser: false, progress: 0 });

    fake.download.mockRejectedValueOnce(new Error("network down"));
    await updater.download({ byUser: true });
    expect(updater.getState()).toMatchObject({ status: "available", background: false, progress: 0 });
    expect(updater.getState().error).toMatch(/internet connection/);
  });

  it("never downloads inside a click: install() on an update that is not downloaded starts the background download", async () => {
    const updater = await fresh();
    await updater.check();
    let during: { status: string; background: boolean; byUser: boolean } | null = null;
    fake.download.mockImplementation(async () => { during = { ...updater.getState() }; });
    await updater.install();
    expect(during).toMatchObject({ status: "downloading", background: false, byUser: true });
    expect(updater.getState().status).toBe("staged");
    expect(fake.downloadAndInstall).not.toHaveBeenCalled();
    expect(fake.install).not.toHaveBeenCalled();
    expect(relaunch).not.toHaveBeenCalled();
  });

  it("only downloads an update that is waiting, and never twice at once", async () => {
    const updater = await fresh();
    await updater.download();
    expect(fake.download).not.toHaveBeenCalled();
    await updater.check();
    await Promise.all([updater.download(), updater.download()]);
    expect(fake.download).toHaveBeenCalledTimes(1);
  });

  it("keeps a downloaded update when installing it fails, with the reason", async () => {
    const updater = await fresh();
    await updater.check();
    await updater.download();
    fake.install.mockRejectedValueOnce(new Error("signature mismatch"));
    await updater.install();
    expect(updater.getState().status).toBe("staged");
    expect(updater.getState().error).toMatch(/signature/i);
    expect(relaunch).not.toHaveBeenCalled();
    await updater.install();
    expect(updater.getState().status).toBe("ready");
    expect(relaunch).toHaveBeenCalledTimes(1);
  });
});
