/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "tagext." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "tagext.title": "タグ抽出（TagExtractor）",
  "tagext.scope.searchList": "対象: 現在の検索リスト全体（シリーズ単位・代表1枚）",
  "tagext.dict.search": "タグ辞書を検索（キーワード / 0010,0010 / 00100010）",
  "tagext.addNested": "ネスト追加…",
  "tagext.private.label": "Private:",
  "tagext.private.name": "名称（任意）",
  "tagext.private.creator": "Private Creator（任意）",
  "tagext.presets": "プリセット",
  "tagext.selected": "選択中のタグ（{{n}}）",
  "tagext.selected.empty": "タグ未選択。辞書から追加、またはネスト追加/Private 入力してください。",
  "tagext.saveList": "タグリストを保存（.properties）",
  "tagext.loadList": "タグリストを読込",
  "tagext.notRun": "「抽出」を実行するとここに結果が表示されます。",
  "tagext.run": "抽出",
  "tagext.running": "抽出中…",
  "tagext.saveCsv": "CSV 保存",
  "tagext.result": "{{rows}} 行（{{studies}} スタディ）",
  "tagext.loaded": "{{count}} 件のタグを読み込みました",
  "tagext.errors": "エラー {{n}} 件",
  "tagext.err.dict": "タグ辞書の取得に失敗しました。",
  "tagext.err.badTag": "タグ番号が不正です（8 桁の16進が必要）: {{tag}}",
  "tagext.err.noSearch": "先に MainScreen で検索してください（検索リストが対象です）。",
  "tagext.err.noStudies": "検索リストにスタディがありません。",
  "tagext.err.noTags": "抽出するタグを 1 つ以上選択してください。",
  "tagext.nested.title": "シーケンスタグのパス編集",
  "tagext.nested.help": "辞書から選ぶか Private を手入力してセグメントを積み、並べ替えます。中間はSQ・末尾は非SQ。",
  "tagext.nested.path": "構築中のパス",
  "tagext.nested.empty": "（セグメント未追加）",
  "tagext.nested.add": "このパスを追加",
  "tagext.err.empty": "セグメントがありません。",
  "tagext.err.midNotSq": "中間セグメントはシーケンス(SQ)である必要があります: {{tag}}",
  "tagext.err.endIsSq": "末尾は SQ ではなく抽出可能な値である必要があります: {{tag}}",
};
export default dict;
