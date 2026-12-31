/* ROI の提案の実機検証用プローブ。判定は automator 側（src/spike/roiProposalCheck.ts）。 */
export async function activate(host) {
  const tile = () => host.getTargets()[0]?.tileId;
  window.__prop = {
    hasApi: typeof host.proposeRois === "function" && typeof host.withdrawRoiProposals === "function",
    /** 表示中のスライスの面の中心の LPS を、本体の createRoi で 1 点作って読み、消す。 */
    probe(px, py) {
      const r = host.createRoi(tile(), { tool: "PointROI", centerPx: [px, py] });
      if (r.ok) host.removeCreatedRoi(r.roiUid);
      return r;
    },
    propose: (rois) => host.proposeRois(tile(), rois),
    withdraw: (uids) => host.withdrawRoiProposals(uids),
    rois: () => host.getRois(tile()).map((r) => ({
      roiUid: r.roiUid, label: r.label, review: r.review, provenance: r.provenance,
      sliceIndex: r.sliceIndex, area: r.measurements.area ?? null, verticesLps: r.verticesLps ?? null,
    })),
  };
}
