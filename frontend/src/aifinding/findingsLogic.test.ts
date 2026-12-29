/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import type { StudySummary } from "./api";
import { imageNumber, sortByAi } from "./findingsLogic";
import { boxCorners } from "./findingsOverlay";

const studies = ["none", "zero", "two", "nomark", "one"].map((studyInstanceUid) => ({ studyInstanceUid }));
const summary = (needsReview: number | null, unreviewed: number) => ({ needsReview, unreviewed }) as StudySummary;
const map = new Map([["zero", summary(0, 0)], ["two", summary(2, 3)], ["nomark", summary(null, 5)], ["one", summary(2, 4)]]);
const order = (key: "aiNeedsReview" | "aiUnreviewed", dir: "asc" | "desc") =>
  sortByAi(studies, { key, dir }, map).map((s) => s.studyInstanceUid);

describe("AI の列の並び替え", () => {
  it("多い順。同じ件数は未確認の多い順で、印なし・結果なしは後ろ", () => {
    expect(order("aiNeedsReview", "desc")).toEqual(["one", "two", "zero", "nomark", "none"]);
  });
  it("昇順でも、結果の無い検査は最後", () => {
    expect(order("aiNeedsReview", "asc")).toEqual(["zero", "one", "two", "nomark", "none"]);
    expect(order("aiUnreviewed", "asc")).toEqual(["zero", "two", "one", "nomark", "none"]);
  });
});

describe("所見の位置", () => {
  it("画像の番号は並びの何枚目か。無い画像は null", () => {
    const layout = { cells: [{ sopInstanceUid: "a", z: 0, c: 0, t: 0 }, { sopInstanceUid: "b", z: 1, c: 0, t: 0 }] } as never;
    expect(imageNumber(layout, "b", null)).toBe(2);
    expect(imageNumber(layout, "x", null)).toBeNull();
  });
  it("箱の 4 隅は面の向きに沿う", () => {
    expect(boxCorners([1, 2, 0], [5, 6, 0], [1, 0, 0])).toEqual([[1, 2, 0], [5, 2, 0], [5, 6, 0], [1, 6, 0]]);
    expect(boxCorners([1, 2, 0], [5, 6, 0], [0, 1, 0])).toEqual([[1, 2, 0], [1, 6, 0], [5, 6, 0], [5, 2, 0]]);
  });
});
