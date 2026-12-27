/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "restartNotice." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "restartNotice.message": "Local AE settings changed. Restart the app for the SCP listener to use the new settings.",
  "restartNotice.messagePlugin": "Plugins changed. Restart the app for the change to take effect.",
  "restartNotice.restart": "Restart now",
  "restartNotice.restarting": "Restarting…",
  "restartNotice.manual": "Please restart the app manually.",
};
export default dict;
