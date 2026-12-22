/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import { homeImageIdOf, matchScope, scopeBaseOf, type ConcatPhases } from "./phaseRoi";

const phases = (current: number): ConcatPhases => ({
  seriesUids: ["A", "B", "C"],
  current,
  stack: (c, t) => [0, 1].map((z) => `${"ABC"[t]}${c}${z}`),
});
const view = (current: number) => ({ studyUid: "st", seriesUid: "A", c: 0, t: current, z: 0, phases: phases(current) });
const plain = { studyUid: "st", seriesUid: "B", c: 1, t: 2, z: 3 };

describe("scopeBaseOf", () => {
  it("keeps the tile's series and T for an ordinary series", () => {
    expect(scopeBaseOf(plain)).toEqual({ studyUid: "st", seriesUid: "B", t: 2 });
  });
  it("uses the displayed phase's source series with T=0 for a time concat", () => {
    for (const [i, uid] of ["A", "B", "C"].entries()) expect(scopeBaseOf(view(i))).toEqual({ studyUid: "st", seriesUid: uid, t: 0 });
  });
});

describe("matchScope", () => {
  it("ordinary series: same series, c and t", () => {
    expect(matchScope({ seriesUid: "B", c: 1, t: 2 }, plain)).toEqual({ homeT: null });
    expect(matchScope({ seriesUid: "B", c: "all", t: "all" }, plain)).toEqual({ homeT: null });
    expect(matchScope({ seriesUid: "X", c: 1, t: 2 }, plain)).toBeNull();
    expect(matchScope({ seriesUid: "B", c: 0, t: 2 }, plain)).toBeNull();
    expect(matchScope({ seriesUid: "B", c: 1, t: 0 }, plain)).toBeNull();
  });
  it("time concat: a local ROI shows only on its own phase", () => {
    const scope = { seriesUid: "B", c: 0, t: 0 };
    expect(matchScope(scope, view(1))).toEqual({ homeT: null });
    expect(matchScope(scope, view(0))).toBeNull();
    expect(matchScope(scope, view(2))).toBeNull();
  });
  it("time concat: an all-T ROI shows on every phase and remembers its own", () => {
    for (let i = 0; i < 3; i++) expect(matchScope({ seriesUid: "B", c: 0, t: "all" }, view(i))).toEqual({ homeT: 1 });
  });
  it("time concat: a series that is not part of the concat never matches", () => {
    expect(matchScope({ seriesUid: "X", c: 0, t: "all" }, view(1))).toBeNull();
  });
});

describe("homeImageIdOf", () => {
  it("prefers the remembered image", () => {
    expect(homeImageIdOf({ metadata: { referencedImageId: "B00", graphyHomeImageId: "A00" } })).toBe("A00");
    expect(homeImageIdOf({ metadata: { referencedImageId: "B00" } })).toBe("B00");
    expect(homeImageIdOf(undefined)).toBeUndefined();
  });
});
