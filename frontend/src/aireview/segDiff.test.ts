/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import { diffSegs, type SegData, type SegGrid, type Vec3 } from "./segDiff";

const grid: SegGrid = { rows: 4, columns: 4, iop: [1, 0, 0, 0, 1, 0], pixelSpacing: [2, 5], sliceSpacing: 10 };
/** 指定した添字の画素だけ 1。 */
const mask = (...on: number[]) => {
  const m = new Uint8Array(16);
  for (const i of on) m[i] = 1;
  return m;
};
const seg = (frames: [Vec3 | null, Uint8Array][], label = "liver", g: Partial<SegGrid> = {}): SegData => ({
  grid: { ...grid, ...g },
  segments: [{ label, frames: frames.map(([ipp, m]) => ({ ipp, mask: m })) }],
});

// 1 画素 = 2 × 5 × 10 mm3 = 0.1 mL
describe("diffSegs", () => {
  it("追加と削除を別々に数える（片方にしか無いスライスも）", () => {
    const a = seg([[[0, 0, 0], mask(0, 1, 2)]]);
    const b = seg([[[0, 0, 0], mask(1, 2, 3, 4)], [[0, 0, 10], mask(0)]]);
    const d = diffSegs(a, b);
    expect(d.ok).toBe(true);
    if (!d.ok) return;
    const [l] = d.labels;
    expect(l.beforeMl).toBeCloseTo(0.3, 10);
    expect(l.afterMl).toBeCloseTo(0.5, 10);
    expect(l.addedMl).toBeCloseTo(0.3, 10);
    expect(l.removedMl).toBeCloseTo(0.1, 10);
    expect(d.slice?.changed).toBe(3);
  });

  it("図のスライスは、違いが大きくても片方にしか無いものより、両方の版が見えるものを選ぶ", () => {
    const a = seg([[[0, 0, 0], mask(0, 1)]]);
    const b = seg([[[0, 0, 0], mask(0, 2)], [[0, 0, 10], mask(3, 4, 5, 6, 7)]]);
    const d = diffSegs(a, b);
    expect(d.ok && d.slice).toMatchObject({ changed: 2, hasBefore: true, hasAfter: true, ipp: [0, 0, 0] });
  });

  it("両方が見える違いが無ければ片方だけのスライスを選び、どちらかが分かる（元画像の参照も持つ）", () => {
    const a = seg([[[0, 0, 0], mask(0)]]);
    const b = seg([[[0, 0, 0], mask(0)], [[0, 0, 10], mask(1, 2)]]);
    b.segments[0].frames[1].sop = "1.2.3";
    const d = diffSegs(a, b);
    expect(d.ok && d.slice).toMatchObject({ changed: 2, hasBefore: false, hasAfter: true, ipp: [0, 0, 10], sop: "1.2.3" });
  });

  it("同じ SEG なら追加も削除も 0", () => {
    const a = seg([[[0, 0, 0], mask(5, 6)]]);
    const d = diffSegs(a, a);
    expect(d.ok && d.labels[0].addedMl === 0 && d.labels[0].removedMl === 0 && d.labels[0].beforeMl > 0).toBe(true);
  });

  it("ラベルが 1 つずつなら名前が違っても同じ対象。複数なら名前で分ける", () => {
    const one = diffSegs(seg([[[0, 0, 0], mask(0)]], "a"), seg([[[0, 0, 0], mask(0)]], "b"));
    expect(one.ok && one.labels.map((l) => l.label)).toEqual(["a"]);
    const two: SegData = seg([[[0, 0, 0], mask(0)]], "a");
    two.segments.push({ label: "c", frames: [{ ipp: [0, 0, 0], mask: mask(1) }] });
    const d = diffSegs(two, seg([[[0, 0, 0], mask(0)]], "b"));
    expect(d.ok && d.labels.map((l) => l.label).sort()).toEqual(["a", "b", "c"]);
  });

  it.each([
    ["size", { rows: 5 }],
    ["orientation", { iop: [0, 1, 0, 1, 0, 0] }],
    ["pixelSpacing", { pixelSpacing: [2, 4] as [number, number] }],
    ["sliceSpacing", { sliceSpacing: null }],
    ["sliceSpacing", { sliceSpacing: 5 }],
  ] as const)("格子が違うときは理由を返し、数値を出さない: %s", (reason, g) => {
    const d = diffSegs(seg([[[0, 0, 0], mask(0)]]), seg([[[0, 0, 0], mask(0)]], "liver", g as Partial<SegGrid>));
    expect(d).toEqual({ ok: false, reason });
  });

  it("画素やスライスの一部だけずれた格子・位置の無いマスクは比べない", () => {
    const a = seg([[[0, 0, 0], mask(0)]]);
    expect(diffSegs(a, seg([[[1, 0, 0], mask(0)]]))).toEqual({ ok: false, reason: "offGrid" });
    expect(diffSegs(a, seg([[[0, 0, 3], mask(0)]]))).toEqual({ ok: false, reason: "offGrid" });
    expect(diffSegs(a, seg([[null, mask(0)]]))).toEqual({ ok: false, reason: "position" });
    expect(diffSegs(a, seg([[[0, 0, 0], mask(0)], [[0, 0, 0], mask(1)]]))).toEqual({ ok: false, reason: "duplicate" });
  });
});

describe("Dice", () => {
  const grid = { rows: 1, columns: 4, iop: [1, 0, 0, 0, 1, 0], pixelSpacing: [1, 1] as [number, number], sliceSpacing: 1 };
  const seg = (bits: number[]) => ({ grid, segments: [{ label: "a", frames: [{ ipp: [0, 0, 0] as [number, number, number], mask: new Uint8Array(bits) }] }] });
  it("真値と一致し、両方空なら null", () => {
    const d = diffSegs(seg([1, 1, 1, 0]), seg([0, 1, 1, 1]));
    expect(d.ok && [d.labels[0].dice, d.labels[0].addedVoxels, d.labels[0].removedVoxels]).toEqual([(2 * 2) / 6, 1, 1]);
    const e = diffSegs(seg([0, 0, 0, 0]), seg([0, 0, 0, 0]));
    expect(e.ok && e.labels[0].dice).toBeNull();
  });
});
