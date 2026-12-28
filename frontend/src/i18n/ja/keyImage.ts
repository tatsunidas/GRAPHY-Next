/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "keyImage." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "keyImage.toggle": "キー画像に登録／解除（K）",
  "keyImage.next": "次のキー画像（]）",
  "keyImage.prev": "前のキー画像（[）",
  "keyImage.badge": "キー画像（レポートに登録済み）",
  "keyImage.addedAt": "キー画像に登録しました: {{series}} / インスタンス #{{number}}（{{n}} 件）",
  "keyImage.addedAtFrame": "キー画像に登録しました: {{series}} / インスタンス #{{number}}・フレーム {{frame}}（{{n}} 件）",
  "keyImage.removedAt": "キー画像から外しました: {{series}} / インスタンス #{{number}}（{{n}} 件）",
  "keyImage.removedAtFrame": "キー画像から外しました: {{series}} / インスタンス #{{number}}・フレーム {{frame}}（{{n}} 件）",
  "keyImage.finalOnly": "このスタディのレポートは確定済みのため、キー画像は変更しません。",
  "keyImage.failed": "キー画像を更新できませんでした: {{msg}}",
  "keyImage.unavailable": "この表示ではキー画像を扱えません（動画・断面・ThickSlab 中）。",
  "keyImage.none": "このスタディにキー画像はありません。",
  "keyImage.noNext": "これ以上、次のキー画像はありません。",
  "keyImage.pickTile": "キー画像を使うタイルを（画像か見出しを）クリックして選んでください。",
  "keyImage.movedSeries": "キー画像: シリーズ「{{name}}」へ移りました。",
  "keyImage.openTimeout": "次のシリーズを開くのに時間がかかっています。もう一度お試しください。",
  "keyImage.noPrev": "これ以上、前のキー画像はありません。",
};
export default dict;
