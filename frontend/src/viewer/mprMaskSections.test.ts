/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import {
  buildMaskStacks, cropLabels, cropValue, nearestSlice, paintMaskStacks, sampleLabels,
  type LabelPlane, type Section, type SharedMask, type SourceSlice, type Vec3,
} from "./mprMaskGeometry";

const COLS = 12, ROWS = 10, N = 8;
const SX = 0.5, SY = 0.8, DZ = 2;
/** L 字: 縦の棒は i=2..3, j=1..6、横の棒は i=2..8, j=5..6。左右・上下・転置のどれでも形が変わる。 */
const inL = (i: number, j: number) => (i >= 2 && i <= 3 && j >= 1 && j <= 6) || (i >= 2 && i <= 8 && j >= 5 && j <= 6);
const labelOf = (i: number, j: number, k: number) => (k === 3 && inL(i, j) ? (j >= 5 && i > 3 ? 2 : 1) : 0);

/** shear: 1 枚ごとの行方向のずれ（傾いた撮影）。 */
function sources(shear = 0, key = (k: number) => `s${k}#1`): SourceSlice[] {
  return Array.from({ length: N }, (_, k) => ({
    key: key(k), group: "A",
    ipp: [10, 20 + shear * k, 30 + DZ * k], row: [1, 0, 0], col: [0, 1, 0],
    sx: SX, sy: SY, rows: ROWS, cols: COLS,
  }));
}

function planes(keys = (k: number) => [`s${k}#1`]): LabelPlane[] {
  return Array.from({ length: N }, (_, k) => {
    const data = new Uint8Array(COLS * ROWS);
    for (let j = 0; j < ROWS; j++) for (let i = 0; i < COLS; i++) data[j * COLS + i] = labelOf(i, j, k);
    const crop = cropLabels(data, COLS, ROWS, () => true);
    return crop ? { ...crop, rows: ROWS, cols: COLS, keys: keys(k) } : null;
  }).filter((p): p is LabelPlane => !!p);
}

const mask = (p = planes()): SharedMask => ({
  id: "m", planes: p,
  segments: [{ value: 1, color: [255, 0, 0], label: "a" }, { value: 2, color: [0, 255, 0], label: "b" }],
});

const world = (i: number, j: number, k: number, shear = 0): Vec3 => [10 + i * SX, 20 + shear * k + j * SY, 30 + DZ * k];

/** 中心が 1 点 `w` の 1 画素の断面。 */
const at = (w: Vec3): Section => ({ origin: [w[0] - 0.05, w[1] - 0.05, w[2]], du: [0.1, 0, 0], dv: [0, 0.1, 0] });
const valueAt = (w: Vec3, stacks: ReturnType<typeof buildMaskStacks>["stacks"]) => sampleLabels(stacks[0], 1, 1, at(w))[0];

describe("cropLabels", () => {
  it("塗りのある矩形だけを残し、どの画素も元の番号か 0", () => {
    const data = new Uint8Array(COLS * ROWS);
    for (let j = 0; j < ROWS; j++) for (let i = 0; i < COLS; i++) data[j * COLS + i] = labelOf(i, j, 3);
    const c = cropLabels(data, COLS, ROWS, () => true)!;
    expect([c.x0, c.y0, c.w, c.h]).toEqual([2, 1, 7, 6]);
    for (let j = 0; j < ROWS; j++) for (let i = 0; i < COLS; i++) expect(cropValue(c, i, j)).toBe(labelOf(i, j, 3));
  });

  it("表示しない番号は落ちる。残りが無ければ null", () => {
    const data = new Uint8Array([0, 1, 2, 0]);
    expect(Array.from(cropLabels(data, 4, 1, (v) => v === 2)!.data)).toEqual([2]);
    expect(cropLabels(data, 4, 1, () => false)).toBeNull();
  });
});

describe("nearestSlice", () => {
  it("近い方。両端は間隔の半分まで", () => {
    const d = [0, 2, 4, 10];
    expect([-1.01, -1, 0.9, 1.1, 6.9, 7.1, 13, 13.01].map((x) => nearestSlice(d, x))).toEqual([-1, 0, 0, 1, 2, 3, 3, -1]);
  });
});

describe("患者座標でのマスクの当てはめ", () => {
  for (const shear of [0, 0.6]) {
    it(`全ボクセルの中心で元の番号と一致する（1 枚ごとのずれ ${shear} mm）`, () => {
      const { stacks, problem } = buildMaskStacks(sources(shear), [mask()]);
      expect(problem).toBeNull();
      for (let k = 0; k < N; k++) for (let j = 0; j < ROWS; j++) for (let i = 0; i < COLS; i++) {
        expect(valueAt(world(i, j, k, shear), stacks), `${i},${j},${k}`).toBe(labelOf(i, j, k));
      }
    });
  }

  it("反転・転置した位置には塗らない", () => {
    const { stacks } = buildMaskStacks(sources(), [mask()]);
    expect(valueAt(world(2, 1, 3), stacks)).toBe(1);
    for (const [i, j] of [[COLS - 1 - 2, 1], [2, ROWS - 1 - 1], [1, 2]]) expect(valueAt(world(i, j, 3), stacks)).toBe(0);
  });

  it("冠状の断面（行方向の位置を固定）に L 字の縦の棒が出る", () => {
    const { stacks } = buildMaskStacks(sources(), [mask()]);
    // x は列、y は z（1 画素 = 1 mm）
    const labels = sampleLabels(stacks[0], 6, 20, { origin: [10, 20 + 2 * SY, 29], du: [SX * 2, 0, 0], dv: [0, 0, 1] });
    const painted = [...labels].flatMap((v, p) => (v ? [[p % 6, Math.floor(p / 6), v]] : []));
    // k=3（z=36）の前後 1 mm、列 2..3 だけ
    expect(painted).toEqual([[1, 6, 1], [1, 7, 1]]);
  });

  it("別のシリーズ・別の時相の塗りは使わない", () => {
    const { stacks, problem } = buildMaskStacks(sources(0, (k) => `other${k}#1`), [mask()]);
    expect([stacks, problem]).toEqual([[], null]);
  });

  it("全時相で共有する塗りは、どの時相の元画像にも当たる", () => {
    const shared = mask(planes((k) => [`s${k}#1`, `t2-${k}#1`]));
    expect(buildMaskStacks(sources(0, (k) => `t2-${k}#1`), [shared]).stacks).toHaveLength(1);
    expect(buildMaskStacks(sources(0, (k) => `t3-${k}#1`), [shared]).stacks).toHaveLength(0);
  });

  it("画素数・向きが合わないときは描かず、理由を返す", () => {
    const wide = sources().map((s) => ({ ...s, cols: COLS * 2 }));
    expect(buildMaskStacks(wide, [mask()]).problem).toBe("size-mismatch");
    const mixed = sources().map((s, k) => (k === 1 ? { ...s, row: [0, 1, 0], col: [1, 0, 0] } : s));
    expect(buildMaskStacks(mixed, [mask()])).toMatchObject({ stacks: [], problem: "mixed-orientation" });
    const nowhere = sources().map((s, k) => (k === 1 ? { ...s, sx: NaN } : s));
    expect(buildMaskStacks(nowhere, [mask()])).toMatchObject({ stacks: [], problem: "no-geometry" });
  });

  it("重なる塗りは順に重ね、番号の色が混ざる", () => {
    const a = mask();
    const b: SharedMask = { ...mask(), id: "n", segments: a.segments.map((s) => ({ ...s, color: [0, 0, 255] })) };
    const { stacks } = buildMaskStacks(sources(), [a, b]);
    const rgba = new Uint8ClampedArray(4);
    expect(paintMaskStacks(rgba, 1, 1, at(world(2, 1, 3)), stacks)).toBe(2);
    expect(rgba[0]).toBeGreaterThan(0);
    expect(rgba[2]).toBeGreaterThan(rgba[0]);
  });
});
