/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "mobile." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  // モバイル UI（fw/mobile-ui-design.md）。web モード専用の単画面シェル。
  "mobile.switchToMobile": "モバイル UI に切り替え",
  "mobile.toDesktop": "デスクトップ UI",
  "mobile.back": "戻る",
  "mobile.title.studies": "検査",
  "mobile.title.series": "シリーズ",
  "mobile.title.viewer": "ビューア",
  "mobile.title.report": "レポート",
  "mobile.resetAll": "リセット",
  "mobile.offline": "オフライン",
  "mobile.offlineNoServer": "サーバーに繋がっていません。接続が戻ると検査一覧を表示します。",
  "mobile.updateReady": "新しい版があります。タップして再読み込み",
  "mobile.fuse": "重ねる",
  "mobile.report.attach": "レポートに添付",
  "mobile.report.attachHint": "ビューアの「レポートに添付」で、いま見ている画像を追加できます。",
  "mobile.report.edit": "編集",
  "mobile.report.preview": "プレビュー",
  "mobile.report.saved": "保存しました。",
  "mobile.report.finalized": "確定しました（DICOM-SR を生成しました）。",
  "mobile.search.placeholder": "患者 ID または氏名",
  "mobile.range.today": "今日",
  "mobile.range.week": "1 週間",
  "mobile.range.month": "1 か月",
  "mobile.range.year": "1 年",
  "mobile.range.all": "全期間",
  "mobile.underConstruction": "この画面は準備中です。中身は順次追加されます。今すぐ操作するには、右上からデスクトップ UI に切り替えてください。",
  "mobile.webOnly": "モバイル UI はブラウザ（web モード）向けです。デスクトップアプリではデスクトップ UI をお使いください。",
};
export default dict;
