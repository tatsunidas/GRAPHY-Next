/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import type { LpsPoint } from "./patientGeometry";
import { placeOnSlice, type SlicePlane } from "./proposalSlice";

// 30° 傾いた面を法線方向に 2 mm ずつ
const n: LpsPoint = [0, -0.5, Math.sqrt(3) / 2];
const r: LpsPoint = [1, 0, 0];
const c: LpsPoint = [0, Math.sqrt(3) / 2, 0.5];
const slices: SlicePlane[] = [0, 1, 2, 3].map((k) => ({ ipp: [10 + n[0] * 2 * k, 20 + n[1] * 2 * k, 30 + n[2] * 2 * k], normal: n }));
const at = (k: number, u: number, v: number, off = 0): LpsPoint =>
  [0, 1, 2].map((i) => slices[k].ipp[i] + r[i] * u + c[i] * v + n[i] * off) as LpsPoint;
const square = (k: number, off = 0) => [at(k, 0, 0, off), at(k, 10, 0, off), at(k, 10, 10, off), at(k, 0, 10, off)];

describe("placeOnSlice", () => {
  it("面に乗る輪郭はそのスライス、半間隔以内なら置く", () => {
    expect(placeOnSlice(square(2), slices, 1)).toMatchObject({ ok: true, sliceIndex: 2 });
    expect(placeOnSlice(square(2, 0.99), slices, 1)).toMatchObject({ ok: true, sliceIndex: 2 });
    expect(placeOnSlice(square(3, 0.99), slices, 1)).toMatchObject({ ok: true, sliceIndex: 3 });
  });
  it("範囲の外・斜めに横切る輪郭は置かない", () => {
    expect(placeOnSlice(square(3, 1.01), slices, 1)).toEqual({ ok: false, reason: "off-slice" });
    expect(placeOnSlice([at(1, 0, 0), at(2, 10, 0), at(1, 10, 10)], slices, 0.5)).toEqual({ ok: false, reason: "off-slice" });
  });
  it("数でない頂点・スライスなし", () => {
    expect(placeOnSlice([[NaN, 0, 0]], slices, 1)).toEqual({ ok: false, reason: "not-finite" });
    expect(placeOnSlice([], slices, 1)).toEqual({ ok: false, reason: "not-finite" });
    expect(placeOnSlice(square(0), [], 1)).toEqual({ ok: false, reason: "no-slice" });
    expect(placeOnSlice(square(0), slices, NaN)).toEqual({ ok: false, reason: "no-slice" });
  });
});
