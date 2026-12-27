/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "pluginNifti." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "pluginNifti.title": "NIfTI の取り込み（プラグインからの依頼）",
  "pluginNifti.source": "元のファイル",
  "pluginNifti.patient": "患者",
  "pluginNifti.shape": "画像（列×行×枚数）",
  "pluginNifti.phases": "、{{n}} 時相（4D）",
  "pluginNifti.note": "プラグインが作った NIfTI を、DICOM にして保管庫へ取り込みます。画像の形は、本体がファイルのヘッダから読んだ値です。",
  "pluginNifti.geometrySynthesized": "このファイルには向きの情報がありません。本体が向きを合成して取り込むため、患者座標での位置・向きは保証されません。",
  "pluginNifti.ok": "取り込む",
};
export default dict;
