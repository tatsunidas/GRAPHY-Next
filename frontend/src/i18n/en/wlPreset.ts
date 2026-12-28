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
  "wlPreset.invalidNum": "Enter a number for WL and a number greater than 0 for WW (leave both empty for a slot with no values).",
  "wlPreset.confirmDelete": "Delete the selected preset?",
  "wlPreset.confirmReset": "Reset all presets to defaults?",
  "wlPreset.modality": "Modality",
  "wlPreset.modality.all": "All",
  "wlPreset.filter": "Show modality",
  "wlPreset.filter.all": "Show all",
  "wlPreset.key": "Key",
  "wlPreset.key.none": "None",
  "wlPreset.unset": "Not set",
  "wlPreset.moveKey": "{{key}} is assigned to \"{{name}}\" ({{modality}}). Move it to this preset?",
  "wlPreset.ptHint": "Values of a PT preset are in the same unit as the on-screen W/L (SUV on SUV-calibrated images). Values of an \"All\" preset are modality values of the image.",
};
export default dict;
