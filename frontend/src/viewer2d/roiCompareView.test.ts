import { describe, expect, it } from "vitest";
import { compareRoiValues } from "../viewer/roiCompare";
import { compareCsv, compareNoticeKeys, pickComparePair, type CompareChoice } from "./roiCompareView";

const c = (uid: string, mean: number | null, unit = "HU"): CompareChoice => ({ uid, index: 1, label: uid, value: mean === null ? null : { mean, unit } });

describe("roiCompareView", () => {
  it("A・B の既定: 手で選んだ値、選択中の 2 件、値のある先頭の 2 件の順", () => {
    const list = [c("x", null), c("y", 1), c("z", 2), c("w", 3)];
    const pick = (chosen: { a: string; b: string } | null, pre: string[]) => {
      const p = pickComparePair(list, chosen, pre);
      return p && [p.a.uid, p.b.uid];
    };
    expect(pick(null, [])).toEqual(["y", "z"]);
    expect(pick(null, ["z", "w"])).toEqual(["z", "w"]);
    expect(pick(null, ["z"])).toEqual(["y", "z"]);
    expect(pick({ a: "w", b: "y" }, ["z", "w"])).toEqual(["w", "y"]);
    expect(pickComparePair([c("y", 1)], null, [])).toBeNull();
  });

  it("注意の文: 参照 0・負の値・単位違い", () => {
    const keys = (a: CompareChoice, b: CompareChoice) => compareNoticeKeys(a.value, b.value, compareRoiValues(a.value, b.value));
    expect(keys(c("a", 48), c("b", 12))).toEqual([]);
    expect(keys(c("a", 48), c("b", 0))).toEqual(["roiCompare.warn.referenceZero"]);
    expect(keys(c("a", 40), c("b", -100))).toEqual(["roiCompare.warn.negative", "roiCompare.warn.negativeMichelson"]);
    expect(keys(c("a", 48, "Bq/mL"), c("b", 35))).toEqual(["roiCompare.warn.unitMismatch"]);
    expect(keys(c("a", null), c("b", 1))).toEqual(["roiCompare.warn.noValues"]);
  });

  it("CSV: 計算できない指標は空欄と理由", () => {
    const [a, b] = [c("a,1", 48), c("b", 0)];
    expect(compareCsv(a, b, compareRoiValues(a.value, b.value)).split("\r\n")[1]).toBe('"a,1",b,48,0,HU,,48,1,,reference-zero');
  });
});
