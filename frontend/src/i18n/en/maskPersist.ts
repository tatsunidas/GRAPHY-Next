/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "maskPersist." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "maskPersist.saveFailed": "Could not save the painted ROI. It may be lost on reload.",
  "maskPersist.tooLarge": "The painted ROI is too large to save (over 64 MB compressed). It will be lost on reload.",
  "maskPersist.restorePartial": "{{n}} saved painted ROI(s) could not be fully restored (image size or orientation differs from when they were saved, or they could not be read).",
  "maskPersist.otherPhase": "{{n}} saved painted ROI(s) were painted on another phase or channel. They appear when you show that phase or channel.",
};
export default dict;
