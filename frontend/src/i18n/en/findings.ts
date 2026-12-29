/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// Keys starting with "findings.". Keep the ja and en files of the same name in step.
const dict: Record<string, string> = {
  "findings.err.bad-result": "Findings were not recorded: the data passed in is malformed",
  "findings.err.label-out-of-range": "Findings were not recorded: a class name was not declared",
  "findings.err.value-out-of-range": "Findings were not recorded: a probability is outside 0 to 1",
  "findings.err.point-outside": "Findings were not recorded: a position is outside the images",
  "findings.err.bad-box": "Findings were not recorded: the two corners of a box are in the wrong order",
  "findings.err.no-source-image": "Findings were not recorded: no image matches a position",
  "findings.err.no-geometry": "Findings were not recorded: this series has no patient coordinates, so positions cannot be given",
  "findings.err.unknown-image": "Findings were not recorded: the named image does not match the series or the position",
  "findings.err.request-failed": "Findings could not be recorded ({{detail}})",
};

export default dict;
