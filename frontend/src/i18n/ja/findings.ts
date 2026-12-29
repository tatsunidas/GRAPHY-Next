/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "findings." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "findings.err.bad-result": "所見を記録しませんでした。渡された形が正しくありません",
  "findings.err.label-out-of-range": "所見を記録しませんでした。宣言していない分類名があります",
  "findings.err.value-out-of-range": "所見を記録しませんでした。確率が 0〜1 の範囲にありません",
  "findings.err.point-outside": "所見を記録しませんでした。画像の外を指す位置があります",
  "findings.err.bad-box": "所見を記録しませんでした。箱の 2 隅の順が正しくありません",
  "findings.err.no-source-image": "所見を記録しませんでした。位置に対応する画像がありません",
  "findings.err.no-geometry": "所見を記録しませんでした。このシリーズには患者座標が無いため、位置を指定できません",
  "findings.err.unknown-image": "所見を記録しませんでした。指定された画像が、シリーズや位置と合いません",
  "findings.err.request-failed": "所見を記録できませんでした（{{detail}}）",
};

export default dict;
