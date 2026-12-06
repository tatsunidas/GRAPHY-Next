// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { afterEach, describe, expect, it } from "vitest";
import { promptAnnotationText } from "./textAnnotationPrompt";

const q = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const input = () => q("text-annotation-input") as HTMLTextAreaElement;
const key = (el: HTMLElement, k: string, shiftKey = false) =>
  el.dispatchEvent(new KeyboardEvent("keydown", { key: k, shiftKey, bubbles: true, cancelable: true }));

afterEach(() => {
  document.body.innerHTML = "";
});

describe("テキスト注釈の入力欄", () => {
  it("OK で入力した文字を返し、欄は閉じる（前後の空白は除く）", async () => {
    const p = promptAnnotationText();
    expect(q("text-annotation-dialog")).not.toBeNull();
    input().value = "  肝右葉の低吸収域  ";
    q("text-annotation-ok")!.click();
    expect(await p).toBe("肝右葉の低吸収域");
    expect(q("text-annotation-dialog")).toBeNull();
  });

  it("Enter で確定する。改行は入力できず 1 行になる（上流は 1 行で描くため）", async () => {
    const p = promptAnnotationText("初期");
    expect(input().value).toBe("初期");
    input().value = "一行目\n二行目";
    key(input(), "Enter");
    expect(await p).not.toMatch(/[\r\n]/);
  });

  it("キャンセル・Esc・背景クリックは null（取り消し）、空の決定は空文字", async () => {
    let p = promptAnnotationText("x");
    q("text-annotation-cancel")!.click();
    expect(await p).toBeNull();
    p = promptAnnotationText("x");
    key(input(), "Escape");
    expect(await p).toBeNull();
    p = promptAnnotationText("x");
    q("text-annotation-dialog")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(await p).toBeNull();
    p = promptAnnotationText("x");
    input().value = "   ";
    q("text-annotation-ok")!.click();
    expect(await p).toBe("");
  });

  it("2 つ同時には開かない（前のものは取り消され、欄は 1 つだけ）", async () => {
    const first = promptAnnotationText("a");
    const second = promptAnnotationText("b");
    expect(await first).toBeNull();
    expect(document.querySelectorAll('[data-testid="text-annotation-dialog"]')).toHaveLength(1);
    expect(input().value).toBe("b");
    q("text-annotation-ok")!.click();
    expect(await second).toBe("b");
  });

  it("欄の中のキーはビューアのショートカットへ上がらない", () => {
    void promptAnnotationText("");
    let leaked = false;
    document.addEventListener("keydown", () => (leaked = true));
    key(input(), "a");
    expect(leaked).toBe(false);
  });
});
