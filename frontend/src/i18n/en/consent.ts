/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "consent." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "consent.title": "Terms of use",
  "consent.intro": "GRAPHY-Next is software for research and education. Please confirm the following before using it.",
  "consent.point1": "It is not a medical device.",
  "consent.point2": "Do not use it to decide diagnosis or treatment.",
  "consent.point3": "Analysis results, AI and plug-in outputs are not validated for diagnostic use.",
  "consent.point4": "You are responsible for the final judgement on any measurement or result.",
  "consent.hint": "You can read these terms again at any time from the Help menu.",
  "consent.accept": "Agree and continue",
  "consent.decline": "Decline",
  "consent.declined": "If you do not agree, please close this window.",
  "consent.saveFailed": "The agreement could not be recorded. Please try again.",
};
export default dict;
