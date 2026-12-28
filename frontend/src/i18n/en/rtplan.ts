/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
const dict: Record<string, string> = {
  "rtplan.failed": "Could not load the RT Plan.",
  "rtplan.none": "This series has no RT Plan.",
  "rtplan.absent": "not stated",
  "rtplan.summary": "Fractions {{fractions}} / Prescription {{dose}} / Beams {{beams}} / Total MU per fraction {{mu}}",
  "rtplan.col.number": "#",
  "rtplan.col.name": "Name",
  "rtplan.col.type": "Type",
  "rtplan.col.radiation": "Radiation",
  "rtplan.col.energy": "Energy",
  "rtplan.col.gantry": "Gantry",
  "rtplan.col.collimator": "Collimator",
  "rtplan.col.couch": "Couch",
  "rtplan.col.mu": "MU",
  "rtplan.col.controlPoints": "Control points",
  "rtplan.col.field": "Field (jaws)",
  "rtplan.col.cumulativeMu": "Cumulative MU",
};
export default dict;
