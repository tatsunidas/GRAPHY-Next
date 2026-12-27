/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "tagview." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  // TagViewer（DICOM 属性ダンプ・Read only）
  "tagview.tree.title": "ツリー",
  "tagview.tree.prev": "前の {{count}} 枚",
  "tagview.tree.next": "次の {{count}} 枚",
  "tagview.discardEdit": "別の画像に移ります。編集中の内容は破棄されます。よろしいですか？",
  "tagview.title": "タグ表示（DICOM 属性）",
  "tagview.noImage": "表示中の画像がありません。先に一覧でシリーズを選択して画像を表示してください。",
  "tagview.search": "検索:",
  "tagview.search.placeholder": "タグ / 名称 / 値 を検索…",
  "tagview.matches": "{{count}} 件一致",
  "tagview.rowCount": "{{count}} 行",
  "tagview.col.tag": "タグ",
  "tagview.col.name": "名称",
  "tagview.col.vr": "VR",
  "tagview.col.value": "値",
};
export default dict;
