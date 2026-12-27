/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "cfm." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "cfm.nonStandardConfirm": "The selection includes confocal microscopy (CFM) images. CFM created by GRAPHY-Next uses 32-bit pixels, which is outside the DICOM standard (8-bit only). The receiving system may reject or fail to display them. Continue?",
};
export default dict;
