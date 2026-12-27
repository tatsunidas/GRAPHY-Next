/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "pluginCompute." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "pluginCompute.release.title": "Colab の {{accelerator}} ランタイムを解放しますか？",
  "pluginCompute.release.body": "計算機「{{endpoint}}」のランタイムを解放します（プラグイン「{{plugin}}」の窓を閉じました）。解放すると Colab の利用枠を使わなくなります。もう一度計算するときは、次の実行で自動的に確保し直します（数秒〜数十秒かかります）。",
  "pluginCompute.release.ok": "解放する",
  "pluginCompute.release.keep": "確保したままにする",
};
export default dict;
