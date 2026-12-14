import { describe, expect, it } from "vitest";
import { recordFrames } from "./recordFrames";

const png = (n: number) => Uint8Array.of(n);

describe("recordFrames", () => {
  it("prepare → capture の順に 1 コマずつ進み、名前は 0 埋めの連番", async () => {
    const log: string[] = [];
    const r = await recordFrames({
      count: 3,
      prepare: async (i) => (log.push(`p${i}`), true),
      capture: async () => (log.push("c"), png(log.length)),
    });
    expect(log).toEqual(["p0", "c", "p1", "c", "p2", "c"]);
    expect(r.ok && r.entries.map((e) => e.name)).toEqual(["f-00001.png", "f-00002.png", "f-00003.png"]);
  });
  it("中止で途中終了し、途中の分は返さない", async () => {
    const ac = new AbortController();
    const r = await recordFrames({
      count: 5,
      prepare: async () => true,
      capture: async () => png(1),
      onProgress: (d) => { if (d === 2) ac.abort(); },
      signal: ac.signal,
    });
    expect(r).toEqual({ ok: false, reason: "canceled", index: 2 });
  });
  it("取れないコマがあれば詰めずに失敗にする", async () => {
    let n = 0;
    const r = await recordFrames({ count: 4, prepare: async () => true, capture: async () => (++n === 3 ? null : png(1)) });
    expect(r).toEqual({ ok: false, reason: "capture-failed", index: 2 });
  });
  it("prepare の失敗でも失敗にする", async () => {
    const r = await recordFrames({ count: 3, prepare: async (i) => i < 1, capture: async () => png(1) });
    expect(r).toEqual({ ok: false, reason: "prepare-failed", index: 1 });
  });
});
