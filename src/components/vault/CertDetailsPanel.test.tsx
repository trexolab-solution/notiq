// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const attachList = vi.fn();
const inspect = vi.fn();
const readStored = vi.fn();
const exportCert = vi.fn();
const pickDest = vi.fn();
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: (o: unknown) => pickDest(o) }));
vi.mock("../../lib/vault", async (real) => ({
  ...(await real<typeof import("../../lib/vault")>()),
  vaultAttachList: (p: string) => attachList(p),
  vaultCertInspect: (p: string, id: string, pw: string) => inspect(p, id, pw),
  vaultReadFile: (p: string) => readStored(p),
  vaultCertExport: (...a: unknown[]) => exportCert(...a),
  isVaultPath: () => true,
}));
vi.mock("./CopyIconButton", () => ({ CopyIconButton: () => null }));

const tabs: { id: string; filePath: string; content: string; isDirty: boolean }[] = [];
const updateTabContent = vi.fn((id: string, content: string) => { const t = tabs.find((x) => x.id === id)!; t.content = content; t.isDirty = true; });
const saveTabToFile = vi.fn(async (id: string) => { tabs.find((x) => x.id === id)!.isDirty = false; return true; });
vi.mock("../../store", () => {
  const state = () => ({ tabs, updateTabContent, saveTabToFile });
  return { useAppStore: Object.assign((pick: (s: unknown) => unknown) => pick(state()), { getState: state }) };
});

const { BUSY_WAIT_MS, CertDetailsPanel, RETRY_AFTER_TYPING_MS } = await import("./CertDetailsPanel");
const { emptySecret, parseSecret, serializeSecret } = await import("../../lib/secretEntry");
const { parseDetails } = await import("../../lib/certEntry");

const REPORT = {
  format: "pkcs12", hasPrivateKey: true, truncated: false,
  certs: [{ alias: "upload", subject: "CN=Demo", issuer: "CN=Demo", notBeforeMs: 0, notAfterMs: 4_000_000_000_000, sha1: "AA:BB", sha256: "CC:DD", selfSigned: true }],
};

let root: Root;
let host: HTMLDivElement;
const settle = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
const mount = async (password: string, isDirty = false) => {
  const content = serializeSecret({ ...emptySecret("cert", "New certificate"), fields: { password } });
  tabs.splice(0, tabs.length, { id: "t", filePath: "/v/New certificate.nqv", content, isDirty });
  await act(async () => { root.render(<CertDetailsPanel tab={tabs[0] as never} />); });
  await settle();
};

beforeEach(() => {
  vi.useFakeTimers();
  attachList.mockReset().mockResolvedValue([{ id: "f1", name: "app.p12" }]);
  inspect.mockReset().mockResolvedValue(REPORT);
  readStored.mockReset().mockImplementation(async () => ({ ext: "cert", content: tabs[0].content }));
  exportCert.mockReset().mockResolvedValue(undefined);
  pickDest.mockReset().mockResolvedValue("C:/out/upload-certificate.pem");
  updateTabContent.mockClear();
  saveTabToFile.mockClear();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); });

describe("certificate details panel", () => {
  it("reads the file with the entry's password, keeps what it says and names the new entry after it", async () => {
    await mount("pw-1");
    expect(inspect).toHaveBeenCalledWith("/v/New certificate.nqv", "f1", "pw-1");
    const saved = parseSecret("cert", tabs[0].content);
    expect(saved.title).toBe("app");
    expect(parseDetails(saved.fields.certDetails)[0]).toMatchObject({ id: "f1", name: "app.p12", format: "pkcs12" });
    expect(saveTabToFile).toHaveBeenCalledTimes(1);
  });

  it("leaves saving to the user when they have edits of their own", async () => {
    await mount("pw-1", true);
    expect(updateTabContent).toHaveBeenCalled();
    expect(saveTabToFile).not.toHaveBeenCalled();
  });

  it("says why a file couldn't be read, and saves no details for it", async () => {
    inspect.mockRejectedValue("CERT_WRONG_PASSWORD");
    await mount("bad");
    expect(host.textContent).toContain("doesn't open this file");
    expect(parseSecret("cert", tabs[0].content).fields.certDetails).toBe("");
  });

  it("does not save over an entry that changed in the vault after the tab was loaded", async () => {
    readStored.mockResolvedValue({ ext: "cert", content: "what a sync just brought" });
    await mount("pw-1");
    expect(updateTabContent).not.toHaveBeenCalled();
    expect(saveTabToFile).not.toHaveBeenCalled();
    expect(host.textContent, "what was read is still shown").toContain("CN=Demo");
  });

  it("waits its turn while another file is being read", async () => {
    inspect.mockRejectedValueOnce("CERT_BUSY").mockResolvedValue(REPORT);
    await mount("pw-1");
    expect(saveTabToFile).not.toHaveBeenCalled();
    await settle(BUSY_WAIT_MS);
    expect(inspect).toHaveBeenCalledTimes(2);
    expect(saveTabToFile).toHaveBeenCalledTimes(1);
  });

  const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === text)!;

  it("saves the certificate or the public key where the user chooses", async () => {
    await mount("pw-1");
    await act(async () => { button("Public key").click(); });
    await settle();
    expect(pickDest.mock.calls[0][0]).toMatchObject({ defaultPath: "upload-public-key.pem" });
    expect(exportCert).toHaveBeenCalledWith("/v/New certificate.nqv", "f1", "pw-1", "CC:DD", "publicKey", "C:/out/upload-certificate.pem");
  });

  it("writes nothing when the save dialog is cancelled", async () => {
    pickDest.mockResolvedValue(null);
    await mount("pw-1");
    await act(async () => { button("Certificate").click(); });
    await settle();
    expect(exportCert).not.toHaveBeenCalled();
  });

  it("keeps what was read before when the list of files can't be fetched", async () => {
    attachList.mockRejectedValue("VAULT_LOCKED");
    await mount("pw-1");
    expect(updateTabContent).not.toHaveBeenCalled();
    expect(inspect).not.toHaveBeenCalled();
  });

  it("doesn't try the file at every key of the password", async () => {
    await mount("p");
    inspect.mockClear();
    for (const typed of ["pa", "pas", "pass"]) {
      tabs[0] = { ...tabs[0], content: serializeSecret({ ...parseSecret("cert", tabs[0].content), fields: { ...parseSecret("cert", tabs[0].content).fields, password: typed } }) };
      await act(async () => { root.render(<CertDetailsPanel tab={tabs[0] as never} />); });
      await settle(100);
    }
    expect(inspect).not.toHaveBeenCalled();
    await settle(RETRY_AFTER_TYPING_MS);
    expect(inspect).toHaveBeenCalledTimes(1);
    expect(inspect.mock.calls[0][2]).toBe("pass");
  });
});
