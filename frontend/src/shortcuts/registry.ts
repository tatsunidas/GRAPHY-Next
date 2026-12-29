/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// キーボードショートカットの単一ソース。fw/keyboard-shortcuts.md と同期すること。
// combo: "Mod+," / "Mod+Shift+Z" / "Escape" / "?" / "ArrowUp" / "Space" / "W" など。
//   Mod = Win/Linux:Ctrl, macOS:Cmd。
// planned=true は将来配線（ハンドラ未登録でも一覧には表示）。
// 文脈依存（例: Esc はダイアログが開いていれば閉じ、ビューアでは表示リセット）は
//   有効な Window/Dialog 側で挙動を切り替える。

export type ShortcutGroup = "global" | "tools" | "navigation" | "display" | "system";

export interface ShortcutDef {
  id: string;
  combo: string;
  /** 説明の i18n キー。 */
  descriptionKey: string;
  group: ShortcutGroup;
  planned?: boolean;
  /**
   * 追加で受ける物理キー（`KeyboardEvent.code`）。**NumLock に依存しない**判定に使う。
   *
   * <p>テンキーは NumLock が入っていると `e.key` が `"8"`（ただの数字）になり、
   * 切っていると `"ArrowUp"` になる。`combo`（＝`e.key` 判定）だけだと
   * **NumLock の状態で効いたり効かなかったりする**ので、物理キーでも受ける。
   * 判定は {@link matchesShortcut}（修飾キー無しのときだけ一致）。
   */
  codes?: string[];
}

export const SHORTCUTS: ShortcutDef[] = [
  // --- グローバル（実装済み） ---
  { id: "open-settings", combo: "Mod+,", descriptionKey: "sc.openSettings", group: "global" },
  { id: "open-assistant", combo: "Mod+Shift+A", descriptionKey: "sc.openAssistant", group: "global" },
  { id: "open-db", combo: "Mod+Shift+D", descriptionKey: "sc.openDb", group: "global" },
  { id: "show-help", combo: "?", descriptionKey: "sc.showHelp", group: "global" },
  { id: "close-dialog", combo: "Escape", descriptionKey: "sc.closeDialog", group: "global" },

  // --- ツール（2D ビューア。C は 2D に十字線ツールが無いので予約のまま） ---
  { id: "tool-wl", combo: "W", descriptionKey: "sc.toolWl", group: "tools" },
  { id: "tool-pan", combo: "P", descriptionKey: "sc.toolPan", group: "tools" },
  { id: "tool-zoom", combo: "Z", descriptionKey: "sc.toolZoom", group: "tools" },
  { id: "tool-length", combo: "L", descriptionKey: "sc.toolLength", group: "tools" },
  { id: "tool-angle", combo: "A", descriptionKey: "sc.toolAngle", group: "tools" },
  { id: "tool-roi-rect", combo: "R", descriptionKey: "sc.toolRoiRect", group: "tools" },
  { id: "tool-roi-ellipse", combo: "E", descriptionKey: "sc.toolRoiEllipse", group: "tools" },
  { id: "tool-roi-range", combo: "S", descriptionKey: "sc.toolRoiRange", group: "tools" },
  { id: "tool-crosshairs", combo: "C", descriptionKey: "sc.toolCrosshairs", group: "tools", planned: true },

  { id: "brush-smaller", combo: "[", descriptionKey: "sc.brushSmaller", group: "tools" },
  { id: "brush-larger", combo: "]", descriptionKey: "sc.brushLarger", group: "tools" },

  // --- 画像ナビゲーション ---
  // テンキーの 2 / 8 も受ける（NumLock の状態に関係なく 1 打鍵 = 1 スライス）。
  { id: "nav-next-slice", combo: "ArrowDown", codes: ["Numpad2"], descriptionKey: "sc.navNextSlice", group: "navigation" },
  { id: "nav-prev-slice", combo: "ArrowUp", codes: ["Numpad8"], descriptionKey: "sc.navPrevSlice", group: "navigation" },
  { id: "nav-next-series", combo: "ArrowRight", descriptionKey: "sc.navNextSeries", group: "navigation", planned: true },
  { id: "nav-prev-series", combo: "ArrowLeft", descriptionKey: "sc.navPrevSeries", group: "navigation", planned: true },
  { id: "nav-cine", combo: "Space", descriptionKey: "sc.navCine", group: "navigation" },
  { id: "nav-first", combo: "Home", descriptionKey: "sc.navFirst", group: "navigation" },
  { id: "nav-last", combo: "End", descriptionKey: "sc.navLast", group: "navigation" },

  // --- 表示調整・リセット ---
  { id: "disp-reset", combo: "Escape", descriptionKey: "sc.dispReset", group: "display", planned: true },
  { id: "disp-invert", combo: "I", descriptionKey: "sc.dispInvert", group: "display" },
  { id: "disp-overlay", combo: "O", descriptionKey: "sc.dispOverlay", group: "display" },
  { id: "disp-fullscreen", combo: "F", descriptionKey: "sc.dispFullscreen", group: "display" },

  // --- DSA のピクセルシフト（`fw/angio-design.md` §6.4 / §6.7） ---
  // 🔴 **`Alt` を付けるのは、素の矢印が既にスライス送りだから**（`nav-next-slice` /
  //    `nav-prev-slice`）。DSA の表示中だけ意味を変える手もあるが、**同じキーが文脈で
  //    別の事をするのは、押した人には見分けが付かない**（送ったつもりがマスクを動かしていた、
  //    が起こる）。別のキーにして、効かない場面では何も起きないほうが安全である。
  // ⚠️ 効くのは **DSA 表示中だけ**。適用範囲（全部 / 以降 / このフレームだけ）は画面の 3 択に従う。
  { id: "dsa-shift-left", combo: "Alt+ArrowLeft", descriptionKey: "sc.dsaShiftLeft", group: "display" },
  { id: "dsa-shift-right", combo: "Alt+ArrowRight", descriptionKey: "sc.dsaShiftRight", group: "display" },
  { id: "dsa-shift-up", combo: "Alt+ArrowUp", descriptionKey: "sc.dsaShiftUp", group: "display" },
  { id: "dsa-shift-down", combo: "Alt+ArrowDown", descriptionKey: "sc.dsaShiftDown", group: "display" },
  { id: "dsa-shift-fine", combo: "Alt+Shift+ArrowLeft", descriptionKey: "sc.dsaShiftFine", group: "display" },

  // --- 汎用・システム（Redo は Win:Ctrl+Y / Mac:Cmd+Shift+Z） ---
  { id: "sys-undo", combo: "Mod+Z", descriptionKey: "sc.sysUndo", group: "system" },
  { id: "sys-redo", combo: "Mod+Shift+Z", descriptionKey: "sc.sysRedo", group: "system" },
  { id: "sys-delete", combo: "Delete", descriptionKey: "sc.sysDelete", group: "system" },
  // ROI の複製（同じ形の ROI をもう 1 つ置く）。貼り付け先は**現在表示中のスライス**。
  { id: "roi-copy", combo: "Mod+C", descriptionKey: "sc.roiCopy", group: "system" },
  { id: "roi-paste", combo: "Mod+V", descriptionKey: "sc.roiPaste", group: "system" },
  // ROI の選択を外す。選択中の ROI は内側のドラッグで移動になるので、その内側に別の ROI を描く前に使う。
  { id: "roi-deselect", combo: "Escape", descriptionKey: "sc.roiDeselect", group: "system" },
  // ROI の複数選択（画像上・ROI マネージャの行）。マウス操作なのでキー入力では一致しない（ヘルプ表示用）。
  // キー画像（レポートのキー画像）の登録・解除と、表示中のシリーズ内の前後への移動。
  { id: "keyimage-toggle", combo: "K", descriptionKey: "sc.keyImageToggle", group: "navigation" },
  { id: "keyimage-next", combo: "]", descriptionKey: "sc.keyImageNext", group: "navigation" },
  { id: "keyimage-prev", combo: "[", descriptionKey: "sc.keyImagePrev", group: "navigation" },
  { id: "roi-multi-select", combo: "Mod+Click", descriptionKey: "sc.roiMultiSelect", group: "system" },
];

/**
 * その要素が**文字を打ち込む場所**か。ショートカットを譲るかどうかの判定。
 *
 * <p>🔴 **`tagName === "INPUT"` で一律に譲らないこと。** スライダー（`type="range"`）も
 * チェックボックスも INPUT で、しかも**操作すると focus が残る**。実機で踏んだ:
 * スライススライダーでスライスを送った直後の `Mod+V` が、**何の反応も無いまま**捨てられていた
 * ——押していないのかコピーできていないのか、利用者には区別が付かない。
 * 文字入力でない INPUT にクリップボード操作の意味は無いので、譲る相手は文字入力だけにする。
 */
const TEXT_INPUT_TYPES = new Set([
  "text", "search", "url", "tel", "email", "password", "number",
  "date", "time", "datetime-local", "month", "week",
]);

export function isTextEntryTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.tagName !== "string") return false;
  if (el.isContentEditable) return true;
  if (el.tagName === "TEXTAREA" || el.tagName === "SELECT") return true;
  if (el.tagName !== "INPUT") return false;
  const type = ((el as HTMLInputElement).type || "text").toLowerCase();
  return TEXT_INPUT_TYPES.has(type);
}

const IS_MAC = typeof navigator !== "undefined" && /mac/i.test(navigator.platform);

/** combo を OS に応じた表示文字列に（Mod→Ctrl/⌘）。 */
export function displayCombo(combo: string): string {
  const SYM: Record<string, string> = {
    Mod: IS_MAC ? "⌘" : "Ctrl",
    Shift: IS_MAC ? "⇧" : "Shift",
    ArrowUp: "↑",
    ArrowDown: "↓",
    ArrowLeft: "←",
    ArrowRight: "→",
    Space: "Space",
    Escape: "Esc",
  };
  return combo
    .split("+")
    .map((p) => SYM[p] ?? p)
    .join(IS_MAC ? "" : " + ");
}

/** keydown イベントが combo に一致するか。 */
export function matchesCombo(combo: string, e: KeyboardEvent): boolean {
  const parts = combo.split("+");
  const wantMod = parts.includes("Mod");
  const wantShift = parts.includes("Shift");
  const wantAlt = parts.includes("Alt");
  const key = parts[parts.length - 1];

  const mod = IS_MAC ? e.metaKey : e.ctrlKey;
  if (wantMod !== mod) return false;
  if (wantShift !== e.shiftKey) return false;
  // Alt も一致を見る。見ないと Alt+↑（DSA のシフト）が素の ↑（スライス送り）に先に一致する。
  if (wantAlt !== e.altKey) return false;
  // Mod 不要なのに Ctrl/Cmd が押されていたら不一致（Ctrl+R リロード等の誤爆防止）
  if (!wantMod && (IS_MAC ? e.metaKey : e.ctrlKey)) return false;

  const eventKey = key === "Space" ? " " : key;
  return e.key === eventKey || e.key.toLowerCase() === eventKey.toLowerCase();
}

/** `e.code`（物理キー）の表示名。テンキーは環境で刻印が違うので "Num" を前置する。 */
const CODE_SYM: Record<string, string> = {
  Numpad0: "Num 0",
  Numpad1: "Num 1",
  Numpad2: "Num 2",
  Numpad3: "Num 3",
  Numpad4: "Num 4",
  Numpad5: "Num 5",
  Numpad6: "Num 6",
  Numpad7: "Num 7",
  Numpad8: "Num 8",
  Numpad9: "Num 9",
};

/** 一覧に出す表示文字列（別キーがあれば " / " で併記）。 */
export function displayShortcut(def: ShortcutDef): string {
  const main = displayCombo(def.combo);
  if (!def.codes?.length) return main;
  return [main, ...def.codes.map((c) => CODE_SYM[c] ?? c)].join(" / ");
}

/**
 * ショートカット定義（id）に一致するか。`combo`（`e.key`）に加えて
 * `codes`（`e.code`＝物理キー）でも受ける。
 *
 * <p>🔴 `codes` は**修飾キーが 1 つも押されていないときだけ**一致させる。
 * 物理キーは配列に依らず素通ししてしまうので、`Ctrl+Numpad8` のような組み合わせを
 * 拾うと他の割り当てと衝突する。
 */
export function matchesShortcut(id: string, e: KeyboardEvent): boolean {
  const def = SHORTCUTS.find((s) => s.id === id);
  if (!def) return false;
  if (matchesCombo(def.combo, e)) return true;
  if (!def.codes?.length) return false;
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
  return def.codes.includes(e.code);
}
