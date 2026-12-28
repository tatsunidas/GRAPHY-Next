import { describe, expect, it } from "vitest";
import { computeCalipers, type PointPx } from "./roiRead";
import { caliperPointsPx } from "./roiStats";

const calipers = (tool: string, points: PointPx[], sx: number, sy: number) =>
  computeCalipers(caliperPointsPx(tool, points, { col: sx, row: sy }), sx, sy)!;

describe("caliperPointsPx", () => {
  // 円の持ち手は「中心」と「円周の 1 点」の 2 点。
  it("円は、長径・短径がどちらも直径になる", () => {
    const c = calipers("CircleROI", [[100, 100], [130, 140]], 0.5, 0.5);
    expect(c.longAxisMm).toBeCloseTo(50, 1);
    expect(c.shortAxisMm).toBeCloseTo(50, 1);
  });

  it("縦横の画素間隔が違っても、mm で円になる", () => {
    // 半径は hypot(30×0.5, 10×2) = 25 mm
    const c = calipers("CircleROI", [[100, 100], [130, 110]], 0.5, 2);
    expect(c.longAxisMm).toBeCloseTo(50, 1);
    expect(c.shortAxisMm).toBeCloseTo(50, 1);
  });

  it("楕円と矩形は、持ち手をそのまま使う", () => {
    const ellipse: PointPx[] = [[100, 170], [100, 30], [10, 100], [190, 100]];
    expect(caliperPointsPx("EllipticalROI", ellipse)).toEqual(ellipse);
    const c = calipers("EllipticalROI", ellipse, 1, 1);
    expect([c.longAxisMm, c.shortAxisMm]).toEqual([180, 140]);
    const rect: PointPx[] = [[0, 0], [30, 0], [0, 40], [30, 40]];
    expect(caliperPointsPx("RectangleROI", rect)).toEqual(rect);
  });
});
