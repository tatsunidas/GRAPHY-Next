/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "common." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  // common
  "common.loading": "読み込み中…",
  "common.fetchError": "取得に失敗しました: {{error}}",
  "common.close": "閉じる",
  "common.noData": "データがありません",
  "common.search": "検索",
  "common.save": "保存",
  "common.saving": "保存中…",
  "common.cancel": "キャンセル",
  "common.edit": "編集",
  "common.delete": "削除",
  "common.standaloneOnlyFeature": "この機能はスタンドアロン版（デスクトップアプリ）専用です。PACSサーバの標準機能をご利用ください。",
  "common.volumeMemExceeded": "画像の読み込みがメモリ上限（{{budgetMb}} MB）を超えたため、ボリュームを構築できませんでした。表示するスライス数の少ないシリーズを選ぶか、環境設定＞ビューア＞ボリュームメモリで上限を引き上げてください。",
  "common.volumeMemWarn": "このシリーズのボリューム構築には約 {{needMb}} MB 必要で、現在の上限 {{budgetMb}} MB を超えています。動作が重くなったり異常終了することがあります。続行しますか？",
  "common.volumeMemCanceled": "メモリ量の確認でキャンセルされたため、表示を中止しました。",
  "common.mixedUnits": "画素値の単位がシリーズ内で混ざっているため、処理できません（{{units}}）。",

  // TagExtractor（タグ一括抽出）
  "common.add": "追加",
};
export default dict;
