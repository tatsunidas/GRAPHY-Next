/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "cfm." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "cfm.nonStandardConfirm": "共焦点顕微鏡（CFM）の画像が含まれています。GRAPHY-Next が作った CFM は 32 ビットで、DICOM 規格（8 ビットだけ）の外にあります。相手の装置で受け付けられない・表示できないことがあります。続けますか？",
};
export default dict;
