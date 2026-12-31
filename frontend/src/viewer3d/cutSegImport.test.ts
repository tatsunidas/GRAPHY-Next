/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 保存した SEG を表示の格子に載せる: SOP で位置を決め、体積に無いフレームがあれば適用しない。
import { describe, expect, it } from "vitest";
import type { VolumeGeom } from "../viewer/labelVolume";
import { CUT_SEG_LABEL } from "./cutSegExport";
import { pickCutSegment, segToDisplayMask } from "./cutSegImport";

const GEOM: VolumeGeom = { dims: [3, 2, 2], spacing: [1, 1, 1], origin: [0, 0, 0], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
const plane = (cells: number[]) => btoa(String.fromCharCode(...Array.from({ length: 6 }, (_, i) => (cells.includes(i) ? 1 : 0))));
const seg = (label: string, frames: { sop: string | null; cells: number[] }[]) => ({
  number: 1, label, color: null, description: null,
  frames: frames.map((f) => ({ referencedSopInstanceUid: f.sop, imagePositionPatient: null, mask: plane(f.cells) })),
});
const MAP = new Map([["a", 0], ["b", 1]]);
const res = (segments: ReturnType<typeof seg>[], over: Partial<{ rows: number; columns: number }> = {}) => ({ rows: 2, columns: 3, segments, ...over });

describe("segToDisplayMask", () => {
  it("フレームを referencedSop の格子番号の面に置く（フレームの並びに依らない）", () => {
    const r = segToDisplayMask(res([seg(CUT_SEG_LABEL, [{ sop: "b", cells: [0, 5] }, { sop: "a", cells: [2] }])]), GEOM, MAP);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(Array.from(r.mask)).toEqual([0, 0, 1, 0, 0, 0, /* k=1 */ 1, 0, 0, 0, 0, 1]);
    expect(r.foregroundVoxels).toBe(3);
  });
  it("体積に無いスライスのフレームが 1 つでもあれば、適用しない（負例。一部だけ切れた状態を作らない）", () => {
    const r = segToDisplayMask(res([seg(CUT_SEG_LABEL, [{ sop: "a", cells: [0] }, { sop: "zzz", cells: [1] }])]), GEOM, MAP);
    expect(r).toMatchObject({ ok: false, reason: "frames-outside", detail: "1" });
  });
  it("参照の SOP が無いフレームも、体積の外として断る", () => {
    expect(segToDisplayMask(res([seg(CUT_SEG_LABEL, [{ sop: null, cells: [0] }])]), GEOM, MAP)).toMatchObject({ ok: false, reason: "frames-outside" });
  });
  it("面内の大きさが違えば断る。前景が無ければ断る", () => {
    expect(segToDisplayMask(res([seg(CUT_SEG_LABEL, [{ sop: "a", cells: [0] }])], { columns: 4 }), GEOM, MAP)).toMatchObject({ ok: false, reason: "grid" });
    expect(segToDisplayMask(res([seg(CUT_SEG_LABEL, [{ sop: "a", cells: [] }])]), GEOM, MAP)).toMatchObject({ ok: false, reason: "empty" });
  });
});

describe("pickCutSegment", () => {
  it("1 セグメントならそれ、複数なら「3D Cut (removed)」の 1 つ、決められなければ null", () => {
    const one = seg("liver", []);
    expect(pickCutSegment(res([one]))).toBe(one);
    const cut = seg(CUT_SEG_LABEL, []);
    expect(pickCutSegment(res([one, cut]))).toBe(cut);
    expect(pickCutSegment(res([one, seg("spleen", [])]))).toBeNull();
    expect(segToDisplayMask(res([one, seg("spleen", [])]), GEOM, MAP)).toMatchObject({ ok: false, reason: "multi-segment" });
  });
});
