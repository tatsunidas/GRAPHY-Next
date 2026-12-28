/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "share." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  // Recipient screen for a shared-study link
  "share.title": "Shared study",
  "share.notice": "For research and education only. Do not use for diagnosis or treatment decisions. This link expires.",
  "share.invalid": "This link is invalid or has expired. Please ask the sender for a new link.",
  "share.retry": "Retry",
  "share.backToSeries": "Series",
};
export default dict;
