/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "pluginVideo." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "pluginVideo.derived.title": "プラグインが派生シリーズを保管庫に保存します",
  "pluginVideo.derived.series": "シリーズの説明",
  "pluginVideo.derived.frames": "元の動画から採ったフレーム数",
  "pluginVideo.derived.ok": "保存する",
  "pluginVideo.derived.note": "元の動画と同じ患者・検査に、派生（DERIVED）のシリーズとして保存します。[Plugin] の接頭辞とプラグイン名・版、元の動画とフレームへの参照が記録されます。",
  "pluginVideo.batch.title": "プラグインがバッチ処理で保管庫に書き込みます",
  "pluginVideo.batch.importVideos": "取り込む動画",
  "pluginVideo.batch.importDicom": "取り込む DICOM ファイル",
  "pluginVideo.batch.derived": "保存する派生シリーズ（要約）",
  "pluginVideo.batch.ok": "バッチを始める",
  "pluginVideo.batch.note": "この確認は 1 回だけです。バッチの間、上の範囲で取り込み・保存を続けます（それ以外は書きません）。書くシリーズには [Plugin] の接頭辞とプラグイン名・版が記録されます。",
  "pluginVideo.consent.title": "プラグインが動画を保管庫に取り込みます",
  "pluginVideo.consent.plugin": "プラグイン",
  "pluginVideo.consent.patient": "患者",
  "pluginVideo.consent.patientExisting": "既存の患者 {{id}}（{{name}}）",
  "pluginVideo.consent.patientNew": "新しい患者 {{id}}（{{name}}）",
  "pluginVideo.consent.modality": "形式",
  "pluginVideo.consent.modalityUS": "US Multi-frame（超音波の動画）として取り込む",
  "pluginVideo.consent.modalityVideo": "Video Photographic として取り込む",
  "pluginVideo.consent.files": "動画 {{n}} 本",
  "pluginVideo.consent.frameValues": "あわせて書く SR",
  "pluginVideo.consent.ok": "取り込む",
  "pluginVideo.consent.provenance": "取り込んだシリーズには [Plugin] の接頭辞と、プラグイン名・版が記録されます。同じ動画は重複して取り込まれません。",
  "pluginVideo.consent.patientPerFile": "動画ごとに指定（下の表）",
  "pluginVideo.consent.colFile": "ファイル",
  "pluginVideo.consent.colSeries": "シリーズの説明",
};
export default dict;
