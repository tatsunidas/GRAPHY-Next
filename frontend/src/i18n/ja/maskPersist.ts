/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "maskPersist." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "maskPersist.saveFailed": "塗り ROI を保存できませんでした。再読み込みすると失われる可能性があります。",
  "maskPersist.tooLarge": "塗り ROI が大きすぎて保存できませんでした（圧縮後 64 MB 超）。再読み込みすると失われます。",
  "maskPersist.restorePartial": "保存済みの塗り ROI のうち {{n}} 件は、一部または全部を復元できませんでした（画像の大きさや向きが保存時と合わない、または読み込めませんでした）。",
  "maskPersist.otherPhase": "保存済みの塗り ROI のうち {{n}} 件は、別の時相またはチャンネルの画像に塗ったものです。その時相・チャンネルを表示すると出ます。",
};
export default dict;
