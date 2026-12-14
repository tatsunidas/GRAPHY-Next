/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import {
  canSaveRecipe,
  emptyRecipe,
  errorCodeOf,
  errorKey,
  isTerminal,
  needsSkipAck,
  normalizeRecipe,
  progressPercent,
  recipeErrors,
  type Recipe,
} from "./recipeView";

const ok = (o: Partial<Recipe> = {}): Recipe => ({ ...emptyRecipe(), id: "rcp_1", name: "朝の取り寄せ", sourceAet: "PACS", destAet: "VIEWER", ...o });

describe("recipeErrors", () => {
  it("正しい入力は誤りなし", () => expect(recipeErrors(ok(), [])).toEqual([]));
  it("空の既定は名前・取り寄せ元・送り先が足りない", () => expect(recipeErrors(emptyRecipe(), [])).toEqual(["name", "source", "dest"]));
  it("取り寄せ元と送り先が同じなら same", () => expect(recipeErrors(ok({ destAet: "PACS" }), [])).toContain("same"));
  it("名前は 60 文字まで", () => {
    expect(recipeErrors(ok({ name: "あ".repeat(60) }), [])).toEqual([]);
    expect(recipeErrors(ok({ name: "あ".repeat(61) }), [])).toContain("name");
    expect(recipeErrors(ok({ name: "  " }), [])).toContain("name");
  });
  it("同名は別の id にだけ重複", () => {
    expect(recipeErrors(ok(), [ok()])).toEqual([]);
    expect(recipeErrors(ok({ id: "" }), [ok()])).toContain("nameDup");
  });
  it("過去 N 日は 1〜30 の整数", () => {
    const d = (days?: number) => recipeErrors(ok({ dateRange: { kind: "pastDays", days } }), []);
    expect(d(1)).toEqual([]);
    expect(d(30)).toEqual([]);
    expect(d(0)).toContain("days");
    expect(d(31)).toContain("days");
    expect(d(2.5)).toContain("days");
    expect(d(undefined)).toContain("days");
  });
});

describe("確認を省く設定", () => {
  it("オフ→オンのときだけ理由のチェックが要る", () => {
    const off = ok();
    const on = ok({ skipMcpConfirm: true });
    expect(needsSkipAck(off, on)).toBe(true);
    expect(needsSkipAck(undefined, on)).toBe(true);
    expect(needsSkipAck(on, on)).toBe(false);
    expect(needsSkipAck(on, off)).toBe(false);
  });
  it("チェックが無いと保存できない（負例）", () => {
    const on = ok({ skipMcpConfirm: true });
    expect(canSaveRecipe(on, [], ok(), false)).toBe(false);
    expect(canSaveRecipe(on, [], ok(), true)).toBe(true);
    expect(canSaveRecipe(ok(), [], undefined, false)).toBe(true);
  });
});

describe("normalizeRecipe", () => {
  it("空白を削り、pastDays 以外の days を落とし、空のモダリティは null", () => {
    const n = normalizeRecipe(ok({ name: " a ", modality: "", dateRange: { kind: "today", days: 9 } }));
    expect(n.name).toBe("a");
    expect(n.modality).toBeNull();
    expect(n.dateRange).toEqual({ kind: "today" });
    expect(normalizeRecipe(ok({ dateRange: { kind: "pastDays", days: 3 } })).dateRange).toEqual({ kind: "pastDays", days: 3 });
  });
});

describe("実行の状態", () => {
  it("終端", () => {
    expect(["DONE", "INCOMPLETE", "FAILED", "CANCELLED"].every((s) => isTerminal(s as never))).toBe(true);
    expect(isTerminal("RUNNING")).toBe(false);
    expect(isTerminal("QUEUED")).toBe(false);
  });
  it("進捗は送信済み＋失敗の割合（total 0 は 0）", () => {
    expect(progressPercent({ total: 0, retrieved: 0, sent: 0, failed: 0 })).toBe(0);
    expect(progressPercent({ total: 4, retrieved: 3, sent: 1, failed: 1 })).toBe(50);
    expect(progressPercent({ total: 2, retrieved: 2, sent: 5, failed: 0 })).toBe(100);
  });
  it("知らないコードは汎用の文言", () => {
    expect(errorKey("too-many")).toBe("recipe.err.too-many");
    expect(errorKey("zzz")).toBe("recipe.err.generic");
    expect(errorKey(null)).toBe("recipe.err.generic");
  });
  it("エラー本文のコードを取り出す", () => {
    expect(errorCodeOf({ detail: { error: "busy" } })).toBe("busy");
    expect(errorCodeOf(new Error("x"))).toBeNull();
  });
});
