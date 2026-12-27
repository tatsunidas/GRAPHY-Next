/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "nondicom." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  // NonDicomImporter（非DICOM取込）
  "nondicom.title": "非DICOM取込（PDF / 画像 / 動画 / NIfTI / Raw）",
  "nondicom.standaloneOnly": "この機能はデスクトップ版（standalone）でのみ使用できます。",
  "nondicom.target": "取込先",
  "nondicom.target.existing": "選択中のスタディに追加: {{name}} / {{desc}}",
  "nondicom.target.new": "新規スタディとして取込",
  "nondicom.patient": "患者・スタディ情報",
  "nondicom.series": "シリーズ",
  "nondicom.files": "ファイル",
  "nondicom.pickFiles": "ファイルを選択…",
  "nondicom.pathUnavailable": "ファイルパスを取得できませんでした（デスクトップ版で実行してください）。",
  "nondicom.mixed": "一般画像・PDF・動画が混在しています。種類ごとに分けて取り込んでください。",
  "nondicom.supported": "対応: PDF / 画像(png,jpg,bmp,gif,tif) / 動画(MP4 は直接、AVI 等は ffmpeg が必要) / NIfTI(.nii, .nii.gz) / ANALYZE(.hdr+.img) / Raw（「Raw ファイルを選ぶ」から）。",
  "nondicom.video.needsFfmpeg": "動画です。再生は 2D Viewer で今後対応します。",
  "nondicom.noFiles": "ファイルが未選択です。",
  "nondicom.unsupported": "未対応",
  "nondicom.video.soon": "動画は将来対応",
  "nondicom.run": "取込",
  "nondicom.running": "取込中…",
  "nondicom.result": "取込結果",
  "nondicom.result.summary": "取込 {{imported}} / スキップ {{skipped}} / 失敗 {{failed}}",
};
export default dict;
