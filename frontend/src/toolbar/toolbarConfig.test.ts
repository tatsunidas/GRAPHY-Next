import { describe, expect, it } from "vitest";

import { moveEntry, parseToolbarPrefs, setEntryShown, visibleEntries, type ToolbarEntry } from "./toolbarConfig";

const items: ToolbarEntry[] = [
  { id: "a", group: "g1", available: true },
  { id: "b", group: "g1", available: false },
  { id: "c", group: "g1", available: true },
  { id: "d", group: "g2", available: true },
  { id: "z", group: "g2", available: true, fixed: true },
];
const ids = (prefs = { hidden: [] as string[], order: [] as string[] }) => visibleEntries(items, prefs).map((i) => i.id);

describe("ツールバーの設定", () => {
  it("壊れた値・形の違う値は既定にする", () => {
    for (const raw of [null, "", "{", "[1]", '{"main":3}', '{"main":{"hidden":"a","order":[1]}}']) {
      expect(parseToolbarPrefs(raw, "main")).toEqual({ hidden: [], order: [] });
    }
    expect(parseToolbarPrefs('{"main":{"hidden":["a"],"order":["c","a"]}}', "main")).toEqual({ hidden: ["a"], order: ["c", "a"] });
  });
  it("出せない項目と隠した項目を除く。固定の項目は隠せない。知らない ID は無視する", () => {
    expect(ids()).toEqual(["a", "c", "d", "z"]);
    expect(ids({ hidden: ["a", "z", "nothing"], order: ["nothing"] })).toEqual(["c", "d", "z"]);
  });
  it("順序の記録に無い項目は、定義で直前の項目の後ろ（先頭の項目は先頭）に入る", () => {
    expect(ids({ hidden: [], order: ["c", "a"] })).toEqual(["c", "a", "d", "z"]);
    expect(ids({ hidden: [], order: ["c"] })).toEqual(["a", "c", "d", "z"]);
    expect(ids({ hidden: [], order: ["z"] })).toEqual(["a", "c", "d", "z"]);
  });
  it("移動は同じグループの出せる項目どうし。グループの端では動かない", () => {
    const down = moveEntry(items, { hidden: [], order: [] }, "a", 1)!;
    expect(ids(down)).toEqual(["c", "a", "d", "z"]);
    expect(moveEntry(items, { hidden: [], order: [] }, "a", -1)).toBeNull();
    expect(moveEntry(items, { hidden: [], order: [] }, "c", 1)).toBeNull();
    expect(moveEntry(items, { hidden: [], order: [] }, "d", -1)).toBeNull();
  });
  it("表示の切り替え", () => {
    const off = setEntryShown({ hidden: [], order: [] }, "a", false);
    expect(off.hidden).toEqual(["a"]);
    expect(setEntryShown(off, "a", true).hidden).toEqual([]);
  });
});
