/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { afterEach, describe, expect, it } from "vitest";
import { addMeasure3d, clearMeasure3d, listMeasure3d } from "../viewer/roiLedger";
import { sanitizeMeasure3d } from "../viewer/roiMeasure3d";
import { getMeasurements, measurePhase, setMeasureView } from "./measureStore";
import { discardVoxelDerived, voxelDerivedCounts } from "./scene3d";

const m = (id: string, seriesUid: string, t?: number) => ({ id, a: [0, 0, 0] as [number, number, number], b: [1, 0, 0] as [number, number, number], seriesUid, ...(t === undefined ? {} : { t }) });

afterEach(() => {
  setMeasureView(null);
  clearMeasure3d();
});

describe("3D の定規と時相", () => {
  it("合う時相（と時相の無い定規）だけを出し、新しい定規にはいまの時相を刻む", () => {
    addMeasure3d(m("t0", "S", 0));
    addMeasure3d(m("t1", "S", 1));
    addMeasure3d(m("any", "S"));
    addMeasure3d(m("other", "S2"));
    setMeasureView({ seriesUid: "S", t: 1 });
    expect(getMeasurements().map((x) => x.id)).toEqual(["t1", "any"]);
    expect(measurePhase()).toEqual({ t: 1 });
    setMeasureView({ seriesUid: "S", t: 0 });
    expect(getMeasurements().map((x) => x.id)).toEqual(["t0", "any"]);
    setMeasureView({ seriesUid: "S", t: null });
    expect(measurePhase()).toEqual({});
  });

  it("保存の形は時相を保ち、壊れた時相は捨てる", () => {
    expect(sanitizeMeasure3d(m("a", "S", 2))?.t).toBe(2);
    expect(sanitizeMeasure3d({ ...m("a", "S"), t: -1 })?.t).toBeUndefined();
  });

  it("時相の切り替えの「画素から作った物を捨てる」は、保存済みの定規を消さず、再生も止めない", () => {
    addMeasure3d(m("t0", "S", 0));
    expect(voxelDerivedCounts().measurements).toBe(0);
    discardVoxelDerived();
    expect(listMeasure3d().map((x) => x.id)).toEqual(["t0"]);
  });
});
