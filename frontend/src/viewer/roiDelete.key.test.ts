/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";

import { shouldDeleteOnKey, type DeleteKeyContext } from "./roiDelete";

const base: DeleteKeyContext = { defaultPrevented: false, onViewport: false, drawing: false, textEntry: false, inOverlay: false, tag: "BODY" };

describe("shouldDeleteOnKey", () => {
  it("画像の上では、先に preventDefault されていても消す", () => {
    expect(shouldDeleteOnKey({ ...base, defaultPrevented: true, onViewport: true, tag: "DIV" })).toBe(true);
  });
  it("画像以外で処理済みのキーは触らない", () => {
    expect(shouldDeleteOnKey({ ...base, defaultPrevented: true })).toBe(false);
  });
  it("未処理ならスライダーに focus があっても消す", () => {
    expect(shouldDeleteOnKey({ ...base, tag: "INPUT" })).toBe(true);
  });
  it.each<[string, Partial<DeleteKeyContext>]>([
    ["描いている途中", { drawing: true, onViewport: true }],
    ["文字の入力中", { textEntry: true }],
    ["ダイアログの中", { inOverlay: true }],
    ["選択欄", { tag: "SELECT" }],
  ])("%sは消さない", (_name, k) => {
    expect(shouldDeleteOnKey({ ...base, ...k })).toBe(false);
  });
});
