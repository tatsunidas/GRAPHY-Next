import { describe, expect, it } from "vitest";
import { parseParallelismInput } from "./ImportParallelismField";

describe("並列数の入力", () => {
  it("空・auto は自動、1〜16 の整数はそのまま", () => {
    expect(parseParallelismInput("")).toBe("auto");
    expect(parseParallelismInput(" AUTO ")).toBe("auto");
    expect(parseParallelismInput("4")).toBe("4");
    expect(parseParallelismInput("16")).toBe("16");
  });
  it("範囲外・数でない値は保存させない（黙って丸めない）", () => {
    for (const v of ["0", "17", "-1", "2.5", "abc", "100"]) expect(parseParallelismInput(v)).toBeNull();
  });
});
