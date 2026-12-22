// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";

const writeText = vi.fn();
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: (t: string) => writeText(t) }));
const { copyButton } = await import("./liveCopy");

describe("copyButton", () => {
  it("shows that it copied, or that it could not, then goes back", async () => {
    vi.useFakeTimers();
    const b = copyButton("npm i");
    writeText.mockResolvedValueOnce(undefined);
    b.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(writeText).toHaveBeenCalledWith("npm i");
    expect(b.dataset.state).toBe("done");
    await vi.advanceTimersByTimeAsync(2000);
    expect(b.dataset.state).toBe("idle");
    writeText.mockRejectedValueOnce(new Error("no clipboard"));
    b.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(b.getAttribute("aria-label")).toBe("Copy failed");
    vi.useRealTimers();
  });
});
