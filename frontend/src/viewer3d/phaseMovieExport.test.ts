import { describe, expect, it } from "vitest";
import { PhaseDirector } from "../viewer/phaseDirector";
import { exportPhaseMovie } from "./phaseMovieExport";
import type { PhaseSource } from "../viewer/phaseVolumes";

const G = { dims: [2, 2, 2] as [number, number, number], spacing: [1, 1, 1] as [number, number, number], origin: [0, 0, 0] as [number, number, number], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
const sources: PhaseSource[] = [0, 1, 2].map((t) => ({ key: `t${t}`, label: `T${t + 1}`, studyUid: "S", seriesUid: "R", c: 0, t }));

function mk(start = 1) {
  const applied: number[] = [];
  const dir = new PhaseDirector({
    sources, startIndex: start, hold: true,
    ensure: async (i) => `v${i}`,
    read: (id) => ({ values: Float32Array.of(Number(id.slice(1))), geom: G }),
    currentGeom: () => G,
    apply: (i) => applied.push(i),
    release: () => undefined,
    blockers: () => ({ total: 0, objects: 0, measurements: 0, bone: false }),
    discard: () => undefined,
  });
  dir.setStartVolume(`v${start}`);
  return { dir, applied };
}

describe("exportPhaseMovie", () => {
  it("全時相を先頭から 1 周して撮り、元の時相へ戻す", async () => {
    const { dir, applied } = mk(1);
    const shown: number[] = [];
    let zipLen = 0;
    const r = await exportPhaseMovie({
      director: dir, fps: 8,
      capture: async () => (shown.push(dir.getState().index), Uint8Array.of(1)),
      encode: async (zip, fps) => { zipLen = zip.length; expect(fps).toBe(8); return Uint8Array.of(9); },
      save: async () => ({ ok: true }),
    });
    expect(r).toEqual({ ok: true });
    expect(shown).toEqual([0, 1, 2]);
    expect(zipLen).toBeGreaterThan(0);
    expect(dir.getState().index).toBe(1);
    expect(applied.at(-1)).toBe(1);
  });
  it("中止では保存せず、元の時相へ戻る", async () => {
    const { dir } = mk(2);
    const ac = new AbortController();
    let saved = false;
    const r = await exportPhaseMovie({
      director: dir, fps: 5, signal: ac.signal,
      capture: async () => (ac.abort(), Uint8Array.of(1)),
      encode: async () => Uint8Array.of(1),
      save: async () => (saved = true, { ok: true }),
    });
    expect(r).toEqual({ ok: false, reason: "canceled" });
    expect(saved).toBe(false);
    expect(dir.getState().index).toBe(2);
  });
  it("422 は ffmpeg が無い、それ以外は失敗", async () => {
    const a = mk(0);
    const r1 = await exportPhaseMovie({ director: a.dir, fps: 5, capture: async () => Uint8Array.of(1), encode: async () => { throw Object.assign(new Error("x"), { status: 422 }); }, save: async () => ({ ok: true }) });
    expect(r1).toMatchObject({ ok: false, reason: "needs-ffmpeg" });
    const b = mk(0);
    const r2 = await exportPhaseMovie({ director: b.dir, fps: 5, capture: async () => Uint8Array.of(1), encode: async () => { throw new Error("x"); }, save: async () => ({ ok: true }) });
    expect(r2).toMatchObject({ ok: false, reason: "encode-failed" });
  });
});
