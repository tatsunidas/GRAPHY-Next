import { describe, expect, it } from "vitest";
import { projectPainted, type RawPainted } from "./registry";

const raw = {
  handle: "m1",
  tileIndex: 0,
  segIndex: 1,
  name: "患者 太郎 の肝臓",
  slices: 2,
  visible: true,
  maskId: "graphy-seg-1",
  time: { scope: "each" as const, count: 4, at: 2, seriesLabel: "患者 太郎" },
} as RawPainted;

describe("projectPainted の時相", () => {
  it("時相は範囲の種類と番号だけを出す。名前は許した設定のときだけ", () => {
    expect(projectPainted([raw], { includeLabels: false })).toEqual({
      painted: [{ mask: "m1", tile: "tile1", segment: 1, slices: 2, visible: true, time: { scope: "each", count: 4, at: 2 } }],
    });
  });
  it("時相のないシリーズの塗りには time を足さない", () => {
    const out = projectPainted([{ ...raw, time: undefined }], { includeLabels: false }) as { painted: object[] };
    expect(out.painted[0]).not.toHaveProperty("time");
  });
});
