import { describe, expect, it } from "vitest";
import { summarizeSelection } from "./roiDelete";
import { joinPolylines, toggleSplineFit } from "./roiContourTools";

describe("summarizeSelection", () => {
  const ids: Record<string, string> = { a: "i1", b: "i2", c: "i1" };
  it("表示中の画像に無いものを画面外に数える", () => {
    expect(summarizeSelection(["a", "b", "c", "x"], (u) => ids[u], new Set(["i1"]))).toEqual({ total: 4, offScreen: 2 });
    expect(summarizeSelection(["a", "c"], (u) => ids[u], new Set(["i1"]))).toEqual({ total: 2, offScreen: 0 });
  });
});

describe("ロックした ROI は変えない", () => {
  const line = (uid: string, isLocked: boolean) => ({
    annotationUID: uid,
    isLocked,
    metadata: { toolName: "GraphyPolylineROI", referencedImageId: "i" },
    data: { spline: { type: "LINEAR" }, contour: { closed: false, polyline: [[0, 0, 0], [1, 0, 0]] }, handles: { points: [[0, 0, 0], [1, 0, 0]] } },
  });
  it("つなぐは、どちらかがロックなら断り、点を変えない", () => {
    const a = line("a", false), b = line("b", true);
    expect(joinPolylines([a, b])).toBe("locked");
    expect(a.data.handles.points).toHaveLength(2);
  });
  it("スプライン Fit はロックを除いて数える", () => {
    const a = line("a", true);
    a.data.handles.points.push([1, 1, 0]);
    expect(toggleSplineFit([a])).toMatchObject({ applied: 0, enabled: null, locked: 1 });
  });
});
