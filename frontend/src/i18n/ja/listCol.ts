/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "listCol." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "listCol.button": "列",
  "listCol.title": "一覧の列",
  "listCol.search": "辞書から探す（キーワード・タグ）",
  "listCol.nested": "シーケンス・プライベートを指定…",
  "listCol.add": "追加",
  "listCol.empty": "足した列はありません。辞書から探して追加してください。",
  "listCol.heading": "見出し",
  "listCol.where": "出す表",
  "listCol.where.study": "スタディ一覧",
  "listCol.where.series": "シリーズ一覧",
  "listCol.where.both": "両方",
  "listCol.up": "上へ",
  "listCol.down": "下へ",
  "listCol.remove": "この列を消す",
  "listCol.note": "値は、表示中のスタディのシリーズの代表 1 枚から読みます（DICOM ファイルにも索引にも書きません）。足した列で並び替え・絞り込みはできません。",
  "listCol.noSort": "足した列は並び替えできません（値は表示中のページのぶんだけ読むため）",
  "listCol.absent": "このタグはありません",
  "listCol.notLocal": "ファイルがこの PC にありません（Drive にだけあります）。一覧を見ただけで取り寄せないため、値を読んでいません",
  "listCol.unreadable": "ファイルが無い、または読めません",
  "listCol.notReturned": "PACS から取得できません（PACS が返さない属性です）",
  "listCol.incomplete": "一部のシリーズは値を読めませんでした（読めたぶんだけ表示しています）",
};
export default dict;
