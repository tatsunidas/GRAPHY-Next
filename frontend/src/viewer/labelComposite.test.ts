/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import { composeLabels, composeLabelsAsync, downsampleLabels, MAX_LABELS, sameGrid } from "./labelComposite";
import { voxelToWorld, type LabelVolume, type VolumeGeom } from "./labelVolume";

type V3 = [number, number, number];

/** z 軸まわりに deg 回した格子（direction は行優先で、列が各添字軸の向き）。 */
function rotatedGeom(dims: V3, spacing: V3, origin: V3, deg: number): VolumeGeom {
  const c = Math.cos((deg * Math.PI) / 180);
  const s = Math.sin((deg * Math.PI) / 180);
  return { dims, spacing, origin, direction: [c, -s, 0, s, c, 0, 0, 0, 1] };
}
function lvFrom(geom: VolumeGeom, inside: (w: V3) => boolean): LabelVolume {
  const [nx, ny, nz] = geom.dims;
  const data = new Uint8Array(nx * ny * nz);
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) if (inside(voxelToWorld(geom, i, j, k))) data[(k * ny + j) * nx + i] = 1;
  return { geom, data, voxelMm3: geom.spacing[0] * geom.spacing[1] * geom.spacing[2] };
}
const axis: VolumeGeom = { dims: [40, 36, 30], spacing: [1, 1, 1], origin: [-20, -18, -15], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };

describe("composeLabels", () => {
  it("同じ格子の ROI は写すだけ。番号は渡した順", () => {
    const a = lvFrom(axis, (w) => w[0] < -5);
    const b = lvFrom(axis, (w) => w[0] > 5);
    const r = composeLabels(axis, [{ id: "a", lv: a }, { id: "b", lv: b }]);
    if (!r.ok) throw new Error("composeLabels failed");
    expect(r.ids).toEqual(["a", "b"]);
    let wrong = 0;
    for (let i = 0; i < r.data.length; i++) {
      const want = a.data[i] ? 1 : b.data[i] ? 2 : 0;
      if (r.data[i] !== want) wrong++;
    }
    expect(wrong).toBe(0);
  });

  it("重なった所は、前景のボクセル数の少ない ROI が勝つ（渡す順に依らない）", () => {
    const big = lvFrom(axis, (w) => Math.hypot(w[0], w[1], w[2]) < 12);
    const small = lvFrom(axis, (w) => Math.hypot(w[0], w[1], w[2]) < 5);
    for (const order of [["big", "small"], ["small", "big"]] as const) {
      const src = order.map((id) => ({ id, lv: id === "big" ? big : small }));
      const r = composeLabels(axis, src);
      if (!r.ok) throw new Error("composeLabels failed");
      const center = (15 * 36 + 18) * 40 + 20;
      expect(r.ids[r.data[center] - 1]).toBe("small");
      const edge = (15 * 36 + 18) * 40 + 30; // 中心から 10 mm（大きい方だけ）
      expect(r.ids[r.data[edge] - 1]).toBe("big");
    }
  });

  it("格子の違う ROI（20° 回転・間隔 0.7 mm）は、患者座標で最近傍に写る", () => {
    const src = rotatedGeom([70, 70, 50], [0.7, 0.7, 0.7], [-22, -26, -17], 20);
    // 斜めの平面 n·x < c の内側で、原点から 14 mm 以内
    const n: V3 = [0.6, 0.64, 0.48];
    const inside = (w: V3) => n[0] * w[0] + n[1] * w[1] + n[2] * w[2] < 1.3 && Math.hypot(w[0], w[1], w[2]) < 14;
    const r = composeLabels(axis, [{ id: "r", lv: lvFrom(src, inside) }]);
    if (!r.ok) throw new Error("composeLabels failed");
    // 面からの距離が ROI のボクセルの対角の半分より遠い所は、解析的な分類と一致する。
    const tol = (Math.sqrt(3) * 0.7) / 2;
    let checked = 0;
    let wrong = 0;
    let fg = 0;
    for (let k = 0; k < 30; k++)
      for (let j = 0; j < 36; j++)
        for (let i = 0; i < 40; i++) {
          const w = voxelToWorld(axis, i, j, k);
          const dPlane = Math.abs(n[0] * w[0] + n[1] * w[1] + n[2] * w[2] - 1.3);
          const dSphere = Math.abs(Math.hypot(w[0], w[1], w[2]) - 14);
          const got = r.data[(k * 36 + j) * 40 + i] === 1;
          if (got) fg++;
          if (Math.min(dPlane, dSphere) <= tol) continue;
          checked++;
          if (got !== inside(w)) wrong++;
        }
    expect(fg).toBeGreaterThan(1000);
    expect(checked).toBeGreaterThan(30000);
    expect(wrong).toBe(0);
  });

  it("負例: 向きの行列を転置した格子として写すと、斜めの格子では一致しない", () => {
    const src = rotatedGeom([70, 70, 50], [0.7, 0.7, 0.7], [-22, -26, -17], 20);
    const n: V3 = [0.6, 0.64, 0.48];
    const inside = (w: V3) => n[0] * w[0] + n[1] * w[1] + n[2] * w[2] < 1.3 && Math.hypot(w[0], w[1], w[2]) < 14;
    const lv = lvFrom(src, inside);
    const d = src.direction;
    const transposed: LabelVolume = { ...lv, geom: { ...src, direction: [d[0], d[3], d[6], d[1], d[4], d[7], d[2], d[5], d[8]] } };
    const r = composeLabels(axis, [{ id: "r", lv: transposed }]);
    if (!r.ok) throw new Error("composeLabels failed");
    const tol = (Math.sqrt(3) * 0.7) / 2;
    let wrong = 0;
    for (let k = 0; k < 30; k++)
      for (let j = 0; j < 36; j++)
        for (let i = 0; i < 40; i++) {
          const w = voxelToWorld(axis, i, j, k);
          const dPlane = Math.abs(n[0] * w[0] + n[1] * w[1] + n[2] * w[2] - 1.3);
          const dSphere = Math.abs(Math.hypot(w[0], w[1], w[2]) - 14);
          if (Math.min(dPlane, dSphere) <= tol) continue;
          if ((r.data[(k * 36 + j) * 40 + i] === 1) !== inside(w)) wrong++;
        }
    expect(wrong).toBeGreaterThan(500);
  });

  it("255 件を超えると失敗を返す", () => {
    const one = lvFrom({ ...axis, dims: [2, 2, 2] }, () => true);
    const many = Array.from({ length: MAX_LABELS + 1 }, (_, i) => ({ id: `r${i}`, lv: one }));
    const r = composeLabels({ ...axis, dims: [2, 2, 2] }, many);
    expect(r).toEqual({ ok: false, reason: "too-many", count: 256 });
    expect(composeLabels({ ...axis, dims: [2, 2, 2] }, many.slice(0, MAX_LABELS)).ok).toBe(true);
  });

  it("sameGrid は間隔・原点・向きの違いを見分ける", () => {
    expect(sameGrid(axis, { ...axis })).toBe(true);
    expect(sameGrid(axis, { ...axis, origin: [-20, -18, -14.9] })).toBe(false);
    expect(sameGrid(axis, rotatedGeom(axis.dims, axis.spacing, axis.origin, 1))).toBe(false);
  });
});

describe("downsampleLabels", () => {
  it("寸法が同じなら同じ配列を返す", () => {
    const d = new Uint8Array(8);
    expect(downsampleLabels(d, [2, 2, 2], [2, 2, 2])).toBe(d);
  });

  it("間引いても入力に無い番号は出ない（1 と 3 の境目に 2 を作らない）", () => {
    const dims: V3 = [30, 20, 10];
    const data = new Uint8Array(30 * 20 * 10);
    for (let k = 0; k < 10; k++) for (let j = 0; j < 20; j++) for (let i = 0; i < 30; i++) data[(k * 20 + j) * 30 + i] = i < 13 ? 1 : 3;
    const out = downsampleLabels(data, dims, [7, 9, 4]);
    expect(out.length).toBe(7 * 9 * 4);
    const seen = new Set(Array.from(out));
    expect([...seen].sort()).toEqual([1, 3]);
  });

  it("重みの大きい番号を採り、同点は 0 でない番号を採る", () => {
    // x 方向 4 → 2: セル 0 は [1,1]、セル 1 は [0,2]（同点 → 0 でない 2）
    const out = downsampleLabels(new Uint8Array([1, 1, 0, 2]), [4, 1, 1], [2, 1, 1]);
    expect(Array.from(out)).toEqual([1, 2]);
    // 3 → 1: [5,5,7] は 5
    expect(Array.from(downsampleLabels(new Uint8Array([5, 5, 7]), [3, 1, 1], [1, 1, 1]))).toEqual([5]);
  });

  it("0 でない番号どうしの同点は、優先（rank）の大きい方", () => {
    const rank = [0, 1, 2];
    expect(Array.from(downsampleLabels(new Uint8Array([1, 2]), [2, 1, 1], [1, 1, 1], rank))).toEqual([2]);
    expect(Array.from(downsampleLabels(new Uint8Array([2, 1]), [2, 1, 1], [1, 1, 1], rank))).toEqual([2]);
  });
});

describe("composeLabelsAsync", () => {
  const inline = { yieldToUi: () => Promise.resolve() };
  it("同期版と同じバイト列・同じ rank を返す（同じ格子・回転格子・重なりを含む）", async () => {
    const rot = rotatedGeom([70, 70, 50], [0.7, 0.7, 0.7], [-22, -26, -17], 20);
    const sources = [
      { id: "big", lv: lvFrom(axis, (w) => Math.hypot(w[0], w[1], w[2]) < 12) },
      { id: "small", lv: lvFrom(axis, (w) => Math.hypot(w[0], w[1], w[2]) < 5) },
      { id: "rot", lv: lvFrom(rot, (w) => w[0] > 3 && Math.hypot(w[0], w[1], w[2]) < 14) },
    ];
    const a = composeLabels(axis, sources);
    const b = await composeLabelsAsync(axis, sources, inline);
    if (!a.ok || !b || !b.ok) throw new Error("compose failed");
    expect(Buffer.from(b.data).equals(Buffer.from(a.data))).toBe(true);
    expect(b.rank).toEqual(a.rank);
    expect(b.ids).toEqual(a.ids);
  });

  it("進捗は 0..N で単調に増え、1 件ごとに画面へ制御を返す", async () => {
    const sources = ["a", "b", "c", "d"].map((id, i) => ({ id, lv: lvFrom(axis, (w) => w[0] > -10 + i * 4) }));
    const seen: Array<[number, number]> = [];
    const scanned: Array<[number, number]> = [];
    let turns = 0;
    await composeLabelsAsync(axis, sources, { onScan: (d, t) => scanned.push([d, t]), onProgress: (d, t) => seen.push([d, t]), yieldToUi: async () => { turns++; } });
    expect(scanned).toEqual([[0, 4], [1, 4], [2, 4], [3, 4], [4, 4]]); // 前景の数え上げ
    expect(seen).toEqual([[0, 4], [1, 4], [2, 4], [3, 4], [4, 4]]);
    expect(turns).toBe(8); // 数え上げ 4 回 + 書き込み 4 回、それぞれ画面へ制御を返す
  });

  it("打ち切りを頼まれたら、そこで止めて null を返す（以降の ROI は書かない）", async () => {
    const sources = ["a", "b", "c"].map((id) => ({ id, lv: lvFrom(axis, (w) => w[0] > 0) }));
    let done = 0;
    const r = await composeLabelsAsync(axis, sources, { onProgress: (d) => { done = d; }, yieldToUi: () => Promise.resolve(), isCancelled: () => done >= 1 });
    expect(r).toBeNull();
    expect(done).toBe(1);
  });

  it("255 件を超えると、同期版と同じ失敗を返す", async () => {
    const lv = lvFrom(axis, () => false);
    const r = await composeLabelsAsync(axis, Array.from({ length: MAX_LABELS + 1 }, (_, i) => ({ id: `r${i}`, lv })), inline);
    expect(r).toEqual({ ok: false, reason: "too-many", count: MAX_LABELS + 1 });
  });
});
