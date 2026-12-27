/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "fusioncalc." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "fusioncalc.title": "Save the Fusion calculation as a new series",
  "fusioncalc.note": "The on-screen difference/multiply is a display blend. This creates a new series by calculating the pixel values (HU, SUV, etc.) directly. The original background and foreground series are not changed. Patient, study and frame of reference are inherited from the background.",
  "fusioncalc.bg": "Background",
  "fusioncalc.fg": "Foreground",
  "fusioncalc.reg": "Registration",
  "fusioncalc.reg.none": "none (coordinates matched as they are)",
  "fusioncalc.reg.auto": "automatic registration result",
  "fusioncalc.reg.manual": "manual adjustment",
  "fusioncalc.reg.both": "automatic registration + manual adjustment",
  "fusioncalc.op.diff": "Difference (foreground - background, signed)",
  "fusioncalc.op.absdiff": "Difference (|foreground - background|, absolute)",
  "fusioncalc.op.mult": "Multiply (foreground x background)",
  "fusioncalc.desc": "Series name",
  "fusioncalc.output": "Output: {{cols}}x{{rows}}x{{n}} (same grid as the background, about {{mb}} MB)",
  "fusioncalc.store.derived": "Stored as: the background's modality ({{modality}}) and unit ({{unit}}). 16-bit with Rescale set from the value range.",
  "fusioncalc.store.pm": "Stored as: Parametric Map (Modality=OT, 32-bit float). Unit: {{unit}}. The values cannot be read as a quantity of the original modality.",
  "fusioncalc.confirmMemory": "Background, foreground and result need about {{mb}} MB, over the limit ({{limit}} MB). Continue?",
  "fusioncalc.noOverlap": "The foreground and background do not overlap. Check the registration.",
  "fusioncalc.saved": "Saved a new series ({{n}} images, {{pct}}% overlapped by the foreground)",
};
export default dict;
