/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "wheelDiag." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "wheelDiag.title": "ホイール診断（調整用・設定は変わりません）",
  "wheelDiag.intro": "マウスのホイールが実際に出す値を測ります。下の枠の上でホイールを回すと、1 回ごとの deltaY・deltaMode・間隔と、ビューアと同じ規則で数えたスライス数が出ます。ハイパースクロール（クリック感なし）付きとノッチ付きのマウスで、それぞれ 1 周分、または 10 ノッチ分を回し、「レポートをコピー」で結果を渡してください。何も保存せず、外へ送りません。",
  "wheelDiag.pad": "ここでホイールを回す",
  "wheelDiag.clear": "クリア",
  "wheelDiag.copy": "レポートをコピー",
  "wheelDiag.copied": "コピーしました",
  "wheelDiag.copyFailed": "コピーできませんでした。下の欄を選択してコピーしてください。",
  "wheelDiag.summary": "イベント {{count}} 件 / ビューアと同じ規則で送ったスライス {{slices}}",
  "wheelDiag.col.gap": "間隔 [ms]",
  "wheelDiag.col.step": "送ったスライス",
};
export default dict;
