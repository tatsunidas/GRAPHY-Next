/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import { missingCells, navigatorAvailability, navigatorMatrix } from "./navigatorMatrix";
import type { SeriesLayout } from "./seriesLayout";

/** imageId は "c{c}t{t}z{z}"。`gaps` の (c,t,z) は欠け（zStack はブランクで埋める）。 */
function layout(o: { nZ: number; nC?: number; nT: number; tLabels?: string[]; gaps?: string[]; withHasImage?: boolean }): SeriesLayout {
  const nC = o.nC ?? 1;
  const gaps = new Set(o.gaps ?? []);
  return {
    nZ: o.nZ,
    nC,
    nT: o.nT,
    tLabels: o.tLabels,
    zStack: (c, t) => Array.from({ length: o.nZ }, (_, z) => (gaps.has(`${c},${t},${z}`) ? "blank" : `c${c}t${t}z${z}`)),
    hasImage: o.withHasImage === false ? undefined : (c, t, z) => !gaps.has(`${c},${t},${z}`),
  };
}

describe("navigatorAvailability", () => {
  it("時相が 2 つ以上で開ける", () => {
    expect(navigatorAvailability({ nT: 3, nZ: 5 }, false)).toEqual({ ok: true });
  });
  it("負例: 時相が 1 つ・動画・XA シネ（stackAxis=t）・スライス 0 は断る", () => {
    expect(navigatorAvailability({ nT: 1, nZ: 5 }, false)).toEqual({ ok: false, reason: "single-phase" });
    expect(navigatorAvailability({ nT: 3, nZ: 5 }, true)).toEqual({ ok: false, reason: "video" });
    expect(navigatorAvailability({ nT: 3, nZ: 5, stackAxis: "t" }, false)).toEqual({ ok: false, reason: "single-phase" });
    expect(navigatorAvailability({ nT: 3, nZ: 0 }, false)).toEqual({ ok: false, reason: "no-slice" });
  });
});

describe("navigatorMatrix", () => {
  it("行＝時相・列＝スライスで、セルは (t, z) の画像", () => {
    const m = navigatorMatrix(layout({ nZ: 4, nT: 3 }), 0);
    expect(m.rows.map((r) => r.t)).toEqual([0, 1, 2]);
    expect(m.cols.map((c) => c.z)).toEqual([0, 1, 2, 3]);
    expect(m.cells[2][1].imageId).toBe("c0t2z1");
    expect(m.cells[0][3].imageId).toBe("c0t0z3");
  });
  it("欠けたセルだけが null（ブランクの imageId を使わない）", () => {
    const m = navigatorMatrix(layout({ nZ: 3, nT: 2, gaps: ["0,1,2"] }), 0);
    expect(m.cells[1][2].imageId).toBeNull();
    expect(m.cells.flat().filter((x) => x.imageId === null)).toHaveLength(1);
  });
  it("C を固定して作る（c が範囲外なら端へ）", () => {
    const l = layout({ nZ: 2, nC: 2, nT: 2 });
    expect(navigatorMatrix(l, 1).cells[1][0].imageId).toBe("c1t1z0");
    expect(navigatorMatrix(l, 9).c).toBe(1);
  });
  it("刻みで列を間引く（先頭は含む）", () => {
    const m = navigatorMatrix(layout({ nZ: 9, nT: 2 }), 0, 4);
    expect(m.cols.map((c) => c.z)).toEqual([0, 4, 8]);
  });
  it("行見出しは tLabels（無ければ null）", () => {
    expect(navigatorMatrix(layout({ nZ: 1, nT: 2, tLabels: ["動脈相", "門脈相"] }), 0).rows.map((r) => r.label)).toEqual(["動脈相", "門脈相"]);
    expect(navigatorMatrix(layout({ nZ: 1, nT: 2 }), 0).rows.map((r) => r.label)).toEqual([null, null]);
  });
  it("hasImage の無い配置はすべて実画像", () => {
    const m = navigatorMatrix(layout({ nZ: 2, nT: 2, withHasImage: false }), 0);
    expect(m.cells.flat().every((x) => x.imageId !== null)).toBe(true);
  });
});

describe("missingCells", () => {
  it("間引かずに全体の欠けを (t, z) で返す", () => {
    expect(missingCells(layout({ nZ: 5, nT: 3, gaps: ["0,1,3", "0,2,0", "1,0,0"] }), 0)).toEqual([{ t: 1, z: 3 }, { t: 2, z: 0 }]);
  });
  it("hasImage が無ければ空", () => {
    expect(missingCells(layout({ nZ: 2, nT: 2, withHasImage: false }), 0)).toEqual([]);
  });
});
