/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import type { Vec3 } from "./crossPoint";
import { transferEntryToStack, type RoiWorldEntry, type TransferDest } from "./roiTransfer";

const FOR = "1.2.3.4";
/** 軸位の宛先スタック。画素間隔 sp mm・原点 (ox,oy)・スライス z=z0+k*dz。toPx は (x-ox)/sp（左上 0＝画素の左上隅）。 */
function stack(opts: { n: number; z0?: number; dz?: number; sp?: number; ox?: number; oy?: number; forUid?: string | null; zs?: number[] }): TransferDest {
  const { n, z0 = 0, dz = 2, sp = 1, ox = 0, oy = 0 } = opts;
  const zs = opts.zs ?? Array.from({ length: n }, (_, k) => z0 + k * dz);
  return {
    imageIds: zs.map((_, k) => `img${k}`),
    ipps: zs.map((z) => [ox, oy, z] as Vec3),
    normal: [0, 0, 1],
    frameOfReferenceUid: opts.forUid === undefined ? FOR : opts.forUid,
    toPx: (_id, w) => [(w[0] - ox) / sp, (w[1] - oy) / sp],
  };
}
/** 平面 z=zPlane 上の円（頂点 m 個）を、中心 (cx,cy)・半径 r で。 */
function circle(cx: number, cy: number, zPlane: number, r: number, over: Partial<RoiWorldEntry> = {}): RoiWorldEntry {
  const m = 16;
  const poly = Array.from({ length: m }, (_, i) => [cx + r * Math.cos((2 * Math.PI * i) / m), cy + r * Math.sin((2 * Math.PI * i) / m), zPlane]);
  return { tool: "CircleROI", pointsWorld: [], polylineWorld: poly, frameOfReferenceUid: FOR, hasGeometry: true, ...over };
}
const centroid = (p: ReadonlyArray<ArrayLike<number>>) => [0, 1].map((k) => p.reduce((a, q) => a + q[k], 0) / p.length);
const radius = (p: ReadonlyArray<ArrayLike<number>>, c: number[]) => Math.max(...p.map((q) => Math.hypot(q[0] - c[0], q[1] - c[1])));

describe("transferEntryToStack", () => {
  it("正例: 画素間隔の違う宛先（4 mm → 1 mm）でも、重心は患者座標の同じ場所・半径は実寸のまま", () => {
    const src = circle(30, 20, 7.4, 8);
    const dst = stack({ n: 20, dz: 2, sp: 1, ox: -10, oy: -10 });
    const r = transferEntryToStack(src, dst);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const c = centroid(r.entry.polylinePx);
    expect(c[0]).toBeCloseTo(30 + 10, 6); // (30 - ox)/sp
    expect(c[1]).toBeCloseTo(20 + 10, 6);
    expect(radius(r.entry.polylinePx, c)).toBeCloseTo(8, 6); // sp=1 なので画素 = mm
    expect(r.sliceIndex).toBe(4); // z=7.4 に最も近い 8（k=4）。距離 0.6
    expect(r.distMm).toBeCloseTo(0.6, 9);
  });
  it("正例: 画素間隔が大きい宛先（0.5 mm → 4 mm）でも実寸を保つ（画素では半径が 1/8）", () => {
    const src = circle(40, 40, 0, 16);
    const dst = stack({ n: 5, dz: 8, sp: 4 });
    const r = transferEntryToStack(src, dst);
    expect(r.ok && r.sliceIndex).toBe(0);
    if (r.ok) expect(radius(r.entry.polylinePx, centroid(r.entry.polylinePx))).toBeCloseTo(16 / 4, 6);
  });
  it("正例: スライスが不均一間隔でも、最も近い面を選ぶ", () => {
    const dst = stack({ n: 0, zs: [0, 1, 5, 6, 20] });
    const r = transferEntryToStack(circle(5, 5, 5.4, 3), dst);
    expect(r.ok && r.sliceIndex).toBe(2);
  });
  it("正例: handles だけ（点ツール）・text・label などの付帯情報を持ち越す", () => {
    const src: RoiWorldEntry = { tool: "ArrowAnnotate", pointsWorld: [[3, 4, 2], [8, 9, 2]], polylineWorld: [], frameOfReferenceUid: FOR, hasGeometry: true, text: "病変", label: "L1", style: { color: "#f00" } };
    const r = transferEntryToStack(src, stack({ n: 4 }));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.entry.pointsPx).toEqual([[3, 4], [8, 9]]);
      expect(r.entry.polylinePx).toEqual([]);
      expect(r.entry.text).toBe("病変");
      expect(r.entry.label).toBe("L1");
      expect(r.entry.style).toEqual({ color: "#f00" });
    }
  });
  it("正例: 斜めの宛先（法線が z から傾く）でも、頂点は宛先の面上に載る", () => {
    // 宛先の面: 法線 n=(0,sinA,cosA)。IPP の z を面に沿って変える代わりに、ここでは toPx が面内の 2 軸（x と y'）を返す。
    const A = Math.PI / 12;
    const n: Vec3 = [0, Math.sin(A), Math.cos(A)];
    const ipps: Vec3[] = [0, 1, 2, 3].map((k) => [0, 0, 0 + k * 2 / Math.cos(A)] as Vec3).map((p) => p);
    const dst: TransferDest = {
      imageIds: ["a", "b", "c", "d"], ipps, normal: n, frameOfReferenceUid: FOR,
      toPx: (_i, w) => [w[0], w[1] * Math.cos(A) - w[2] * Math.sin(A)],
    };
    // 宛先の面（法線方向 s = n·p）に載っている点だけの ROI（s=ipps[1]·n）。
    const s1 = ipps[1][2] * n[2];
    const pts = [[0, 0], [10, 0], [10, 10], [0, 10]].map(([x, yp]) => [x, yp * Math.cos(A) + s1 * n[1], -yp * Math.sin(A) + s1 * n[2]]);
    const r = transferEntryToStack({ tool: "PlanarFreehandROI", pointsWorld: [], polylineWorld: pts, frameOfReferenceUid: FOR, hasGeometry: true }, dst);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.sliceIndex).toBe(1);
  });
  it("負例: 元に幾何が無い・頂点が非有限 → noGeometry", () => {
    expect(transferEntryToStack(circle(1, 1, 0, 2, { hasGeometry: false }), stack({ n: 3 }))).toEqual({ ok: false, reason: "noGeometry" });
    expect(transferEntryToStack(circle(1, 1, 0, 2, { polylineWorld: [[NaN, 0, 0]] }), stack({ n: 3 }))).toEqual({ ok: false, reason: "noGeometry" });
    expect(transferEntryToStack(circle(1, 1, 0, 2, { polylineWorld: [] }), stack({ n: 3 }))).toEqual({ ok: false, reason: "noGeometry" });
  });
  it("負例: 宛先に幾何が無い → noGeometry", () => {
    const d = stack({ n: 3 });
    expect(transferEntryToStack(circle(1, 1, 0, 2), { ...d, normal: null })).toEqual({ ok: false, reason: "noGeometry" });
    expect(transferEntryToStack(circle(1, 1, 0, 2), { ...d, ipps: [null, null, null] })).toEqual({ ok: false, reason: "noGeometry" });
  });
  it("負例: Frame of Reference が違う・分からない（元でも宛先でも空）→ forMismatch。不明を一致とみなさない", () => {
    expect(transferEntryToStack(circle(1, 1, 0, 2), stack({ n: 3, forUid: "9.9.9" }))).toEqual({ ok: false, reason: "forMismatch" });
    expect(transferEntryToStack(circle(1, 1, 0, 2), stack({ n: 3, forUid: null }))).toEqual({ ok: false, reason: "forMismatch" });
    expect(transferEntryToStack(circle(1, 1, 0, 2), stack({ n: 3, forUid: "" }))).toEqual({ ok: false, reason: "forMismatch" });
    expect(transferEntryToStack(circle(1, 1, 0, 2, { frameOfReferenceUid: null }), stack({ n: 3 }))).toEqual({ ok: false, reason: "forMismatch" });
  });
  it("負例: ROI の面が宛先の範囲の外 → outOfRange（端から間隔の半分以内なら範囲内）", () => {
    const d = stack({ n: 5, dz: 2 }); // z = 0..8
    expect(transferEntryToStack(circle(5, 5, 9.0, 2), d).ok).toBe(true); // 端 8 から 1.0 ＝半分ちょうど
    expect(transferEntryToStack(circle(5, 5, 9.2, 2), d)).toEqual({ ok: false, reason: "outOfRange" });
    expect(transferEntryToStack(circle(5, 5, -1.5, 2), d)).toEqual({ ok: false, reason: "outOfRange" });
  });
  it("負例: ROI の面が宛先の面と大きく傾いている → tilted（全頂点の最大で見る）", () => {
    // 宛先は z 面（間隔 2 mm → 担当範囲 ±1 mm）。ROI は z が 0〜6 に傾く（重心 z=3）。
    const poly = [[0, 0, 0], [10, 0, 0], [10, 10, 6], [0, 10, 6]];
    const r = transferEntryToStack({ tool: "PlanarFreehandROI", pointsWorld: [], polylineWorld: poly, frameOfReferenceUid: FOR, hasGeometry: true }, stack({ n: 5, dz: 2 }));
    expect(r).toEqual({ ok: false, reason: "tilted" });
  });
  it("負例: 頂点が 1 つでも宛先の画素へ写せない → 全体を拒否（一部だけ写さない）", () => {
    const d = stack({ n: 3 });
    let n = 0;
    const r = transferEntryToStack(circle(5, 5, 0, 3), { ...d, toPx: (id, w) => (++n === 7 ? null : d.toPx(id, w)) });
    expect(r).toEqual({ ok: false, reason: "unmappable" });
  });
  it("1 枚だけの宛先は、面と同一（1e-3 mm）のときだけ写す", () => {
    const d = stack({ n: 1 });
    expect(transferEntryToStack(circle(5, 5, 0, 2), d).ok).toBe(true);
    expect(transferEntryToStack(circle(5, 5, 0.5, 2), d).ok).toBe(false);
  });
});
