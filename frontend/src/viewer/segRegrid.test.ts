/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 格子の違う面を画像の格子へ当てる計算。正解は、画素の中心の位置を総当たりで比べて作る。 */
import { describe, expect, it } from "vitest";
import { imagePlaneGrid, regridPlane, relateGrids, sameSpaceAllows, segPlaneGrid, type GridTurn, type PlaneGrid, type Vec3 } from "./segRegrid";

const add = (a: Vec3, b: Vec3, k: number): Vec3 => [a[0] + k * b[0], a[1] + k * b[1], a[2] + k * b[2]];
const neg = (a: Vec3): Vec3 => [-a[0], -a[1], -a[2]];
const centre = (g: PlaneGrid, col: number, row: number): Vec3 => add(add(g.ipp, g.xDir, col * g.colSpacing), g.yDir, row * g.rowSpacing);

/** 斜位の画像面（回転した座標系でも同じ答えになることを見る）。 */
const AXES: [Vec3, Vec3][] = [
  [[1, 0, 0], [0, 1, 0]],
  [[0, 1, 0], [0, 0, -1]],
  [[0.8, 0.6, 0], [-0.36, 0.48, 0.8]],
];

/** 画像の格子と同じ範囲を覆う、向き違いの格子。`turn` は面の配列を画像の向きにする操作。 */
function turnedGrid(img: PlaneGrid, turn: GridTurn): PlaneGrid {
  const { xDir: x, yDir: y } = img;
  const dirs: Record<GridTurn, [Vec3, Vec3]> = {
    none: [x, y],
    rot180: [neg(x), neg(y)],
    flipLr: [neg(x), y],
    flipUd: [x, neg(y)],
    transpose: [y, x],
    antiTranspose: [neg(y), neg(x)],
    // 右に 90 度回すと画像になる配列は、列が画像の上→…の向きを持つ
    right90: [y, neg(x)],
    left90: [neg(y), x],
  };
  const [sx, sy] = dirs[turn];
  const swapped = turn === "transpose" || turn === "antiTranspose" || turn === "right90" || turn === "left90";
  const g: PlaneGrid = {
    ipp: img.ipp, xDir: sx, yDir: sy,
    rows: swapped ? img.cols : img.rows, cols: swapped ? img.rows : img.cols,
    rowSpacing: swapped ? img.colSpacing : img.rowSpacing, colSpacing: swapped ? img.rowSpacing : img.colSpacing,
  };
  // 原点は、画像の 4 隅のうち、両方の向きに対して手前の 1 つ
  const corners = [[0, 0], [img.cols - 1, 0], [0, img.rows - 1], [img.cols - 1, img.rows - 1]].map(([c, r]) => centre(img, c!, r!));
  const along = (p: Vec3, d: Vec3) => p[0] * d[0] + p[1] * d[1] + p[2] * d[2];
  const score = (p: Vec3) => along(p, sx) + along(p, sy);
  g.ipp = corners.reduce((a, b) => (score(b) < score(a) ? b : a));
  return g;
}

/** 面の画素の値を、画像の画素の中心に最も近い面の画素から取る（総当たり）。 */
function bruteForce(source: Uint8Array, seg: PlaneGrid, img: PlaneGrid): Uint8Array {
  const out = new Uint8Array(img.rows * img.cols);
  for (let row = 0; row < img.rows; row++) {
    for (let col = 0; col < img.cols; col++) {
      const p = centre(img, col, row);
      let best = Infinity;
      let value = 0;
      for (let r = 0; r < seg.rows; r++) {
        for (let c = 0; c < seg.cols; c++) {
          const q = centre(seg, c, r);
          const d = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
          if (d < best) {
            best = d;
            value = source[r * seg.cols + c]!;
          }
        }
      }
      // 面の範囲の外（最も近い画素の升目に入らない）は背景
      const q = [p[0] - seg.ipp[0], p[1] - seg.ipp[1], p[2] - seg.ipp[2]];
      const u = (q[0]! * seg.xDir[0] + q[1]! * seg.xDir[1] + q[2]! * seg.xDir[2]) / seg.colSpacing;
      const v = (q[0]! * seg.yDir[0] + q[1]! * seg.yDir[1] + q[2]! * seg.yDir[2]) / seg.rowSpacing;
      if (u > -0.5 && u < seg.cols - 0.5 && v > -0.5 && v < seg.rows - 0.5) out[row * img.cols + col] = value;
    }
  }
  return out;
}

/** 0/1 のでたらめな平面（線形合同法。向きによる対称が出ない）。 */
function noise(n: number, seed: number): Uint8Array {
  let s = seed;
  return Uint8Array.from({ length: n }, () => ((s = (s * 48271) % 2147483647) % 3 === 0 ? 1 : 0));
}

const TOL = 0.01;
const TURNS: GridTurn[] = ["none", "right90", "left90", "rot180", "flipLr", "flipUd", "transpose", "antiTranspose"];
const SIZES: [number, number, number, number][] = [
  [5, 7, 1, 1], [7, 5, 0.5, 2], [1, 4, 1, 3], [6, 6, 0.703125, 0.703125],
];

describe("relateGrids + regridPlane: 8 方位", () => {
  it("同じ範囲を覆う向き違いの格子は、すべての大きさ・面で、画素の値を変えずに当たる", () => {
    let cases = 0;
    for (const [x, y] of AXES) {
      for (const [rows, cols, rowSpacing, colSpacing] of SIZES) {
        const img: PlaneGrid = { ipp: [-12.5, 3.25, 40], xDir: x, yDir: y, rows, cols, rowSpacing, colSpacing };
        for (const turn of TURNS) {
          const seg = turnedGrid(img, turn);
          const source = noise(seg.rows * seg.cols, 7 + cases);
          const rel = relateGrids(seg, img, TOL);
          cases++;
          if (turn === "none") {
            expect(rel.kind).toBe("same");
            continue;
          }
          // 1 列しか無い画像は、左右の反転と同じ向きの区別が付く形でのみ比べる
          expect(rel.kind, `${turn} ${rows}x${cols}`).toBe("map");
          if (rel.kind !== "map") continue;
          expect(rel.info.turn).toBe(turn);
          expect(rel.info.spacing).toBeUndefined();
          expect(rel.needsSameSpace).toBe(false);
          const got = regridPlane(source, seg, img, rel.map);
          expect(got.plane).toEqual(bruteForce(source, seg, img));
          expect(got.outside).toBe(false);
          // 塗りの画素数は変わらない（ラベル値を混ぜない・落とさない）
          expect(got.plane.reduce((a, b) => a + b, 0)).toBe(source.reduce((a, b) => a + b, 0));
        }
      }
    }
    expect(cases).toBe(AXES.length * SIZES.length * TURNS.length);
  });

  it("右に 90 度・左に 90 度の名前は、配列を回した結果と一致する", () => {
    const img: PlaneGrid = { ipp: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], rows: 2, cols: 2, rowSpacing: 1, colSpacing: 1 };
    const source = Uint8Array.from([1, 2, 3, 4]);
    for (const [turn, want] of [["right90", [3, 1, 4, 2]], ["left90", [2, 4, 1, 3]], ["rot180", [4, 3, 2, 1]]] as const) {
      const seg = turnedGrid(img, turn);
      const rel = relateGrids(seg, img, TOL);
      expect(rel.kind === "map" && [...regridPlane(source, seg, img, rel.map).plane]).toEqual(want);
    }
  });
});

const IMG: PlaneGrid = { ipp: [10, 20, 30], xDir: [1, 0, 0], yDir: [0, 1, 0], rows: 12, cols: 16, rowSpacing: 1, colSpacing: 1 };

describe("relateGrids: 行列数・画素間隔の違い", () => {
  it("同じ間隔で切り抜いた格子・広げた格子は、整数の位置ずれで当たる", () => {
    for (const [dx, dy, cols, rows] of [[3, 2, 8, 6], [-2, -1, 20, 14], [0, 0, 5, 5]] as const) {
      const seg = { ...IMG, ipp: [10 + dx, 20 + dy, 30] as Vec3, cols, rows };
      const source = noise(rows * cols, 11);
      const rel = relateGrids(seg, IMG, TOL);
      expect(rel.kind === "map" && rel.needsSameSpace).toBe(true);
      if (rel.kind !== "map") continue;
      const got = regridPlane(source, seg, IMG, rel.map);
      expect(got.plane).toEqual(bruteForce(source, seg, IMG));
      expect(got.outside).toBe(dx < 0);
    }
  });

  it("間隔が違う格子は、画像の画素の中心に最も近い画素の値を取る", () => {
    for (const [rowSpacing, colSpacing] of [[2, 2], [0.4, 0.4], [1.5, 0.75]] as const) {
      const seg: PlaneGrid = { ...IMG, ipp: [10.13, 20.21, 30], rows: Math.round(12 / rowSpacing), cols: Math.round(16 / colSpacing), rowSpacing, colSpacing };
      const source = noise(seg.rows * seg.cols, 5);
      const rel = relateGrids(seg, IMG, TOL);
      expect(rel.kind).toBe("map");
      if (rel.kind !== "map") continue;
      expect(rel.info.spacing).toEqual({ from: [rowSpacing, colSpacing], to: [1, 1] });
      expect(regridPlane(source, seg, IMG, rel.map).plane).toEqual(bruteForce(source, seg, IMG));
    }
  });

  it("画素間隔だけが違う同じ行列数も、間隔の違いとして当てる（番号のまま写さない）", () => {
    const rel = relateGrids({ ...IMG, rowSpacing: 0.5, colSpacing: 0.5 }, IMG, TOL);
    expect(rel.kind === "map" && rel.needsSameSpace).toBe(true);
  });

  it("画像より細かい塗りは、残らなければ empty", () => {
    const seg: PlaneGrid = { ...IMG, rows: 24, cols: 32, rowSpacing: 0.5, colSpacing: 0.5 };
    const source = new Uint8Array(24 * 32);
    source[33] = 1; // 画像の画素の中心に当たらない 1 画素
    const rel = relateGrids(seg, IMG, TOL);
    expect(rel.kind === "map" && regridPlane(source, seg, IMG, rel.map)).toMatchObject({ empty: true, outside: false });
  });
});

describe("relateGrids: 当てないもの", () => {
  const rotated = (deg: number): PlaneGrid => {
    const a = (deg * Math.PI) / 180;
    return { ...IMG, xDir: [Math.cos(a), Math.sin(a), 0], yDir: [-Math.sin(a), Math.cos(a), 0] };
  };

  it("斜めの面", () => {
    for (const deg of [5, 30, 45, 85, 95]) expect(relateGrids(rotated(deg), IMG, TOL)).toMatchObject({ kind: "reject", why: "oblique" });
    // 面の傾き（法線が違う）
    const tilted: PlaneGrid = { ...IMG, yDir: [0, Math.cos(0.2), Math.sin(0.2)] };
    expect(relateGrids(tilted, IMG, TOL)).toMatchObject({ kind: "reject", why: "oblique" });
  });

  it("端まで進んでも半画素に満たない向きの丸めは、同じ向きとみなす", () => {
    expect(relateGrids(rotated(0.05), IMG, TOL).kind).toBe("same");
  });

  it("画素の升目がずれた格子（回転・切り抜き）", () => {
    const seg = turnedGrid(IMG, "rot180");
    const moved = (dx: number) => ({ ...seg, ipp: [seg.ipp[0] + dx, seg.ipp[1], seg.ipp[2]] as Vec3 });
    expect(relateGrids(moved(IMG.colSpacing / 2), IMG, TOL)).toMatchObject({ kind: "reject", why: "position", shifted: true, offset: [0.5, 0] });
    // 整数画素のずれは当てる（基準座標系が同じと確かめることが条件）
    expect(relateGrids(moved(3 * IMG.colSpacing), IMG, TOL)).toMatchObject({ kind: "map", needsSameSpace: true, info: { shift: { right: 3, down: 0 } } });
    const half = { ...IMG, ipp: [13.5, 22, 30] as Vec3, cols: 8, rows: 6 };
    expect(relateGrids(half, IMG, TOL)).toMatchObject({ kind: "reject", why: "position" });
  });

  it("基準座標系の条件", () => {
    expect(sameSpaceAllows(true, "1", "1")).toBe(true);
    expect(sameSpaceAllows(true, "1", "2")).toBe(false);
    expect(sameSpaceAllows(true, null, "1")).toBe(false);
    expect(sameSpaceAllows(false, "1", "2")).toBe(false);
    expect(sameSpaceAllows(false, undefined, "1")).toBe(true);
  });

  it("幾何の無い画像・仮の値の画像は格子にしない", () => {
    const pm = { rows: 4, columns: 4, rowPixelSpacing: 1, columnPixelSpacing: 1, imagePositionPatient: [0, 0, 0], rowCosines: [1, 0, 0], columnCosines: [0, 1, 0] };
    expect(imagePlaneGrid(pm)).not.toBeNull();
    expect(imagePlaneGrid({ ...pm, usingDefaultValues: true })).toBeNull();
    expect(imagePlaneGrid({ ...pm, rowCosines: null })).toBeNull();
    expect(segPlaneGrid({ imagePositionPatient: [0, 0, 0] }, 4, 4)).toBeNull();
  });
});
