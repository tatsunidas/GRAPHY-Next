/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import { uniqueSeries } from "./roiRows";

describe("uniqueSeries", () => {
  const s = (patientKey: string, seriesUid: string, label: string) => ({ patientKey, seriesUid, label });
  it("keeps the first entry of each patient and series, in order", () => {
    const got = uniqueSeries([s("p", "A", "tile"), s("p", "B", "part1"), s("p", "A", "part2"), s("q", "A", "other patient")]);
    expect(got.map((x) => x.label)).toEqual(["tile", "part1", "other patient"]);
  });
});
