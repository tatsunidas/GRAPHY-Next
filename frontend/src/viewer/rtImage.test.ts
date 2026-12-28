/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import { rtImageInfoOf } from "./rtImage";

const ds = (tags: Record<string, number[]>) => ({ floatString: (t: string, i = 0) => tags[t]?.[i] });
const full = { x30020011: [0.8, 0.4], x30020022: [1000], x30020026: [1500], x300a011e: [0] };

describe("rtImageInfoOf", () => {
  it("scales the image plane spacing to the isocenter plane", () => {
    const info = rtImageInfoOf(ds(full));
    expect(info.isocenterSpacing![0]).toBeCloseTo((0.8 * 1000) / 1500, 9);
    expect(info.isocenterSpacing![1]).toBeCloseTo((0.4 * 1000) / 1500, 9);
    expect(info.gantryDeg).toBe(0);
  });

  it("gives no spacing when any of spacing, SID or SAD is missing", () => {
    for (const key of ["x30020011", "x30020022", "x30020026"] as const) {
      expect(rtImageInfoOf(ds({ ...full, [key]: [] })).isocenterSpacing).toBeNull();
    }
  });
});
