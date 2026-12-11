import { describe, expect, it } from "vitest";
import { panelPixelToWorld } from "../viewer/orthoMpr";
import type { ResliceVolume, Vec3 } from "../viewer/reslice";
import { markerPoint, orientationLetters, pathRuns, sectionLayout, viewArrow, MAX_SECTION_PX } from "./endoMprOverlay";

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
