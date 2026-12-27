/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "pluginMicroscopy." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "pluginMicroscopy.title": "顕微鏡画像の取り込み（プラグインからの依頼）",
  "pluginMicroscopy.source": "元のファイル",
  "pluginMicroscopy.patient": "患者",
  "pluginMicroscopy.channels": "チャネル（1 チャネル＝1 シリーズ）",
  "pluginMicroscopy.frames": "フレーム数（合計）",
  "pluginMicroscopy.note": "共焦点顕微鏡（CFM）の 32 ビットで保存します。DICOM 規格（8 ビットだけ）の外にあり、ほかの装置では受け付けられないことがあります。",
  "pluginMicroscopy.ok": "取り込む",
};
export default dict;
