/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// Shift+左クリックはタイルの選択に使う。ブラウザの「Shift+クリックで、前の位置からここまで文字を選ぶ」は
// マウスを押した時点で起きるので、押した時点で止める（クリックの時点では間に合わない）。

/** 文字を打つ欄・選択欄。ここでは Shift+クリックの範囲選択や選択欄を開く動作を残す。 */
const KEEP_DEFAULT =
  "textarea, select, [contenteditable]:not([contenteditable='false']), " +
  "input:not([type='checkbox']):not([type='radio']):not([type='range']):not([type='button'])";

export function blocksTextSelection(e: { shiftKey: boolean; button: number; target: EventTarget | null }): boolean {
  if (!e.shiftKey || e.button !== 0) return false;
  const target = e.target as Partial<Element> | null;
  return !target?.closest?.(KEEP_DEFAULT);
}
