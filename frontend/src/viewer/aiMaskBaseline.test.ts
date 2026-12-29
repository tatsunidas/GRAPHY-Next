/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import { hasOverlap } from "../inference/segOverlap";
import { framesFromGrid } from "./aiSegMpr";
import { compareWithBaseline } from "./aiMaskBaseline";
import type { AiGrid } from "./aiSegGeometry";

const grid: AiGrid = { dims: [2, 2, 3], spacing: [1, 1, 2], ipp: [0, 0, 0], iop: [1, 0, 0, 0, 1, 0], sliceStep: [0, 0, 2] };
const slices = [0, 1, 2].map((k) => ({ sop: `s${k}`, ipp: [0, 0, 2 * k] as [number, number, number], k }));
/** スライスごとの 4 画素。 */
const mask = (...planes: number[][]) => new Uint8Array(planes.flat());
const saved = (m: Uint8Array) =>
  slices.map((s) => {
    const p = m.subarray(s.k * 4, s.k * 4 + 4);
    return { sopInstanceUid: s.sop, imagePositionPatient: s.ipp, mask: p.some(Boolean) ? btoa(String.fromCharCode(...p)) : "" };
  });

describe("確定してから保存するまでの修正量", () => {
  const before = mask([1, 1, 1, 0], [0, 0, 0, 0], [1, 0, 0, 0]);
  const base = framesFromGrid(grid, before, slices, "m")!;
  it("真値の分かるマスクで、追加・削除・Dice が合う（片方にしか無いスライスも数える）", () => {
    // 1 枚目で 1 画素削除、2 枚目に 2 画素追加、3 枚目は全部消す
    const after = mask([1, 1, 0, 0], [1, 1, 0, 0], [0, 0, 0, 0]);
    const [l] = compareWithBaseline(base, 2, saved(after), "m").labels;
    expect([l.beforeVoxels, l.afterVoxels, l.addedVoxels, l.removedVoxels]).toEqual([4, 4, 2, 2]);
    expect(l.dice).toBeCloseTo((2 * 2) / 8);
    expect(l.addedMl).toBeCloseTo(0.004);
  });
  it("直していなければ Dice 1、両方空なら計算できない（値を入れない）", () => {
    expect(compareWithBaseline(base, 2, saved(before), "m").labels[0].dice).toBe(1);
    const empty = { rows: 2, columns: 2, segments: [] };
    expect(compareWithBaseline(empty, 2, saved(new Uint8Array(12)), "m").labels[0].dice).toBeNull();
  });
});

describe("framesFromGrid", () => {
  it("前景のあるスライスに元の画像が無ければ作らない", () => {
    const m = mask([0, 0, 0, 0], [0, 0, 0, 0], [1, 0, 0, 0]);
    expect(framesFromGrid(grid, m, slices.slice(0, 2), "m")).toBeNull();
    expect(framesFromGrid(grid, m, slices, "m")!.segments[0].frames.map((f) => f.referencedSopInstanceUid)).toEqual(["s2"]);
  });
});

describe("hasOverlap", () => {
  const seg = (bytes: number[], sop = "a") => ({ frames: [{ referencedSopInstanceUid: sop, imagePositionPatient: [0, 0, 0], mask: btoa(String.fromCharCode(...bytes)) }] });
  it("同じスライスの同じ画素を持つときだけ true", () => {
    expect(hasOverlap([seg([1, 0]), seg([1, 1])])).toBe(true);
    expect(hasOverlap([seg([1, 0]), seg([0, 1])])).toBe(false);
    expect(hasOverlap([seg([1, 0]), seg([1, 0], "b")])).toBe(false);
  });
});
