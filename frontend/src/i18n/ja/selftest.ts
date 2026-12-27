/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "selftest." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  // 設定＞描画環境＞描画の自己診断（fw/self-test-design.md）
  "selftest.run": "診断を実行",
  "selftest.running": "実行中…",
  "selftest.gpu": "GPU",
  "selftest.unknown": "不明",
  "selftest.preview": "読み返した画像",
  "selftest.disclaimer": "この画面は動作確認です。臨床使用の適合を示すものではありません。合格は、この合成データをこの向き・この比率で描けたことだけを意味します。",
  "selftest.status.pass": "合格",
  "selftest.status.fail": "失敗",
  "selftest.status.pending": "未実施",
  "selftest.status.idle": "—",
  "selftest.row.render": "3D 描画",
  "selftest.row.orientation": "左右の向き",
  "selftest.row.spacing": "画素間隔の扱い",
  "selftest.row.distance": "距離の比",
  "selftest.row.hardware": "ハードウェア支援",
  "selftest.reason.needsWebgl2": "WebGL2 が必要（未実施）",
  "selftest.reason.drawn": "描けた",
  "selftest.reason.allBackground": "全画素が背景だった",
  "selftest.reason.needsRender": "3D 描画が必要（未実施）",
  "selftest.reason.noReadback": "描画結果を読み返せない（未実施）",
  "selftest.reason.renderError": "描画中にエラー",
  "selftest.reason.markerRight": "目印が画面の右に出た",
  "selftest.reason.markerLeft": "目印が画面の左に出た（左右が逆）",
  "selftest.reason.markerMissing": "目印が見つからない",
  "selftest.reason.extraBlobs": "想定外の像が写っている（目印を決められない）",
  "selftest.reason.aspectMatch": "縦横比が一致",
  "selftest.reason.aspectMismatch": "縦横比が一致しない",
  "selftest.reason.ratioMatch": "距離の比が一致",
  "selftest.reason.ratioMismatch": "距離の比が一致しない",
  "selftest.reason.tooSmall": "像が小さく精度不足（未実施）",
  "selftest.title": "描画の自己診断",
  "selftest.intro": "合成データを実際に 3D で描き、左右の向き・画素間隔・距離の比が正しいかを確かめます。押したときだけ実行し、結果は保存しません（上の「結果をコピー」に含まれます）。",
  "selftest.reason.hardwareYes": "GPU で描いている",
  "selftest.reason.softwareRender": "ソフトウェア描画（GPU を使っていない）",
  "selftest.reason.kindUnknown": "判定できない（未実施）",
};
export default dict;
