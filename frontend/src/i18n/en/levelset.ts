/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "levelset." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "levelset.title": "Level Sets (Fast Marching)",
  "levelset.seed": "Seed (control point)",
  "levelset.seedValue": "Signal value",
  "levelset.greyValueThreshold": "Grey value threshold",
  "levelset.distanceThreshold": "Distance threshold (max travel distance, px)",
  "levelset.status": "Status",
  "levelset.statusRunning": "Computing…",
  "levelset.statusError": "Error",
  "levelset.statusNoInit": "No initial contour",
  "levelset.commit": "Apply",
  "levelset.cancel": "Cancel",
  "levelset.useFastMarching": "Use Fast Marching",
  "levelset.useLevelSets": "Use Level Sets",
  "levelset.method": "Method",
  "levelset.methodActiveContours": "Active Contours",
  "levelset.methodGAC": "Geodesic Active Contours",
  "levelset.notAllUsed": "(Not all parameters used in all methods)",
  "levelset.advection": "Advection",
  "levelset.propagation": "Propagation",
  "levelset.gacOnly": "(GAC only)",
  "levelset.acOnly": "(Active Contours only)",
  "levelset.edgeSigma": "Edge Sigma (custom addition)",
  "levelset.curvature": "Curvature",
  "levelset.grayscaleTolerance": "Grayscale tolerance",
  "levelset.convergence": "Convergence",
  "levelset.narrowBand": "Narrow band (px, custom addition)",
  "levelset.regionExpandsTo": "Region expands to",
  "levelset.expandOutside": "outside",
  "levelset.expandInside": "inside",
  "levelset.iterations": "Iterations",
};
export default dict;
