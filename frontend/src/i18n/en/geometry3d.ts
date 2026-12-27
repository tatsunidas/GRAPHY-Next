/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "geometry3d." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "geometry3d.title": "3D geometry",
  "geometry3d.noContext": "Nothing to show. Press \"Open in 3D viewer\" from a 3D QCA result.",
  "geometry3d.empty": "Not enough centerline points.",
  "geometry3d.resetCamera": "Fit view",
  "geometry3d.caveatCt": "CT: diameters are measured from the mask geometry. They depend on how the mask was made (by the plugin), and vessels thinner than the voxel spacing cannot be measured. For research use.",
  "geometry3d.caveat": "This view has no volume (XA has none to build from). The shape is correct, but the orientation in patient coordinates is not recovered: view A is held fixed as the gauge, so its angle error remains as a pose error of the whole model.",
  "geometry3d.profile.title": "Diameter profile",
  "geometry3d.profile.segment": "Segment",
  "geometry3d.profile.min": "Minimum diameter {{d}} mm (arc length {{s}} mm)",
  "geometry3d.profile.at": "Arc length {{s}} mm: {{d}}",
  "geometry3d.profile.unmeasured": "not measured",
  "geometry3d.profile.none": "No measured points on this segment.",
  "geometry3d.profile.uncalibrated": "Diameters are not calibrated (not values in mm), so no profile is shown.",
  "geometry3d.profile.axisArc": "Arc length [mm]",
  "geometry3d.profile.axisDiameter": "Diameter [mm]",
};
export default dict;
