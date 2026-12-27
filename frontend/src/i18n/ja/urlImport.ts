/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "urlImport." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "urlImport.action": "URL から取り込む…",
  "urlImport.title": "URL から取り込む",
  "urlImport.help": "http / https の URL。DICOM はそのまま取り込みます。NIfTI・画像・PDF・動画は非DICOM取込の画面で続けます。ZIP は取り込めません。",
  "urlImport.start": "取り込む",
  "urlImport.cancel": "中止",
  "urlImport.state.QUEUED": "待機中",
  "urlImport.state.DOWNLOADING": "受信中",
  "urlImport.state.IMPORTING": "取り込み中",
  "urlImport.state.DONE": "完了",
  "urlImport.state.FAILED": "失敗",
  "urlImport.state.CANCELLED": "中止しました",
};
export default dict;
