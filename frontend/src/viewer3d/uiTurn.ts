/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 重い同期処理のあいだで、画面に制御を返す（進捗の表示を描かせる）。
// 窓が隠れていると requestAnimationFrame は止まるので、時間切れでも戻る。
export function uiTurn(timeoutMs = 50): Promise<void> {
  return new Promise<void>((resolve) => {
    let done = false;
    const fin = () => {
      if (done) return;
      done = true;
      resolve();
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => fin());
    setTimeout(fin, timeoutMs);
  });
}
