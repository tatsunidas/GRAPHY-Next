/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "saveSc." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "saveSc.menu": "表示を DICOM（SC）として保存",
  "saveSc.title": "SC として保存",
  "saveSc.includeRoi": "ROI・計測を含める（{{n}} 件）",
  "saveSc.description": "シリーズ説明",
  "saveSc.paintNote": "塗りの ROI は画像の一部として写ります（写したくないときは ROI マネージャで隠してから開いてください）。",
  "saveSc.includeText": "四隅の文字を含める",
  "saveSc.includeOrient": "方位文字・スケールバーを含める",
  "saveSc.includeColorbar": "カラーバーを含める",
  "saveSc.textWarn": "患者情報などが画素として画像に残ります。匿名化では消えません。",
  "saveSc.requester": "外部の AI クライアント（{{client}}）の依頼です。内容を確かめて、よければ［保存］を押してください。",
  "saveSc.rendering": "画像を作っています…",
  "saveSc.dest.autoSend": "保存すると、同時に {{ae}} へも送られます（自動返送がオン）。",
  "saveSc.dest.web": "PACS に保存します。",
  "saveSc.dest.unknown": "送信の設定を確認できませんでした。保存と同時に外部へ送られる場合があります。",
  "saveSc.save": "保存",
  "saveSc.saving": "保存中…",
  "saveSc.done": "シリーズ #{{n}} に保存しました。",
  "saveSc.failed": "保存できませんでした: {{msg}}",
  "saveSc.roiFailed": "ROI を画像に重ねられませんでした。ROI を含めないで保存するか、閉じて開き直してください。",
  "saveSc.pickTile": "保存するタイルを（画像か見出しを）クリックして選んでください。",
  "saveSc.video": "動画は SC に保存できません。",
  "saveSc.captureFailed": "このタイルの画像を取り込めませんでした。",
};
export default dict;
