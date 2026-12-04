import { describe, expect, it } from "vitest";
import { resolveAnonScope } from "./anonScope";

describe("resolveAnonScope", () => {
  it("正例: チェックした 2 件だけが対象になる", () => {
    expect(resolveAnonScope(false, ["1.2.3", "1.2.4"])).toEqual({ kind: "checked", uids: ["1.2.3", "1.2.4"] });
  });

  it("負例: チェックが 0 件なら対象なし（行を選択しただけのスタディは渡らない）", () => {
    expect(resolveAnonScope(false, [])).toEqual({ kind: "none" });
  });

  it("検索結果全体を ON にしたときだけ whole になる（チェックの有無に関係なく）", () => {
    expect(resolveAnonScope(true, [])).toEqual({ kind: "whole" });
    expect(resolveAnonScope(true, ["1.2.3"])).toEqual({ kind: "whole" });
  });

  it("重複と空文字は数えず、順序は保つ", () => {
    expect(resolveAnonScope(false, ["b", "a", "b", ""])).toEqual({ kind: "checked", uids: ["b", "a"] });
    expect(resolveAnonScope(false, ["", ""])).toEqual({ kind: "none" });
  });
});
