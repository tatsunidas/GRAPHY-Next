import { describe, expect, it } from "vitest";
import { pointsSignature } from "./roiStatsSignature";

/** 楕円の持ち手（下・上・左・右）。Cornerstone の EllipticalROI と同じく中心について対称。 */
const ellipse = (cx: number, cy: number, rx: number, ry: number) => [
  [cx, cy + ry],
  [cx, cy - ry],
  [cx - rx, cy],
  [cx + rx, cy],
];

describe("pointsSignature", () => {
  it("中心が同じで大きさの違う楕円は、別の値になる", () => {
    expect(pointsSignature(ellipse(100, 100, 90, 70))).not.toBe(pointsSignature(ellipse(100, 100, 15, 12)));
    expect(pointsSignature(ellipse(100, 100, 90, 70))).not.toBe(pointsSignature(ellipse(100, 100, 150, 70)));
  });

  it("頂点の順の入れ替えと、1 点の移動を区別する", () => {
    const square = [[0, 0], [10, 0], [10, 10], [0, 10]];
    expect(pointsSignature(square)).not.toBe(pointsSignature([[0, 0], [10, 10], [10, 0], [0, 10]]));
    expect(pointsSignature(square)).not.toBe(pointsSignature([[0, 0], [10, 0], [10, 10.5], [0, 10]]));
  });

  it("同じ形は同じ値になる", () => {
    expect(pointsSignature(ellipse(5, 6, 7, 8))).toBe(pointsSignature(ellipse(5, 6, 7, 8)));
  });
});
