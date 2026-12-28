/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "pluginCompute." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "pluginCompute.release.title": "Release the Colab {{accelerator}} runtime?",
  "pluginCompute.release.body": "The runtime of \"{{endpoint}}\" will be released (the window of the plugin \"{{plugin}}\" was closed). Releasing stops using your Colab quota. If you compute again, the next run allocates a runtime automatically (takes a few seconds to tens of seconds).",
  "pluginCompute.release.ok": "Release",
  "pluginCompute.release.keep": "Keep it",
};
export default dict;
