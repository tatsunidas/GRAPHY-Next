/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "common." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  // common
  "common.loading": "Loading…",
  "common.fetchError": "Failed to load: {{error}}",
  "common.close": "Close",
  "common.noData": "No data",
  "common.search": "Search",
  "common.save": "Save",
  "common.saving": "Saving…",
  "common.cancel": "Cancel",
  "common.edit": "Edit",
  "common.delete": "Delete",
  "common.standaloneOnlyFeature": "This feature is only available in the standalone (desktop) app. Please use your PACS server's standard functionality instead.",
  "common.volumeMemExceeded": "Could not build the volume: loading the images exceeded the memory limit ({{budgetMb}} MB). Choose a series with fewer slices, or raise the limit in Settings > Viewer > Volume memory.",
  "common.volumeMemWarn": "Building a volume for this series needs about {{needMb}} MB, which exceeds the current limit of {{budgetMb}} MB. The app may become slow or unstable. Continue anyway?",
  "common.volumeMemCanceled": "Canceled at the memory check, so nothing was displayed.",
  "common.mixedUnits": "The series mixes pixel value units, so this cannot be done ({{units}}).",

  // TagExtractor
  "common.add": "Add",
};
export default dict;
