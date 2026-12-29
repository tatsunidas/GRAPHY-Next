import { metaData } from "@cornerstonejs/core";
import { describe, expect, it } from "vitest";
import {
  datasetRefOf,
  functionalGroupModalityLut,
  functionalGroupVoiLut,
  registerFunctionalGroupValuesProvider,
} from "./enhancedFunctionalGroups";

/** dicom-parser のデータセットの、使う範囲の形。値は文字列、シーケンスは配列。 */
function ds(values: Record<string, string | unknown[]>): any {
  const elements: Record<string, unknown> = {};
  for (const [tag, v] of Object.entries(values)) {
    elements[tag] = Array.isArray(v) ? { length: 1, items: v.map((d) => ({ dataSet: d })) } : { length: v.length };
  }
  return {
    elements,
    string: (t: string) => (typeof values[t] === "string" ? values[t] : undefined),
    floatString: (t: string) => (typeof values[t] === "string" ? Number.parseFloat(values[t] as string) : undefined),
  };
}

const pvt = (slope: string, intercept: string, unit: string) => ds({ x00281053: slope, x00281052: intercept, x00281054: unit });
const voi = (c: string, w: string) => ds({ x00281050: c, x00281051: w });
const groups = (pv: [string, string, string], w: [string, string]) => ds({ x00289145: [pvt(...pv)], x00289132: [voi(...w)] });

const shared = ds({ x52009229: [groups(["1", "-1024", "HU"], ["40", "400"])], x52009230: [ds({}), ds({})] });
const perFrame = ds({
  x52009230: [groups(["1", "-1024", "HU"], ["40", "400"]), groups(["2.5", "0.25", "US"], ["75000\\100", "160000\\200"])],
});

describe("機能グループの値の変換と窓", () => {
  it("共有の群を全フレームに使う", () => {
    for (const frame of [1, 2]) {
      expect(functionalGroupModalityLut(shared, frame)).toEqual({ rescaleSlope: 1, rescaleIntercept: -1024, rescaleType: "HU" });
      expect(functionalGroupVoiLut(shared, frame)).toMatchObject({ windowCenter: [40], windowWidth: [400] });
    }
  });

  it("フレームごとの群は、そのフレームの値を使う（小数・複数の窓）", () => {
    expect(functionalGroupModalityLut(perFrame, 2)).toEqual({ rescaleSlope: 2.5, rescaleIntercept: 0.25, rescaleType: "US" });
    expect(functionalGroupVoiLut(perFrame, 2)).toMatchObject({ windowCenter: [75000, 100], windowWidth: [160000, 200] });
    expect(functionalGroupModalityLut(perFrame, 1)?.rescaleIntercept).toBe(-1024);
  });

  it("根に値がある画像と、値がどこにも無い画像は、何も返さない", () => {
    const root = ds({
      x00281052: "-1000",
      x00281053: "1",
      x00281050: "50",
      x00281051: "350",
      x52009229: [groups(["2", "0", "HU"], ["999", "999"])],
    });
    expect(functionalGroupModalityLut(root, 1)).toBeUndefined();
    expect(functionalGroupVoiLut(root, 1)).toBeUndefined();
    expect(functionalGroupModalityLut(ds({}), 1)).toBeUndefined();
    expect(functionalGroupVoiLut(ds({}), 1)).toBeUndefined();
  });

  it("imageId からデータセットとフレームを引く", () => {
    expect(datasetRefOf("wadouri:http://h/api/instances/1.2/file")).toEqual({ url: "http://h/api/instances/1.2/file", frame: 1 });
    expect(datasetRefOf("wadouri:http://h/file?frame=3")).toEqual({ url: "http://h/file", frame: 3 });
    expect(datasetRefOf("wadouri:http://h/file?a=1&frame=2")).toEqual({ url: "http://h/file?a=1", frame: 2 });
    expect(datasetRefOf("graphy-thickslab:abc")).toBeNull();
  });

  it("登録すると metaData が返す", () => {
    registerFunctionalGroupValuesProvider((url) => (url === "u" ? perFrame : undefined));
    expect(metaData.get("modalityLutModule", "wadouri:u?frame=2")?.rescaleSlope).toBe(2.5);
    expect(metaData.get("voiLutModule", "wadouri:u?frame=1")?.windowCenter).toEqual([40]);
    expect(metaData.get("modalityLutModule", "wadouri:other")).toBeUndefined();
  });
});
