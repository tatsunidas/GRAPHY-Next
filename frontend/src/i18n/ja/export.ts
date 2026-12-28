/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "export." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  // Export（DICOM 交換メディア書き出し）
  "export.title": "エクスポート（DICOM 書き出し）",
  "export.noSelection": "先に一覧でスタディを選択してください。選択したスタディの患者が対象になります。",
  "export.opt.portable": "2D Viewer (portable) を同梱",
  "export.opt.portableHint": "DICOMDIR と README も付きます",
  "export.opt.zip": "ZIP にまとめる",
  "export.opt.keyOnly": "キー画像のみ（確定済み・下書き {{n}} 枚）",
  "export.opt.keyOnly.ko": "キーオブジェクトも含める",
  "export.opt.keyOnly.none": "チェックしたスタディに、キー画像（確定済み・下書き）がありません",
  "export.opt.keyOnly.note": "キー画像のみの間は、シリーズの選択は使いません（キー画像のあるスタディだけを書き出します）",
  "export.opt.keyOnly.skipped": "キー画像が無いスタディ {{n}} 件は書き出しません",
  "export.opt.keyOnly.frameNote": "特定フレームを指すキー画像は、インスタンス全体を書き出します（{{n}} 枚）",
  "export.empty": "書き出す画像がありません",
  "export.pickDest": "出力先のフォルダを選んでください。",
  "export.progress": "書き出し中 {{processed}} / {{total}} 件",
  "export.progressNoTotal": "書き出し中 {{processed}} 件",
  "export.cancel": "中止",
  "export.cancelling": "中止しています…（書きかけの出力は削除します）",
  "export.done": "エクスポートが完了しました: {{path}}",
  "export.skipped": "{{count}} 件は、ファイルが無いか読めないため書き出していません",
  "export.insideDbFolder": "アプリの DB フォルダ（保管庫）の中には書き出せません。別のフォルダを選んでください。",
  "export.cancelled": "中止しました。書きかけの出力は削除しました。",
  "export.failed": "エクスポートに失敗しました: {{error}}",
  "export.notify.title": "GRAPHY エクスポート",
  "export.targetCount": "対象: {{studies}} スタディ / {{count}} シリーズ",
  "export.patients": "{{patients}} 患者・{{studies}} スタディ",
  "export.noChecked": "対象のスタディがありません。一覧の左端のチェックボックスでエクスポートするスタディを選んでください（行を選択しただけでは対象になりません。一覧の全選択は表示中の頁の分だけです）。",
  "export.run": "エクスポート",
  "export.running": "書き出し中…",
};
export default dict;
