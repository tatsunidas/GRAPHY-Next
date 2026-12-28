import { describe, expect, it } from "vitest";

import { cardiacPercent, orderPhases } from "./temporalConcat";

const row = (value: string, depth = 0) => ({ depth, tag: "(0020,9241)", name: "NominalPercentageOfCardiacPhase", vr: "FD", value });

describe("心位相の並び", () => {
  it("全シリーズにあって値が異なれば、取得日時より %RR を優先する", () => {
    const k = (p: number | null, t: string) => ({ cardiacPercent: p, acquisitionDate: "20260101", acquisitionTime: t });
    expect(orderPhases([k(75, "100000"), k(0, "100001"), k(30, "100002")])).toEqual({ order: [1, 2, 0], source: "cardiac" });
    // 1 本でも無い・同じ値があるときは、今までの出所で並べる
    expect(orderPhases([k(75, "100001"), k(null, "100000")])).toEqual({ order: [1, 0], source: "acquisition" });
    expect(orderPhases([k(75, "100001"), k(75, "100000")])).toEqual({ order: [1, 0], source: "acquisition" });
  });

  it("1 ファイルの中で値が 1 通りのときだけ読む", () => {
    expect(cardiacPercent([row("40", 4), row("40", 4)])).toBe(40);
    expect(cardiacPercent([row("0"), row("10")])).toBeNull();
    expect(cardiacPercent([row("")])).toBeNull();
    expect(cardiacPercent([])).toBeNull();
  });
});
