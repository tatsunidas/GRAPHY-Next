import { describe, expect, it } from "vitest";
import { clampPhase, gridDiff, nextPhase, phaseAvailability, phaseHoldPlan, phaseList, phaseVolumeId } from "./phaseVolumes";
import type { VolumeGeom } from "../viewer/labelVolume";

const geom = (): VolumeGeom => ({ dims: [64, 64, 24], spacing: [1, 1, 2], origin: [0, 0, 0], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] });

describe("phaseList", () => {
  it("4D の 1 シリーズは T ごとに 1 時相", () => {
    const l = phaseList({ studyUid: "S", seriesUid: "R", c: 1, nT: 3 });
    expect(l.map((p) => [p.key, p.label, p.t, p.c, p.seriesUid])).toEqual([
      ["t0", "T1", 0, 1, "R"],
      ["t1", "T2", 1, 1, "R"],
      ["t2", "T3", 2, 1, "R"],
    ]);
  });
  it("時間連結は連結の各シリーズが 1 時相（見出しはシリーズ名）", () => {
    const parts = [
      { part: { study: { studyInstanceUid: "S1" }, series: { seriesInstanceUid: "A" } }, label: "動脈相" },
      { part: { study: { studyInstanceUid: "S2" }, series: { seriesInstanceUid: "B" } }, label: "門脈相" },
    ];
    const l = phaseList({ studyUid: "x", seriesUid: "y", c: 0, nT: 1, parts });
    expect(l.map((p) => [p.studyUid, p.seriesUid, p.label, p.t])).toEqual([["S1", "A", "動脈相", 0], ["S2", "B", "門脈相", 0]]);
  });
  it("時相が 1 つなら空（操作を出さない）", () => {
    expect(phaseList({ studyUid: "S", seriesUid: "R", c: 0, nT: 1 })).toEqual([]);
    expect(phaseList({ studyUid: "S", seriesUid: "R", c: 0, nT: 1, parts: [] })).toEqual([]);
  });
});

describe("gridDiff", () => {
  it("同じ格子は空", () => expect(gridDiff(geom(), geom())).toEqual([]));
  it("許容内のずれは一致とみなす", () => {
    const b = geom();
    b.origin = [5e-5, 0, 0];
    expect(gridDiff(geom(), b)).toEqual([]);
  });
  it("寸法・間隔・原点・向きを 1 つずつずらすと、その項目だけが出る（負例）", () => {
    const d = geom(); d.dims = [64, 64, 25];
    expect(gridDiff(geom(), d)).toEqual(["dims"]);
    const s = geom(); s.spacing = [1, 1, 2.01];
    expect(gridDiff(geom(), s)).toEqual(["spacing"]);
    const o = geom(); o.origin = [0, 0, 0.5];
    expect(gridDiff(geom(), o)).toEqual(["origin"]);
    const r = geom(); r.direction = [1, 0, 0, 0, 0, 1, 0, -1, 0];
    expect(gridDiff(geom(), r)).toEqual(["direction"]);
  });
});

describe("phaseAvailability", () => {
  it("使えるのは時相が 2 つ以上・校正なし・再サンプルでない・動画でないとき", () => {
    expect(phaseAvailability({ phaseCount: 4, calScale: 1, resampled: false })).toEqual({ ok: true });
    expect(phaseAvailability({ phaseCount: 1, calScale: 1, resampled: false })).toEqual({ ok: false, reason: "single-phase" });
    expect(phaseAvailability({ phaseCount: 4, calScale: 0.5, resampled: false })).toEqual({ ok: false, reason: "calibrated" });
    expect(phaseAvailability({ phaseCount: 4, calScale: 1, resampled: true })).toEqual({ ok: false, reason: "resampled" });
    expect(phaseAvailability({ phaseCount: 4, calScale: 1, resampled: false, video: true })).toEqual({ ok: false, reason: "video" });
  });
});

describe("phaseHoldPlan", () => {
  const mb = 1024 * 1024;
  it("全時相＋描画用の複製 2 本が予算に収まれば保持する", () => {
    expect(phaseHoldPlan({ volumeBytes: 100 * mb, phaseCount: 10, budgetBytes: 1200 * mb })).toEqual({ hold: true, neededBytes: 1200 * mb });
  });
  it("1 バイトでも超えれば保持しない（境界）", () => {
    expect(phaseHoldPlan({ volumeBytes: 100 * mb, phaseCount: 10, budgetBytes: 1200 * mb - 1 }).hold).toBe(false);
  });
  it("CT 512×512×300（Int16・157 MB）は、2048 MB の既定で 10 時相は保持でき、20 時相は保持しない", () => {
    const volumeBytes = 512 * 512 * 300 * 2;
    expect(phaseHoldPlan({ volumeBytes, phaseCount: 10, budgetBytes: 2048 * mb }).hold).toBe(true);
    expect(phaseHoldPlan({ volumeBytes, phaseCount: 20, budgetBytes: 2048 * mb }).hold).toBe(false);
  });
  it("体積 0 は保持しない", () => expect(phaseHoldPlan({ volumeBytes: 0, phaseCount: 4, budgetBytes: 1e12 }).hold).toBe(false));
});

describe("nextPhase / clampPhase / phaseVolumeId", () => {
  it("再生の刻み", () => {
    expect(nextPhase(0, 4, true)).toBe(1);
    expect(nextPhase(3, 4, true)).toBe(0);
    expect(nextPhase(3, 4, false)).toBeNull();
    expect(nextPhase(0, 1, true)).toBeNull();
  });
  it("範囲外は端に丸め、整数でなければ null", () => {
    expect(clampPhase(-3, 4)).toBe(0);
    expect(clampPhase(9, 4)).toBe(3);
    expect(clampPhase(2, 4)).toBe(2);
    expect(clampPhase(1.5, 4)).toBeNull();
    expect(clampPhase("1", 4)).toBeNull();
    expect(clampPhase(0, 0)).toBeNull();
  });
  it("ボリューム ID は鍵・c・t を含む", () => {
    expect(phaseVolumeId("v:S", { key: "t2", c: 1, t: 2 })).toBe("v:S|ph:t2|c1|t2");
  });
});
