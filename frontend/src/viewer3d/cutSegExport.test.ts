/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 切り取りの SEG 保存の組み立て: 前景の面が総当たりと一致し、格子が合わなければ断り、往復で同じマスクに戻る。
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { VolumeGeom } from "../viewer/labelVolume";

const refGeometry = vi.fn();
vi.mock("../plugins/pluginExportApi", async (orig) => ({ ...(await orig<typeof import("../plugins/pluginExportApi")>()), refGeometry: (...a: unknown[]) => refGeometry(...a) }));

import { CUT_SEG_DESCRIPTION, CUT_SEG_LABEL, gridOf, prepareCutSegExport, saveCutSeg, type RemovedSlices } from "./cutSegExport";
import { segToDisplayMask } from "./cutSegImport";

const DIMS: [number, number, number] = [5, 4, 3];
const GEOM: VolumeGeom = { dims: DIMS, spacing: [0.7, 0.7, 2.5], origin: [-10, -20, 30], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
// 消えているボクセル (i,j,k)。総当たりの期待値を、別の書き方（この座標の一覧）で持つ。
const REMOVED: [number, number, number][] = [[0, 0, 0], [4, 3, 0], [2, 1, 2], [2, 2, 2], [3, 1, 2]];

function slices(removed = REMOVED, ops = 2): RemovedSlices {
  return {
    geom: GEOM,
    getOpsCount: () => ops,
    removedSlice: (k) => {
      const m = new Uint8Array(DIMS[0] * DIMS[1]);
      let any = false;
      for (const [i, j, kk] of removed) if (kk === k) { m[j * DIMS[0] + i] = 1; any = true; }
      return any ? m : null;
    },
  };
}
const ref = (shift = 0) => ({
  studyUid: "1.2.3",
  rows: DIMS[1],
  columns: DIMS[0],
  iop: [1, 0, 0, 0, 1, 0],
  pixelSpacing: [0.7, 0.7] as [number, number],
  frameOfReferenceUid: "1.2.9",
  slices: [0, 1, 2].map((k) => ({ sopInstanceUid: `1.2.3.${k}`, ipp: [-10, -20, 30 + 2.5 * k + shift] as [number, number, number] })),
});
const SRC = { studyUid: "1.2.3", seriesUid: "1.2.4" };
const b64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

describe("gridOf", () => {
  it("単位の向きなら、IOP は x・y 軸、sliceStep は z の間隔", () => {
    const g = gridOf(GEOM);
    expect(g.iop).toEqual([1, 0, 0, 0, 1, 0]);
    expect(g.sliceStep).toEqual([0, 0, 2.5]);
    expect(g.ipp).toEqual([-10, -20, 30]);
  });
  it("向きが回っていても、列＝各添字軸の方向から IOP・sliceStep を取る", () => {
    const g = gridOf({ ...GEOM, direction: [0, 1, 0, 1, 0, 0, 0, 0, -1] });
    expect(g.iop).toEqual([0, 1, 0, 1, 0, 0]);
    expect(g.sliceStep).toEqual([0, 0, -2.5]);
  });
});

describe("prepareCutSegExport", () => {
  beforeEach(() => refGeometry.mockReset());

  it("元シリーズに画素間隔が無ければ断る（0 を書かない）", async () => {
    refGeometry.mockResolvedValue({ ...ref(), pixelSpacing: [0, 0] });
    expect(await prepareCutSegExport(SRC, slices())).toEqual({ ok: false, reason: "no-spacing" });
  });

  it("前景のあるスライスだけを、元スライスの SOP・IPP つきで、総当たりと一致する面にする（正例）", async () => {
    refGeometry.mockResolvedValue(ref());
    const r = await prepareCutSegExport(SRC, slices());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.foregroundVoxels).toBe(REMOVED.length);
    expect(r.slices).toBe(2);
    const seg = r.request.segments[0];
    expect(seg.label).toBe(CUT_SEG_LABEL);
    expect(r.request.seriesDescription).toBe(CUT_SEG_DESCRIPTION);
    expect(r.request.producer).toBeNull();
    expect(seg.frames.map((f) => f.sopInstanceUid)).toEqual(["1.2.3.0", "1.2.3.2"]);
    expect(seg.frames[1].imagePositionPatient).toEqual([-10, -20, 35]);
    for (const f of seg.frames) {
      const k = Number(f.sopInstanceUid.slice(-1));
      const plane = b64(f.mask);
      for (let j = 0; j < DIMS[1]; j++) for (let i = 0; i < DIMS[0]; i++) {
        const want = REMOVED.some(([a, b, c]) => a === i && b === j && c === k) ? 1 : 0;
        expect(plane[j * DIMS[0] + i], `i${i} j${j} k${k}`).toBe(want);
      }
    }
  });

  it("書き出して読み戻すと、同じマスクに戻る（往復）", async () => {
    refGeometry.mockResolvedValue(ref());
    const r = await prepareCutSegExport(SRC, slices());
    if (!r.ok) throw new Error("not ok");
    const sopToK = new Map([["1.2.3.0", 0], ["1.2.3.1", 1], ["1.2.3.2", 2]]);
    const back = segToDisplayMask(
      { rows: DIMS[1], columns: DIMS[0], segments: [{ number: 1, label: CUT_SEG_LABEL, color: null, description: null, frames: r.request.segments[0].frames.map((f) => ({ referencedSopInstanceUid: f.sopInstanceUid, imagePositionPatient: f.imagePositionPatient, mask: f.mask })) }] },
      GEOM,
      sopToK,
    );
    expect(back.ok).toBe(true);
    if (!back.ok) return;
    const want = new Uint8Array(DIMS[0] * DIMS[1] * DIMS[2]);
    for (const [i, j, k] of REMOVED) want[(k * DIMS[1] + j) * DIMS[0] + i] = 1;
    expect(Array.from(back.mask)).toEqual(Array.from(want));
    expect(back.foregroundVoxels).toBe(REMOVED.length);
  });

  it("元シリーズの格子と合わない（スライス位置が 0.5 mm ずれ）なら断り、理由を返す（負例。ずれた場所へ保存しない）", async () => {
    refGeometry.mockResolvedValue(ref(0.5));
    const r = await prepareCutSegExport(SRC, slices());
    expect(r).toMatchObject({ ok: false, reason: "grid-mismatch" });
    if (!r.ok) expect(r.detail).toMatch(/ずれ/);
  });

  it("スライス数・面内の大きさが違っても断る", async () => {
    refGeometry.mockResolvedValue({ ...ref(), slices: ref().slices.slice(0, 2) });
    expect(await prepareCutSegExport(SRC, slices())).toMatchObject({ ok: false, reason: "grid-mismatch" });
    refGeometry.mockResolvedValue({ ...ref(), columns: 6 });
    expect(await prepareCutSegExport(SRC, slices())).toMatchObject({ ok: false, reason: "grid-mismatch" });
  });

  it("切り取りが 0 回・前景が 0・元シリーズが読めない・中断は、それぞれの理由で断る", async () => {
    refGeometry.mockResolvedValue(ref());
    expect(await prepareCutSegExport(SRC, slices(REMOVED, 0))).toMatchObject({ ok: false, reason: "no-cuts" });
    expect(await prepareCutSegExport(SRC, slices([], 1))).toMatchObject({ ok: false, reason: "empty" });
    refGeometry.mockResolvedValue("元シリーズのスライスを解決できません");
    expect(await prepareCutSegExport(SRC, slices())).toMatchObject({ ok: false, reason: "no-reference" });
    refGeometry.mockResolvedValue(ref());
    const big: RemovedSlices = { ...slices(), geom: { ...GEOM, dims: [5, 4, 3] } };
    expect(await prepareCutSegExport(SRC, big, undefined, () => true)).toMatchObject({ ok: false, reason: "cancelled" });
  });
});

describe("saveCutSeg", () => {
  beforeEach(() => refGeometry.mockResolvedValue(ref()));
  it("保存の結果（新シリーズ UID・前景数・スライス数）を返す。失敗は save-failed", async () => {
    const ok = await saveCutSeg(SRC, slices(), undefined, undefined, async () => ({ seriesInstanceUid: "9.9" }));
    expect(ok).toEqual({ ok: true, seriesInstanceUid: "9.9", foregroundVoxels: REMOVED.length, slices: 2 });
    const bad = await saveCutSeg(SRC, slices(), undefined, undefined, async () => {
      throw new Error("HTTP 500");
    });
    expect(bad).toMatchObject({ ok: false, reason: "save-failed" });
  });
  it("断った（格子が合わない）ときは、保存の要求を一度も送らない", async () => {
    refGeometry.mockResolvedValue(ref(1));
    const commit = vi.fn();
    expect(await saveCutSeg(SRC, slices(), undefined, undefined, commit)).toMatchObject({ ok: false, reason: "grid-mismatch" });
    expect(commit).not.toHaveBeenCalled();
  });
});
