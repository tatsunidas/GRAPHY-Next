import { describe, expect, it, vi } from "vitest";

const ann = (uid: string, refId: string, tool = "GraphyPointROI") => ({ annotationUID: uid, metadata: { toolName: tool, referencedImageId: refId }, data: { handles: { points: [[1, 2, 3]] } } });
const anns = [ann("ok", "img-F"), ann("otherPatient", "img-F"), ann("otherFor", "img-G"), ann("notPoint", "img-F", "Length")];
const meta: Record<string, { patientKey: string; label: string }> = {
  ok: { patientKey: "P", label: "P1" },
  otherPatient: { patientKey: "Q", label: "P1" },
  otherFor: { patientKey: "P", label: "P2" },
  notPoint: { patientKey: "P", label: "L" },
};

vi.mock("@cornerstonejs/core", () => ({ eventTarget: new EventTarget(), metaData: { get: (_: string, id: string) => ({ frameOfReferenceUID: id.slice(4) }) } }));
vi.mock("@cornerstonejs/tools", () => ({ annotation: { state: { getAllAnnotations: () => anns }, visibility: { isAnnotationVisible: () => true } }, Enums: { Events: {} } }));
vi.mock("../viewer/pointRoiTool", () => ({ POINT_ROI_TOOL_NAME: "GraphyPointROI" }));
vi.mock("../viewer/roiMaskStore", () => ({ getRoiMaskMeta: (u: string) => meta[u], setRoiMaskMeta: vi.fn(), subscribeRoiMaskStore: () => () => {} }));
vi.mock("../viewer/roiDelete", () => ({ removeRois: vi.fn() }));
vi.mock("../viewer/roiSaveStore", () => ({ scheduleRoiSave: vi.fn() }));
vi.mock("../viewer/crossPoint", () => ({ jumpToWorld: vi.fn() }));
vi.mock("../viewer/sliceNavigationLock", () => ({ isSliceNavigationLocked: () => false }));
vi.mock("../viewer/viewerCommands", () => ({ queryViewerCommand: vi.fn(), runViewerCommand: vi.fn() }));

describe("listRefPoints", () => {
  it("同じ患者・同じ座標系の点の ROI だけを返す", async () => {
    const { listRefPoints } = await import("./pointHost");
    expect(listRefPoints({ patientKey: "P", forUid: "F" }).map((p) => p.uid)).toEqual(["ok"]);
    expect(listRefPoints({ patientKey: "Q", forUid: "F" }).map((p) => p.uid)).toEqual(["otherPatient"]);
    expect(listRefPoints({ patientKey: "P", forUid: "G" }).map((p) => p.uid)).toEqual(["otherFor"]);
    expect(listRefPoints({ patientKey: "P", forUid: "H" })).toEqual([]);
  });
});
