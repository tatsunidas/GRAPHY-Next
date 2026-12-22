import { describe, expect, it } from "vitest";
import { skipEmptyContourEdit } from "./roiContourTools";

describe("skipEmptyContourEdit", () => {
  const make = () => {
    const calls: unknown[] = [];
    const tool = {
      editData: {} as { fusedCanvasPoints?: number[][] },
      // 上流と同じく、点の列の長さを読む。
      finishEditAndStartNewEdit(evt: unknown) {
        calls.push([evt, this.editData.fusedCanvasPoints!.length]);
      },
    };
    return { tool, calls };
  };

  it("点の列が無ければ確定しない（そのまま呼ぶと例外になる）", () => {
    const bare = make();
    expect(() => bare.tool.finishEditAndStartNewEdit("e")).toThrow(TypeError);
    const { tool, calls } = make();
    skipEmptyContourEdit(tool);
    expect(() => tool.finishEditAndStartNewEdit("e")).not.toThrow();
    expect(calls).toEqual([]);
  });

  it("点の列があれば上流の確定をそのまま呼ぶ", () => {
    const { tool, calls } = make();
    skipEmptyContourEdit(tool);
    tool.editData.fusedCanvasPoints = [[0, 0], [1, 1]];
    tool.finishEditAndStartNewEdit("e");
    expect(calls).toEqual([["e", 2]]);
  });
});
