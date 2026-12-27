/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { utilities } from "@cornerstonejs/core";
import { describe, expect, it } from "vitest";

import {
  dataRange,
  dragRange,
  minWindowWidth,
  openRange,
  rangeFromWindow,
  voiFunctionOf,
  voiFunctionOfViewport,
  windowFromRange,
  type VoiFunction,
} from "./voiFunction";

const FUNCTIONS: VoiFunction[] = ["LINEAR", "LINEAR_EXACT", "SIGMOID"];
const CASES: [number, number][] = [[40, 400], [-600, 1500], [0.001, 0.002], [128, 1.5], [0, 2000], [1e6, 3]];

describe("voiFunctionOf", () => {
  it("知っている値と配列を読み、指定なし・未知の値は LINEAR", () => {
    expect(voiFunctionOf("SIGMOID")).toBe("SIGMOID");
    expect(voiFunctionOf(["LINEAR_EXACT"])).toBe("LINEAR_EXACT");
    expect(voiFunctionOf("LINEAR")).toBe("LINEAR");
    expect(voiFunctionOf(undefined)).toBe("LINEAR");
    expect(voiFunctionOf("S")).toBe("LINEAR");
  });

  it("ビューポートから読む。読めなければ LINEAR", () => {
    expect(voiFunctionOfViewport({ getProperties: () => ({ VOILUTFunction: "SIGMOID" }) })).toBe("SIGMOID");
    expect(voiFunctionOfViewport({})).toBe("LINEAR");
    expect(voiFunctionOfViewport({ getProperties: () => { throw new Error("x"); } })).toBe("LINEAR");
  });
});

describe("窓と範囲の往復", () => {
  it.each(FUNCTIONS)("%s: 窓 → 範囲 → 窓で戻り、下限 < 上限", (fn) => {
    // SIGMOID の幅 1 以下は表せない（下の試験）。
    for (const [c, w] of CASES.filter(([, w]) => fn !== "SIGMOID" || w > 1)) {
      const r = rangeFromWindow(c, w, fn);
      expect(r.upper).toBeGreaterThan(r.lower);
      const back = windowFromRange(r, fn);
      expect(back.center).toBeCloseTo(c, 9);
      expect(back.width).toBeCloseTo(w, 9);
    }
  });

  it("LINEAR と LINEAR_EXACT は中心 ± 幅/2", () => {
    expect(rangeFromWindow(40, 400, "LINEAR")).toEqual({ lower: -160, upper: 240 });
    expect(rangeFromWindow(40, 400, "LINEAR_EXACT")).toEqual({ lower: -160, upper: 240 });
  });

  it("SIGMOID の範囲からは、描画側（cornerstone の LINEAR の逆算）で同じ窓が出る", () => {
    const r = rangeFromWindow(128, 100, "SIGMOID");
    expect(utilities.windowLevel.toWindowLevel(r.lower, r.upper)).toEqual({ windowCenter: 128, windowWidth: 100 });
  });

  it("幅 0 以下や、SIGMOID の幅 1 以下でも、下限 < 上限", () => {
    for (const fn of FUNCTIONS) {
      for (const [c, w] of [[0, 0], [100, -5], [-1024, 0], [0.5, 1], [0.001, 0.0005]]) {
        const r = rangeFromWindow(c, w, fn);
        expect(r.upper).toBeGreaterThan(r.lower);
      }
    }
    expect(minWindowWidth(0)).toBe(1e-12);
    expect(minWindowWidth(-2000)).toBeCloseTo(2e-3, 12);
  });
});

describe("openRange", () => {
  it("幅のある範囲はそのまま返す", () => {
    const r = { lower: 1, upper: 2 };
    expect(openRange(r)).toBe(r);
  });

  it.each([[0.5, 1], [0.5, 0.5], [0.002, 0.003], [100, 1]])("cornerstone の LINEAR で潰れる窓 %f/%f は 中心 ± 幅/2 になる", (c, w) => {
    const collapsed = utilities.windowLevel.toLowHighRange(w, c, "LINEAR" as never);
    expect(collapsed.upper).toBeLessThanOrEqual(collapsed.lower);
    const r = openRange(collapsed);
    expect(r.lower).toBeCloseTo(c - w / 2, 12);
    expect(r.upper).toBeCloseTo(c + w / 2, 12);
  });

  it("大きく逆転した範囲も下限 < 上限になる", () => {
    const r = openRange({ lower: 10, upper: 0 });
    expect(r.upper).toBeGreaterThan(r.lower);
  });
});

describe("dragRange", () => {
  it.each(FUNCTIONS)("%s: 変化 0 なら範囲は変わらない", (fn) => {
    for (const [c, w] of CASES) {
      const r = rangeFromWindow(c, w, fn);
      const next = dragRange(r, fn, 0, 0);
      expect(next.lower).toBeCloseTo(r.lower, 9);
      expect(next.upper).toBeCloseTo(r.upper, 9);
    }
  });

  it("幅と中心の増分を当てる。幅を負まで下げても潰れない", () => {
    expect(dragRange({ lower: -160, upper: 240 }, "LINEAR", 20, 5)).toEqual({ lower: -165, upper: 255 });
    const r = dragRange({ lower: 0, upper: 1 }, "LINEAR_EXACT", -100, 0);
    expect(r.upper).toBeGreaterThan(r.lower);
  });
});

describe("dataRange", () => {
  it("値に幅があれば最小・最大のまま。一様なら、その値が中央（中間の灰色）になる", () => {
    expect(dataRange(-5, 20)).toEqual({ lower: -5, upper: 20 });
    expect(dataRange(100, 100)).toEqual({ lower: 99.5, upper: 100.5 });
    expect(dataRange(0, 0)).toEqual({ lower: -0.5, upper: 0.5 });
  });
});
