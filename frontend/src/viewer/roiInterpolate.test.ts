/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import { fillPolygonsEvenOdd } from "./maskContour";
import {
  interpolateShape,
  MAX_CONTOUR_VERTICES,
  planInterpolation,
  signedArea,
  signedDistance,
} from "./roiInterpolate";

const W = 96, H = 96;

/** 楕円（画素中心の内外判定）。中心 (cx,cy)・半径 (rx,ry) は画素単位。 */
function ellipse(cx: number, cy: number, rx: number, ry: number): Uint8Array {
  const m = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const dx = (x + 0.5 - cx) / rx, dy = (y + 0.5 - cy) / ry;
    if (dx * dx + dy * dy <= 1) m[y * W + x] = 1;
  }
  return m;
}

function dice(a: Uint8Array, b: Uint8Array): number {
  let i = 0, sa = 0, sb = 0;
  for (let k = 0; k < a.length; k++) { if (a[k]) sa++; if (b[k]) sb++; if (a[k] && b[k]) i++; }
  return sa + sb === 0 ? 1 : (2 * i) / (sa + sb);
}

/** 補間の出力（輪郭）を、アプリが ROI を塗るのと同じ規則（画素中心の偶奇判定）で塗り戻す。 */
function paint(shape: ReturnType<typeof interpolateShape>): Uint8Array {
  return fillPolygonsEvenOdd(shape.contours as Array<Array<[number, number]>>, W, H);
}

describe("signedDistance", () => {
  it("内は正・外は負で、境界は画素の中間（±0.5）", () => {
    const m = new Uint8Array(5 * 1);
    m.set([0, 0, 1, 0, 0]);
    const sd = signedDistance(m, 5, 1);
    expect(Array.from(sd)).toEqual([-1.5, -0.5, 0.5, -0.5, -1.5]);
  });
});

describe("interpolateShape", () => {
  it("同じ形を 2 枚で渡すと、同じ形が返る（Dice ≒ 1）。外側の輪郭は 1 本・穴 0", () => {
    const a = ellipse(48, 48, 20, 14);
    const r = interpolateShape(a, a, W, H, 0.5);
    expect(r.contours).toHaveLength(1);
    expect(r.holes).toBe(0);
    expect(dice(paint(r), a)).toBeGreaterThan(0.99);
  });

  it("t=0 は a、t=1 は b に一致する", () => {
    const a = ellipse(40, 48, 12, 12), b = ellipse(56, 48, 18, 10);
    expect(dice(paint(interpolateShape(a, b, W, H, 0)), a)).toBeGreaterThan(0.98);
    expect(dice(paint(interpolateShape(a, b, W, H, 1)), b)).toBeGreaterThan(0.98);
  });

  it("輪郭の向き: 外側は面積が負（このファイルの規約）で、返るのは外側だけ", () => {
    const r = interpolateShape(ellipse(48, 48, 20, 20), ellipse(48, 48, 20, 20), W, H, 0.3);
    expect(signedArea(r.contours[0])).toBeLessThan(0);
  });

  it("独立な真値: 楕円体（半径 24×18×z 方向 12）を 4 枚おきのキーで補間 → 間の真の断面との Dice", () => {
    // 楕円体の断面は z に応じて縮む楕円（真値は式。補間の仮定とは無関係）。13 枚（k=0..12）で z=-0.86..0.86（極は含めない）
    const slice = (k: number) => {
      const z = (k - 6) / 7;
      const s = Math.sqrt(Math.max(0, 1 - z * z));
      return ellipse(48, 48, 28 * s, 20 * s);
    };
    const keys = [0, 4, 8, 12];
    const got: number[] = [], base: number[] = [];
    for (let n = 0; n + 1 < keys.length; n++) {
      for (let k = keys[n] + 1; k < keys[n + 1]; k++) {
        const t = (k - keys[n]) / (keys[n + 1] - keys[n]);
        got.push(dice(paint(interpolateShape(slice(keys[n]), slice(keys[n + 1]), W, H, t)), slice(k)));
        // 比較の基準: 補間せず、近いほうのキーをそのまま写した場合
        base.push(dice(slice(t < 0.5 ? keys[n] : keys[n + 1]), slice(k)));
      }
    }
    console.log("[roiInterpolate] 楕円体・4 枚おきのキー: 間の Dice（補間）=", got.map((d) => d.toFixed(3)).join(" "));
    console.log("[roiInterpolate] 楕円体・4 枚おきのキー: 間の Dice（近いキーの写し）=", base.map((d) => d.toFixed(3)).join(" "));
    expect(got.length).toBe(9);
    // 絶対値のしきい値は置かない。形がほとんど変わらない赤道付近では近いキーの写しのほうが僅かに良い（実測 0.942 対 0.928）。
    // 形が速く変わるところ（極に近い）で補間が大きく勝つので、平均と最悪値で「写すだけ」より良いことだけを要求する。
    const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
    expect(mean(got)).toBeGreaterThan(mean(base));
    expect(Math.min(...got)).toBeGreaterThan(Math.min(...base));
  });

  it("負例: 重ならない 2 つの形は、真ん中で縮んで消える（空）", () => {
    const a = ellipse(20, 48, 6, 6), b = ellipse(76, 48, 6, 6);
    const r = interpolateShape(a, b, W, H, 0.5);
    expect(r.contours).toHaveLength(0);
  });

  it("負例: どちらかが空なら空を返す", () => {
    expect(interpolateShape(new Uint8Array(W * H), ellipse(48, 48, 10, 10), W, H, 0.5).contours).toHaveLength(0);
  });

  it("穴: リングと塗りつぶしの円 → 穴を持つ形は穴の数を数えて返す（輪郭は外側のみ）", () => {
    const ring = new Uint8Array(W * H);
    const o = ellipse(48, 48, 30, 30), i = ellipse(48, 48, 12, 12);
    for (let k = 0; k < ring.length; k++) ring[k] = o[k] && !i[k] ? 1 : 0;
    const r = interpolateShape(ring, ring, W, H, 0.5);
    expect(r.contours).toHaveLength(1);
    expect(r.holes).toBe(1);
  });

  it("複数の成分は外側の輪郭が成分の数だけ返り、面積の大きい順", () => {
    const m = new Uint8Array(W * H);
    const big = ellipse(26, 48, 14, 14), small = ellipse(72, 48, 6, 6);
    for (let k = 0; k < m.length; k++) m[k] = big[k] || small[k] ? 1 : 0;
    const r = interpolateShape(m, m, W, H, 0.5);
    expect(r.contours).toHaveLength(2);
    expect(Math.abs(signedArea(r.contours[0]))).toBeGreaterThan(Math.abs(signedArea(r.contours[1])));
  });

  it("頂点数は上限（256）以内", () => {
    const a = ellipse(48, 48, 45, 45);
    const r = interpolateShape(a, a, W, H, 0.5);
    expect(r.contours[0].length).toBeLessThanOrEqual(MAX_CONTOUR_VERTICES);
  });
});

describe("planInterpolation", () => {
  const z = [0, 1, 2, 3, 4, 5, 6];
  it("隣り合うキーの組ごとに間のスライスへ t を割り当てる（キーはスライス位置順）", () => {
    const keys = [{ id: "b", sliceIndex: 4 }, { id: "a", sliceIndex: 0 }, { id: "c", sliceIndex: 6 }];
    const p = planInterpolation(keys, z, () => false);
    expect(p.targets.map((t) => [t.sliceIndex, t.a.id, t.b.id, t.t])).toEqual([
      [1, "a", "b", 0.25], [2, "a", "b", 0.5], [3, "a", "b", 0.75], [5, "b", "c", 0.5],
    ]);
  });

  it("t は番号ではなく LPS の距離の比（不均一な間隔）", () => {
    const zz = [0, 1, 5, 6, 10];
    const p = planInterpolation([{ id: "a", sliceIndex: 0 }, { id: "b", sliceIndex: 4 }], zz, () => false);
    expect(p.targets.map((t) => t.t)).toEqual([0.1, 0.5, 0.6]);
  });

  it("既に ROI があるスライスは作らず、数える。同じスライスに 2 つのキーがあるスライスは対象外", () => {
    const keys = [{ id: "a", sliceIndex: 0 }, { id: "b", sliceIndex: 4 }, { id: "b2", sliceIndex: 4 }, { id: "c", sliceIndex: 6 }];
    const p = planInterpolation(keys, z, (s) => s === 5);
    expect(p.duplicateSlices).toEqual([4]);
    // 4 は対象外なので a と c が隣り合う。間の 1〜5 のうち 5 は既にあるのでスキップ
    expect(p.skippedExisting).toBe(1);
    expect(p.targets.map((t) => t.sliceIndex)).toEqual([1, 2, 3, 4]);
  });

  it("キーが 1 つ以下なら何も作らない", () => {
    expect(planInterpolation([{ id: "a", sliceIndex: 2 }], z, () => false).targets).toEqual([]);
    expect(planInterpolation([], z, () => false).targets).toEqual([]);
  });
});
