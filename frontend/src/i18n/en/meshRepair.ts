/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "meshRepair." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "meshRepair.title": "Mesh repair / validation",
  "meshRepair.validate": "Validate",
  "meshRepair.repair": "Repair → new mesh",
  "meshRepair.tolerance": "Weld tol",
  "meshRepair.points": "Vertices",
  "meshRepair.triangles": "Triangles",
  "meshRepair.weldable": "Weldable vertices",
  "meshRepair.dupVerts": "Coincident vertex groups",
  "meshRepair.degenerate": "Degenerate triangles",
  "meshRepair.zeroArea": "Zero-area triangles (kept to avoid holes)",
  "meshRepair.dupTris": "Duplicate triangles",
  "meshRepair.boundary": "Boundary edges (holes)",
  "meshRepair.nonManifold": "Non-manifold edges",
  "meshRepair.unref": "Unreferenced vertices",
  "meshRepair.closed": "Closed surface",
  "meshRepair.manifold": "Manifold",
  "meshRepair.yes": "Yes",
  "meshRepair.no": "No",
  "meshRepair.repaired": "Repaired: removed {{v}} vertices, {{tri}} triangles (added as new mesh)",
  "meshRepair.repairFailed": "Repair failed",
  "meshRepair.noMesh": "No mesh selected",
  "meshRepair.working": "Working…",
  "meshRepair.error": "Error",
};
export default dict;
