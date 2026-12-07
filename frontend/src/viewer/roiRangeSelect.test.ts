import { describe, expect, it } from "vitest";
import { outlineOnCanvas, rectOf, roisInRect } from "./roiRangeSelect";

type V3 = [number, number, number];
const toCanvas = (w: V3): [number, number] => [w[0], w[1]];
const ann = (uid: string, toolName: string, points: V3[], extra: Record<string, unknown> = {}, polyline?: V3[]) => ({
  annotationUID: uid,
  metadata: { toolName, referencedImageId: "img1" },
  data: { handles: { points }, contour: polyline ? { polyline } : undefined },
  ...extra,
});
const p = (x: number, y: number): V3 => [x, y, 0];
const box = rectOf([100, 100], [0, 0]);
const pick = (...a: ReturnType<typeof ann>[]) => roisInRect(box, a, toCanvas, "img1");

describe("roisInRect", () => {
  it("全体が入るものだけを選ぶ（一部がはみ出すものは選ばない）", () => {
    const inside = ann("in", "Length", [p(10, 10), p(90, 90)]);
    const over = ann("over", "Length", [p(10, 10), p(101, 50)]);
    expect(pick(inside, over)).toEqual(["in"]);
  });

  it("円は半径で判定する（中心と縁の 2 点が入っていても、反対側がはみ出せば選ばない）", () => {
    const circle = ann("c", "CircleROI", [p(20, 50), p(50, 50)]); // 中心 (20,50) 半径 30 → x は -10〜50
    expect(pick(circle)).toEqual([]);
    expect(pick(ann("c2", "CircleROI", [p(50, 50), p(80, 50)]))).toEqual(["c2"]);
  });

  it("回転した楕円は輪郭で判定する", () => {
    // 45 度に傾いた長い楕円（ハンドル順は 下・上・左・右）
    const tilted = (c: number) => ann("e", "EllipticalROI", [p(c - 30, c - 30), p(c + 30, c + 30), p(c + 5, c - 5), p(c - 5, c + 5)]);
    expect(outlineOnCanvas(tilted(50), toCanvas).length).toBeGreaterThan(8);
    expect(pick(tilted(50))).toEqual(["e"]);
    expect(pick(tilted(75))).toEqual([]);
  });

  it("輪郭（フリーハンド）は polyline で判定する", () => {
    const f = ann("f", "PlanarFreehandROI", [p(10, 10)], {}, [p(10, 10), p(120, 20), p(30, 60)]);
    expect(pick(f)).toEqual([]);
  });

  it("別の画像・非表示・ロック中は選ばない", () => {
    const base = [p(10, 10), p(20, 20)];
    const other = ann("o", "Length", base);
    other.metadata.referencedImageId = "img2";
    expect(pick(other, ann("h", "Length", base, { isVisible: false }), ann("l", "Length", base, { isLocked: true }))).toEqual([]);
    const a = [ann("a", "Length", base), ann("b", "Length", base)];
    expect(roisInRect(box, a, toCanvas, "img1", (u) => u !== "a")).toEqual(["b"]);
    expect(roisInRect(box, a, toCanvas, "img1", () => true, (u) => u === "b")).toEqual(["a"]);
  });
});
