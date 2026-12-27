/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "pluginNet." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "pluginNet.import.title": "プラグインが取得したデータを保管庫に取り込みます",
  "pluginNet.import.plugin": "プラグイン",
  "pluginNet.import.label": "データ（プラグインによる表示）",
  "pluginNet.import.file": "取得したファイル",
  "pluginNet.import.note": "公開データとして取得した DICOM を、通常の取り込みと同じ方法で保管庫に入れます。中身（患者・検査の記載）はファイルのままです。利用の条件（ライセンス）は配布元の表示を確かめてください。",
  "pluginNet.import.ok": "取り込む",
  "pluginNet.import.notImportable": "取り込めるのは、取得が済んだ DICOM か ZIP だけです",
};
export default dict;
