// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import { blocksTextSelection } from "./shiftSelect";

const el = (html: string, pick = "*") => {
  const host = document.createElement("div");
  host.innerHTML = html;
  return host.querySelector(pick)!;
};

describe("Shift+クリックでの文字選択を止める対象", () => {
  it("Shift+左ボタンのときだけ止める", () => {
    const target = el("<span>Zoom</span>");
    expect(blocksTextSelection({ shiftKey: true, button: 0, target })).toBe(true);
    expect(blocksTextSelection({ shiftKey: false, button: 0, target })).toBe(false);
    expect(blocksTextSelection({ shiftKey: true, button: 2, target })).toBe(false);
  });

  it("文字を打つ欄と選択欄は止めない。チェックボックスやボタンは止める", () => {
    const keep = ["<input>", "<input type='text'>", "<input type='number'>", "<textarea></textarea>",
      "<select></select>", "<div contenteditable='true'><b>x</b></div>"];
    for (const html of keep) {
      const target = el(html, html.includes("<b>") ? "b" : "*");
      expect(blocksTextSelection({ shiftKey: true, button: 0, target }), html).toBe(false);
    }
    const block = ["<input type='checkbox'>", "<input type='range'>", "<button>x</button>",
      "<div contenteditable='false'>x</div>", "<canvas></canvas>"];
    for (const html of block) {
      expect(blocksTextSelection({ shiftKey: true, button: 0, target: el(html) }), html).toBe(true);
    }
  });
});
