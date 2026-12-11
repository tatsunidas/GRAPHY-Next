import { describe, expect, it } from "vitest";
import { panelPixelToWorld } from "../viewer/orthoMpr";
import type { ResliceVolume, Vec3 } from "../viewer/reslice";
import { clientToSection, handlePoint, markerPoint, orientationLetters, pathRuns, pickPathIndex, sectionLayout, turnInPlane, viewArrow, MAX_SECTION_PX } from "./endoMprOverlay";

const vol: ResliceVolume = {
  data: new Int16Array(40 * 30 * 20),
  dimensions: [40, 30, 20],
  spacing: [1, 1, 2],
  origin: [-20, -15, -19],
  direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
};

describe("endoMprOverlay", () => {
  it("点の図の座標を戻すと、面内の 2 成分が元の点になる（3 面）", () => {
    const p: Vec3 = [3.5, -2.25, 7];
    for (const [axis, keep] of [["axial", [0, 1]], ["coronal", [0, 2]], ["sagittal", [1, 2]]] as const) {
      const l = sectionLayout(vol, axis);
      const [x, y] = markerPoint(l, p);
      const w = panelPixelToWorld(l, p, x - 0.5, y - 0.5);
      for (const i of keep) expect(w[i]).toBeCloseTo(p[i], 6);
    }
  });

  it("大きいボリュームは長辺を間引き、範囲は変わらない", () => {
    const big: ResliceVolume = { ...vol, dimensions: [512, 512, 300], spacing: [0.5, 0.5, 1], origin: [0, 0, 0] };
    const l = sectionLayout(big, "axial");
    expect(Math.max(l.widthPx, l.heightPx)).toBeLessThanOrEqual(MAX_SECTION_PX);
    expect((l.widthPx - 1) * l.pxSpacing).toBeCloseTo(255.5, 0);
    expect(sectionLayout(vol, "axial").pxSpacing).toBe(1);
  });

  it("視線の面内の向き: 右・下が正で、面に垂直な向きは長さ 0", () => {
    const ax = sectionLayout(vol, "axial");
    const cor = sectionLayout(vol, "coronal");
    const sag = sectionLayout(vol, "sagittal");
    // 患者の左（+L）は軸位・冠状で右向き、後ろ（+P）は軸位で下向き・矢状で右向き、頭（+S）は冠状・矢状で上向き。
    expect(viewArrow(ax, [1, 0, 0])).toEqual({ dx: 1, dy: 0 });
    expect(viewArrow(ax, [0, 1, 0])).toEqual({ dx: 0, dy: 1 });
    expect(viewArrow(cor, [0, 0, 1])).toEqual({ dx: 0, dy: -1 });
    expect(viewArrow(sag, [0, 1, 0])).toEqual({ dx: 1, dy: 0 });
    expect(Math.hypot(...Object.values(viewArrow(ax, [0, 0, 1])))).toBe(0);
    // 画像の上の向きと、座標の上の向きがそろう（右へ向かう視線の先の点は、印より右にある）。
    const [x0] = markerPoint(ax, [0, 0, 0]);
    const [x1] = markerPoint(ax, [5, 0, 0]);
    expect(x1).toBeGreaterThan(x0);
  });

  it("向きの文字", () => {
    expect(orientationLetters(sectionLayout(vol, "axial"))).toEqual({ left: "R", right: "L", top: "A", bottom: "P" });
    expect(orientationLetters(sectionLayout(vol, "coronal"))).toEqual({ left: "R", right: "L", top: "S", bottom: "I" });
    expect(orientationLetters(sectionLayout(vol, "sagittal"))).toEqual({ left: "A", right: "P", top: "S", bottom: "I" });
  });

  it("経路は、断面から 5 mm 以内とその外に分かれる", () => {
    const l = sectionLayout(vol, "axial");
    const path: Vec3[] = [-12, -9, -5, 0, 5, 9, 12].map((z, i) => [i, 0, z]);
    const runs = pathRuns(l, [0, 0, 0], path);
    expect(runs.map((r) => r.near)).toEqual([false, true, false]);
    // 境の点は両側に入り、線が切れない。
    expect(runs[0].points.split(" ").at(-1)).toBe(runs[1].points.split(" ")[0]);
    expect(runs[1].points.split(" ").at(-1)).toBe(runs[2].points.split(" ")[0]);
  });
});

describe("endoMprOverlay の操作", () => {
  const ax = sectionLayout(vol, "axial");

  it("画面の座標は、縦横比の余白を除いて図の座標になる", () => {
    // 図は 40×30。横長の枠（800×300）では左右に余白、縦長（200×600）では上下に余白。
    expect(clientToSection({ left: 10, top: 20, width: 800, height: 300 }, ax, 10 + 200, 20)).toEqual({ x: 0, y: 0, scale: 10 });
    expect(clientToSection({ left: 0, top: 0, width: 200, height: 600 }, ax, 100, 300)).toEqual({ x: 20, y: 15, scale: 5 });
  });

  it("経路の点は近い所を選び、離れていれば null。重なる所は断面の深さに近い方", () => {
    // 同じ面内の位置を、深さ -6 と +6 の 2 本が通る。
    const path: Vec3[] = [[-5, 0, -6], [0, 0, -6], [5, 0, -6], [5, 0, 6], [0, 0, 6], [-5, 0, 6]];
    const [x, y] = markerPoint(ax, [0.2, 0.3, 0]);
    expect(pickPathIndex(ax, [0, 0, -5], path, x, y, 3)).toBe(1);
    expect(pickPathIndex(ax, [0, 0, 5], path, x, y, 3)).toBe(4);
    expect(pickPathIndex(ax, [0, 0, 0], path, x, y + 8, 3)).toBeNull();
    // 面の中を走る経路では、クリックした所そのもの。
    const line: Vec3[] = Array.from({ length: 21 }, (_, i) => [i * 0.5 - 5, 0, 0]);
    expect(pickPathIndex(ax, [0, 0, 0], line, ...markerPoint(ax, [2, 0, 0]), 3)).toBe(14);
    // 面に垂直に走る経路は、今の深さの所。
    const post: Vec3[] = Array.from({ length: 21 }, (_, i) => [0, 0, i - 10]);
    expect(pickPathIndex(ax, [0, 0, 3], post, ...markerPoint(ax, [0, 0, 0]), 3)).toBe(13);
  });

  it("面の中で回し、面に垂直な成分は保つ", () => {
    const f: Vec3 = [0.8, 0, 0.6];
    const d = turnInPlane(ax, f, 0, 5)!; // 下（+P）へ
    expect(d[0]).toBeCloseTo(0, 9);
    expect(d[1]).toBeCloseTo(0.8, 9);
    expect(d[2]).toBeCloseTo(0.6, 9);
    expect(turnInPlane(ax, f, 0, 0)).toBeNull();
    // 面にほぼ垂直な視線は、面の中へ倒す。
    expect(turnInPlane(ax, [0, 0, 1], -3, 0)).toEqual([-1, 0, 0]);
  });

  it("ハンドルは矢印の先。面にほぼ垂直なときは印の外に出る", () => {
    const [mx, my] = markerPoint(ax, [0, 0, 0]);
    expect(handlePoint(ax, [0, 0, 0], [1, 0, 0])).toEqual([mx + 40 * 0.16, my]);
    const [hx, hy] = handlePoint(ax, [0, 0, 0], [0, 0, 1]);
    expect(hy).toBe(my);
    expect(hx - mx).toBeGreaterThan(1.5);
  });
});
