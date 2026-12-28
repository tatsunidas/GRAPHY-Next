import { describe, expect, it } from "vitest";
import { groupRtStructRois, type CollectedRtStructRoi } from "./rtstructExport";

const roi = (name: string, studyUid: string | undefined, forUid: string | undefined, series: string): CollectedRtStructRoi => ({
  number: 99,
  name,
  color: null,
  type: "ORGAN",
  studyUid,
  forUid,
  contours: [{ sopInstanceUid: `${series}.1`, points: [0, 0, 0, 1, 0, 0, 1, 1, 0], geometricType: "CLOSED_PLANAR", seriesInstanceUid: series }],
});

describe("groupRtStructRois（書き出しのファイル分け）", () => {
  it("同じスタディ・基準座標系は、シリーズが違っても 1 ファイル。番号は 1 から振る", () => {
    const { requests, skipped } = groupRtStructRois([roi("a", "S", "F", "CT"), roi("b", "S", "F", "MR")]);
    expect(skipped).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0].seriesInstanceUid).toBe("CT");
    expect(requests[0].rois.map((r) => [r.number, r.contours[0].seriesInstanceUid])).toEqual([[1, "CT"], [2, "MR"]]);
    expect(requests[0].rois[0]).not.toHaveProperty("forUid");
  });

  it("基準座標系かスタディが違えばファイルを分け、参照先の無い構造は数える", () => {
    const { requests, skipped } = groupRtStructRois([
      roi("a", "S", "F1", "CT"),
      roi("b", "S", "F2", "MR"),
      roi("c", "T", "F1", "PT"),
      roi("d", "S", undefined, "XA"),
    ]);
    expect(skipped).toBe(1);
    expect(requests.map((r) => [r.studyInstanceUid, r.frameOfReferenceUID, r.seriesInstanceUid, r.rois[0].number])).toEqual([
      ["S", "F1", "CT", 1],
      ["S", "F2", "MR", 1],
      ["T", "F1", "PT", 1],
    ]);
  });
});
