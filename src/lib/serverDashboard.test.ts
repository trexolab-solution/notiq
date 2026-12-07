import { describe, expect, it } from "vitest";
import { dashboardEntries, runLimited, summarize, worstPercent } from "./serverDashboard";

describe("server dashboard helpers", () => {
  it("lists only saved servers, by name", () => {
    expect(dashboardEntries([
      { rel: "b/Zeta.nqv", ext: "ssh" }, { rel: "Alpha.nqv", ext: "ssh" }, { rel: "Note.nqv", ext: "md" },
      { rel: "Old.nqv", ext: "ssh", trashed_at: 5 }, { rel: "dir", ext: "", dir: true },
    ])).toEqual([{ rel: "Alpha.nqv", name: "Alpha" }, { rel: "b/Zeta.nqv", name: "Zeta" }]);
  });

  it("sums a reading up to the fullest disk and the worst percentage", () => {
    const s = summarize({
      supported: true, system: "Linux", hostname: null, os: null, kernel: null, arch: null, cpuModel: null, uptimeSecs: 60, cores: 1,
      cpuPercent: 10, load: null, memory: { total: 200, used: 50, available: 150, cached: 0 }, swap: null, disksMore: 0,
      disks: [{ mount: "/", device: "", fsType: "", total: 100, used: 20, available: 80 }, { mount: "/data", device: "", fsType: "", total: 100, used: 80, available: 20 }],
    });
    expect(s).toEqual({ cpu: 10, memory: 25, disk: { pct: 80, mount: "/data" }, uptimeSecs: 60 });
    expect(worstPercent(s)).toBe(80);
  });

  it("runs at most `limit` jobs at once and goes on after a failure", async () => {
    let running = 0, most = 0, done = 0;
    const job = (fail = false) => async () => {
      running++; most = Math.max(most, running);
      await new Promise((r) => setTimeout(r, 1));
      running--; done++;
      if (fail) throw new Error("x");
    };
    await runLimited([job(), job(true), job(), job(), job()], 2);
    expect(most).toBe(2);
    expect(done).toBe(5);
  });
});
