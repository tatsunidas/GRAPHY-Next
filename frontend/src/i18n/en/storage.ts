/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "storage." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "storage.unavailable.offline": "Cannot reach Drive, so images that are not on this computer cannot be opened. Check the connection",
  "storage.unavailable.needs-login": "Signing in to Google is required. Sign in under Drive in Settings",
  "storage.unavailable.drive-disabled": "The Drive connection is off, so images that are not on this computer cannot be retrieved",
  "storage.unavailable.md5-mismatch": "The content retrieved from Drive did not match. Try again",
  "storage.unavailable.no-checksum": "The content on Drive cannot be verified, so it was not retrieved",
  "storage.unavailable.not-on-drive": "The image was not found on Drive",
  "storage.unavailable.drive-error": "Could not retrieve from Drive. Try again in a moment",
  "storage.unavailable.unknown": "Could not retrieve the image from Drive",
};
export default dict;
