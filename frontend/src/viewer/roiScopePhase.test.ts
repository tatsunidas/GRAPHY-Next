/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";

import { formatScope } from "./roiMaskStore";
import { phaseOfSeries } from "./roiRows";

describe("時間連結の ROI の T の表示", () => {
  const phase = { index: 1, total: 3 };
  it("連結の中の番号で出す", () => {
    expect(formatScope({ z: 0, c: 0, t: 0 }, phase)).toBe("z1 c1 T2/3");
    expect(formatScope({ z: 0, c: 0, t: 0 })).toBe("z1 c1 t1");
    expect(formatScope({ z: 0, c: 0, t: "all" }, phase)).toBe("z1 c1 T:all");
  });
  it("単体のタイルと連結の両方にあるときは、連結の番号を返す", () => {
    const shown = [
      { patientKey: "p", seriesUid: "a" },
      { patientKey: "p", seriesUid: "a", phase },
      { patientKey: "p", seriesUid: "b" },
    ];
    expect(phaseOfSeries(shown, "a")).toEqual(phase);
    expect(phaseOfSeries(shown, "b")).toBeUndefined();
    expect(phaseOfSeries(shown, undefined)).toBeUndefined();
  });
});
