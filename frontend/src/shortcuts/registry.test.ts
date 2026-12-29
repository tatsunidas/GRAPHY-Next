/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import { displayShortcut, matchesShortcut, SHORTCUTS } from "./registry";

/**
 * vitest の環境は "node" なので本物の KeyboardEvent は作れない。
 * 判定が読むフィールドだけを持つ最小の偽イベントを渡す（実装の依存先を固定する意味もある）。
 */
function key(init: { key?: string; code?: string; shift?: boolean; ctrl?: boolean; alt?: boolean; meta?: boolean }): KeyboardEvent {
  return {
    key: init.key ?? "",
    code: init.code ?? "",
    shiftKey: init.shift ?? false,
    ctrlKey: init.ctrl ?? false,
    altKey: init.alt ?? false,
    metaKey: init.meta ?? false,
  } as KeyboardEvent;
}

describe("matchesShortcut — スライス送り", () => {
  it("矢印キーで一致する（NumLock を切ったテンキーもここに来る）", () => {
    expect(matchesShortcut("nav-prev-slice", key({ key: "ArrowUp", code: "Numpad8" }))).toBe(true);
    expect(matchesShortcut("nav-next-slice", key({ key: "ArrowDown", code: "Numpad2" }))).toBe(true);
  });

  it("🔴 NumLock ON のテンキー（key は数字）でも物理キーで一致する", () => {
    // これが無いと、NumLock の状態でテンキーが効いたり効かなかったりする。
    expect(matchesShortcut("nav-prev-slice", key({ key: "8", code: "Numpad8" }))).toBe(true);
    expect(matchesShortcut("nav-next-slice", key({ key: "2", code: "Numpad2" }))).toBe(true);
  });

  it("上下を取り違えない", () => {
    expect(matchesShortcut("nav-prev-slice", key({ key: "2", code: "Numpad2" }))).toBe(false);
    expect(matchesShortcut("nav-next-slice", key({ key: "8", code: "Numpad8" }))).toBe(false);
  });

  it("最上段の数字キー（テンキーでない 8）は送らない", () => {
    expect(matchesShortcut("nav-prev-slice", key({ key: "8", code: "Digit8" }))).toBe(false);
  });

  it("修飾キーが付いた物理キーは受けない（他の割り当てと衝突させない）", () => {
    expect(matchesShortcut("nav-prev-slice", key({ key: "8", code: "Numpad8", ctrl: true }))).toBe(false);
    expect(matchesShortcut("nav-prev-slice", key({ key: "8", code: "Numpad8", shift: true }))).toBe(false);
    expect(matchesShortcut("nav-prev-slice", key({ key: "8", code: "Numpad8", alt: true }))).toBe(false);
  });

  it("未知の id は常に false", () => {
    expect(matchesShortcut("no-such-shortcut", key({ key: "ArrowUp" }))).toBe(false);
  });
});

describe("displayShortcut", () => {
  it("別キーがあれば併記する", () => {
    const prev = SHORTCUTS.find((s) => s.id === "nav-prev-slice")!;
    expect(displayShortcut(prev)).toBe("↑ / Num 8");
  });

  it("別キーが無ければ主キーだけ", () => {
    const home = SHORTCUTS.find((s) => s.id === "nav-first")!;
    expect(displayShortcut(home)).toBe("Home");
  });
});

describe("matchesShortcut — Alt の扱い", () => {
  it("🔴 Alt+↑ はスライス送りではなく DSA のシフトに一致する", () => {
    expect(matchesShortcut("nav-prev-slice", key({ key: "ArrowUp", alt: true }))).toBe(false);
    expect(matchesShortcut("nav-next-slice", key({ key: "ArrowDown", alt: true }))).toBe(false);
    expect(matchesShortcut("dsa-shift-up", key({ key: "ArrowUp", alt: true }))).toBe(true);
    expect(matchesShortcut("dsa-shift-down", key({ key: "ArrowDown", alt: true }))).toBe(true);
    expect(matchesShortcut("nav-prev-slice", key({ key: "ArrowUp" }))).toBe(true);
  });

  it("ツールの切り替えキーは素の文字だけで一致する（Alt・Ctrl 付きでは一致しない）", () => {
    expect(matchesShortcut("tool-wl", key({ key: "w" }))).toBe(true);
    expect(matchesShortcut("tool-wl", key({ key: "w", alt: true }))).toBe(false);
    expect(matchesShortcut("tool-roi-rect", key({ key: "r", ctrl: true }))).toBe(false);
    expect(matchesShortcut("disp-fullscreen", key({ key: "f" }))).toBe(true);
  });

  it("Ctrl+Z は従来どおり元に戻す", () => {
    expect(matchesShortcut("sys-undo", key({ key: "z", ctrl: true }))).toBe(true);
    expect(matchesShortcut("tool-zoom", key({ key: "z", ctrl: true }))).toBe(false);
  });
});

describe("matchesShortcut — キー画像", () => {
  it("K・]・[ で一致し、修飾キー付き・別のキーでは一致しない（負例）", () => {
    expect(matchesShortcut("keyimage-toggle", key({ key: "k", code: "KeyK" }))).toBe(true);
    expect(matchesShortcut("keyimage-next", key({ key: "]", code: "BracketRight" }))).toBe(true);
    expect(matchesShortcut("keyimage-prev", key({ key: "[", code: "BracketLeft" }))).toBe(true);
    expect(matchesShortcut("keyimage-toggle", key({ key: "k", code: "KeyK", ctrl: true }))).toBe(false);
    expect(matchesShortcut("keyimage-next", key({ key: "[", code: "BracketLeft" }))).toBe(false);
  });
  it("既存のショートカットと衝突しない（同じ修飾の同じキーが無い）", () => {
    const ids = ["keyimage-toggle", "keyimage-next", "keyimage-prev"];
    const mine = SHORTCUTS.filter((s) => ids.includes(s.id));
    for (const m of mine) {
      // [ ] は、ブラシ・消しゴムの使用中だけ直径に使う（画面側で先に判定する）。
      const clash = SHORTCUTS.filter((s) => s.id !== m.id && !s.id.startsWith("brush-") && s.combo.toLowerCase() === m.combo.toLowerCase());
      expect(clash.map((c) => c.id)).toEqual([]);
    }
  });
});
