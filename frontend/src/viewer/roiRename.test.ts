import { describe, expect, it } from "vitest";
import { planRename } from "./roiRename";

const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ key: `k${i}` }));

describe("planRename", () => {
  it("連番なしは全行に同じ名前（前後の空白は除く）", () => {
    expect(planRename(rows(3), "  腫瘍 ", false)).toEqual([
      { key: "k0", name: "腫瘍" }, { key: "k1", name: "腫瘍" }, { key: "k2", name: "腫瘍" },
    ]);
  });
  it("連番ありは「名前 1」から、渡された順", () => {
    expect(planRename(rows(3), "腫瘍", true).map((x) => x.name)).toEqual(["腫瘍 1", "腫瘍 2", "腫瘍 3"]);
  });
  it("桁が増えても素直に数える（9 → 10）", () => {
    const out = planRename(rows(10), "A", true);
    expect(out[8].name).toBe("A 9");
    expect(out[9].name).toBe("A 10");
  });
  it("空・空白だけの名前は何も変えない", () => {
    expect(planRename(rows(2), "", false)).toEqual([]);
    expect(planRename(rows(2), "   ", true)).toEqual([]);
  });
  it("渡されていない行は含まれない（負例）", () => {
    const out = planRename([{ key: "a" }, { key: "c" }], "X", false);
    expect(out.map((x) => x.key)).toEqual(["a", "c"]);
  });
  it("対象が 0 件なら空", () => expect(planRename([], "X", true)).toEqual([]));
});
