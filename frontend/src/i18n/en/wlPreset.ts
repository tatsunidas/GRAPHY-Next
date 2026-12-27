/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "wlPreset." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "wlPreset.title": "Edit W/L presets",
  "wlPreset.new": "New",
  "wlPreset.edit": "Edit",
  "wlPreset.delete": "Delete",
  "wlPreset.reset": "Reset to defaults",
  "wlPreset.name": "Name",
  "wlPreset.wl": "Window level (WL)",
  "wlPreset.ww": "Window width (WW)",
  "wlPreset.newTitle": "Add preset",
  "wlPreset.editTitle": "Edit preset",
  "wlPreset.empty": "No presets.",
  "wlPreset.nameRequired": "Please enter a name.",
  "wlPreset.invalidNum": "Enter a number for WL and a number ≥ 1 for WW.",
  "wlPreset.confirmDelete": "Delete the selected preset?",
  "wlPreset.confirmReset": "Reset all presets to defaults?",
};
export default dict;
