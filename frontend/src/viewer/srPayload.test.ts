import { describe, expect, it } from "vitest";
import { srGroupPayload, srMeasurementPayload } from "./srPayload";

describe("srMeasurementPayload", () => {
  it("単位の省略は null のまま送る（mm を補わない）", () => {
    expect(srMeasurementPayload({ type: "volume", value: 6.8 })).toEqual({ type: "volume", value: 6.8, unit: null, name: null });
    expect(srMeasurementPayload({ type: "percent", value: 55.2, name: "Ejection fraction" })).toEqual({
      type: "percent",
      value: 55.2,
      unit: null,
      name: "Ejection fraction",
    });
  });

  it("明示した単位と名前はそのまま通る", () => {
    expect(srMeasurementPayload({ type: "longAxis", value: 12, unit: "mm" })).toEqual({ type: "longAxis", value: 12, unit: "mm", name: null });
    expect(srMeasurementPayload({ type: "score", value: 4, unit: "{score}", name: "PI-RADS" })).toEqual({
      type: "score",
      value: 4,
      unit: "{score}",
      name: "PI-RADS",
    });
  });
});

describe("srGroupPayload", () => {
  const ctx = { seriesUid: "1.2.3" };
  const meas = [{ type: "longAxis" as const, value: 12 }];

  it("frameNumber と shape を backend へ渡す（捨てない）", () => {
    const shape = { graphicType: "POLYLINE" as const, points: [10, 20, 30, 40] };
    const p = srGroupPayload({ trackingId: "L1", sopInstanceUid: "1.2.3.4", frameNumber: 3, shape, measurements: meas }, ctx);
    expect(p.frameNumber).toBe(3);
    expect(p.shape).toEqual(shape);
    expect(p.sopInstanceUid).toBe("1.2.3.4");
  });

  it("省略は null のまま（補わない）。シリーズは表示中、別シリーズは補わない", () => {
    const p = srGroupPayload({ trackingId: "L1", measurements: meas }, ctx);
    expect(p).toEqual({
      trackingId: "L1", trackingUid: null, findingText: null, seriesInstanceUid: "1.2.3", sopInstanceUid: null,
      frameNumber: null, shape: null, measurements: [{ type: "longAxis", value: 12, unit: null, name: null }],
    });
    expect(srGroupPayload({ trackingId: "L1", seriesInstanceUid: "9.9", measurements: meas }, ctx).seriesInstanceUid).toBe("9.9");
  });
});
