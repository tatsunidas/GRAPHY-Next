import { describe, expect, it } from "vitest";
import { defaultLut, serializeUserLut, type UserLut } from "./lutProfile";
import { USER_LUT_PREFIX, extractUserLuts, toDeleteUpdate, toStoreUpdate } from "./userLutStore";

const mk = (id: string, name: string): UserLut => ({ ...defaultLut(name, 0, 100, { mode: "absolute", unit: "HU" }), id });
const stored = (...l: UserLut[]) => Object.fromEntries(l.map((x) => [USER_LUT_PREFIX + x.id, serializeUserLut(x)]));

describe("extractUserLuts", () => {
  it("名前順で返し、削除済み（空文字）と別の鍵は数えない", () => {
    const r = extractUserLuts({
      ...stored(mk("bbbb", "骨"), mk("aaaa", "肺")),
      "lut.user.gone": "",
      "viewer.wlPresets": "[]",
    });
    expect(r.items.map((l) => l.id).sort()).toEqual(["aaaa", "bbbb"]);
    expect(r.items.map((l) => l.name)).toEqual([...r.items.map((l) => l.name)].sort((a, b) => a.localeCompare(b)));
    expect(r.broken).toEqual([]);
  });
  it("読めない値と、鍵と id の食い違いは理由つきで分ける（負例）", () => {
    const good = mk("cccc", "ok");
    const r = extractUserLuts({
      ...stored(good),
      "lut.user.zzzz": "{",
      "lut.user.dddd": serializeUserLut(mk("eeee", "取り違え")),
    });
    expect(r.items.map((l) => l.id)).toEqual(["cccc"]);
    expect(r.broken).toEqual([
      { key: "lut.user.zzzz", reason: "unreadable" },
      { key: "lut.user.dddd", reason: "id-mismatch" },
    ]);
  });
});

describe("更新分", () => {
  it("保存は 1 キー 1 件、削除は空文字、書いて読み戻せる", () => {
    const l = mk("ffff", "x");
    const u = toStoreUpdate(l);
    expect(Object.keys(u)).toEqual(["lut.user.ffff"]);
    expect(extractUserLuts(u).items[0].name).toBe("x");
    expect(toDeleteUpdate("ffff")).toEqual({ "lut.user.ffff": "" });
    expect(extractUserLuts({ ...u, ...toDeleteUpdate("ffff") }).items).toEqual([]);
  });
});
