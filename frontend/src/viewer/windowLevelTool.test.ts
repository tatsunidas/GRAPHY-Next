/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { WindowLevelTool } from "@cornerstonejs/tools";
import { describe, expect, it } from "vitest";

import { GraphyWindowLevelTool } from "./windowLevelTool";

const proto = GraphyWindowLevelTool.prototype as unknown as {
  getNewRange(this: unknown, a: unknown): { lower: number; upper: number };
};

/** 倍率（上流の値域の計算）だけを差し替えて、ドラッグ 1 回ぶんを計算する。 */
function drag(fn: string | undefined, range: { lower: number; upper: number }, delta: [number, number], multiplier = 1) {
  return proto.getNewRange.call(
    { _getMultiplierFromDynamicRange: () => multiplier },
    { viewport: { getProperties: () => ({ VOILUTFunction: fn }) }, deltaPointsCanvas: delta, ...range },
  );
}

describe("GraphyWindowLevelTool", () => {
  it("上流と同じツール名で登録される", () => {
    expect(GraphyWindowLevelTool.toolName).toBe(WindowLevelTool.toolName);
  });

  it.each([undefined, "LINEAR", "LINEAR_EXACT", "SIGMOID"])("%s: 動かした量 0 では窓が変わらない", (fn) => {
    const next = drag(fn, { lower: 0.001, upper: 0.003 }, [0, 0]);
    if (fn === "SIGMOID") return; // 幅 1 以下の SIGMOID は表せない（voiFunction.ts）
    expect(next.lower).toBeCloseTo(0.001, 12);
    expect(next.upper).toBeCloseTo(0.003, 12);
  });

  it("SIGMOID も動かした量 0 では変わらず、往復で戻る", () => {
    const start = { lower: 64, upper: 191 };
    expect(drag("SIGMOID", start, [0, 0])).toEqual(start);
    expect(drag("SIGMOID", drag("SIGMOID", start, [10, 4]), [-10, -4])).toEqual(start);
  });

  it("横は幅、縦は中心を、倍率を掛けて変える", () => {
    expect(drag("LINEAR", { lower: -160, upper: 240 }, [10, 5], 2)).toEqual({ lower: -160, upper: 260 });
  });
});
