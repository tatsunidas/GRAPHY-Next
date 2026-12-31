/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// Keys starting with "maskPhase.". Keep the ja and en files of the same name aligned.
const dict: Record<string, string> = {
  "maskPhase.newScope": "Scope of new paint",
  "maskPhase.shared": "Shared by all phases",
  "maskPhase.each": "Per phase",
  "maskPhase.eachNow": "Per phase (now T{{n}}/{{total}})",
  "maskPhase.split": "Split by phase",
  "maskPhase.splitBody": "The current shape is copied to all {{total}} phases. You can then edit each phase separately.",
  "maskPhase.splitDo": "Split",
  "maskPhase.tooLarge": "Not enough memory to split this ROI by phase.",
  "maskPhase.byPosition": " Planes without phase information were placed on the displayed phase (T{{n}}).",
};
export default dict;
