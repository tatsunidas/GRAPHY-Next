/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "album." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "album.col.select": "選択",
  "album.err": "アルバムの操作に失敗しました: {{error}}",
  "album.bar.label": "アルバム",
  "album.bar.choose": "（アルバムを選ぶ）",
  "album.bar.manage": "管理…",
  "album.bar.showing": "アルバム「{{name}}」を表示中（{{count}} 件）",
  "album.bar.back": "検索条件に戻る",
  "album.add.selected": "選択 {{n}} 件",
  "album.add.placeholder": "アルバムに追加…",
  "album.add.new": "＋ 新規アルバム…",
  "album.add.result": "アルバム「{{name}}」に追加しました（追加 {{added}} 件・既に入っていた {{already}} 件）",
  "album.new.name": "新しいアルバムの名前",
  "album.new.create": "作成して追加",
  "album.remove.selected": "このアルバムから外す",
  "album.remove.note": "スタディ本体（画像・索引）は消えません",
  "album.remove.result": "アルバムから {{n}} 件外しました（スタディ本体は消えません）",
  "album.missing.title": "見つかりません（{{n}} 件）: スタディが削除された可能性があります",
  "album.missing.row": "見つかりません",
  "album.missing.remove": "外す",
  "album.missing.clear": "すべて外す（掃除）",
  "album.manage.title": "アルバムの管理",
  "album.manage.empty": "アルバムはまだありません",
  "album.manage.count": "{{n}} 件",
  "album.manage.rename": "名前を変更",
  "album.manage.delete": "削除",
  "album.manage.deleteConfirm": "「{{name}}」を削除します。アルバムだけが消え、スタディ（画像・索引）は消えません。",
  "album.manage.deleteYes": "削除する",
  "album.manage.newPlaceholder": "新しいアルバムの名前",
  "album.manage.create": "作成",
  "album.bar.batch": "特徴量を一括抽出…",
  "album.bar.batchNeedsAlbum": "アルバムを選ぶと使えます",
};
export default dict;
