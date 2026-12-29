import { describe, expect, it } from "vitest";
import { planDelete, sameNameRows } from "./roiBulkDelete";
import type { MeasureRow, PaintedRoiRow, ShapeRoiRow, SphereRoiRow } from "./roiRows";

const shape = (uid: string, over: Partial<ShapeRoiRow> = {}): ShapeRoiRow => ({
  rowKind: "shape", key: `a:${uid}`, uid, tool: "PlanarFreehandROI", kind: "area", visible: true, locked: false, scope: "", ...over,
});
const painted = (maskId: string, segIndex = 1): PaintedRoiRow => ({
  rowKind: "painted", key: `${maskId}#${segIndex}`, maskId, segIndex, name: "m", single: true, scope: "", visible: true,
});
const sphere = (id: string): SphereRoiRow => ({ rowKind: "sphere", key: id, id });
const measure = (uid: string): MeasureRow => ({ key: `a:${uid}`, uid, tool: "Length", kind: null, visible: true, locked: false, scope: "" });

describe("planDelete", () => {
  it("ロック中の注釈だけ残し、塗り・球は常に消す", () => {
    const p = planDelete([shape("a"), shape("b"), painted("m1"), sphere("s1")], [measure("c"), measure("d")], (u) => u === "b" || u === "d");
    expect(p.annUids).toEqual(["a", "c"]);
    expect(p.keptLocked).toBe(2);
    expect(p.painted.map((r) => r.maskId)).toEqual(["m1"]);
    expect(p.spheres.map((r) => r.id)).toEqual(["s1"]);
    expect(p.total).toBe(4);
  });
  it("全部ロックなら 0 件（負例: ロックは消えない）", () => {
    const p = planDelete([shape("a")], [measure("c")], () => true);
    expect(p.total).toBe(0);
    expect(p.annUids).toEqual([]);
    expect(p.keptLocked).toBe(2);
  });
  it("空は 0 件", () => {
    expect(planDelete([], [], () => false).total).toBe(0);
  });
  it("ロックした塗り ROI は残し、残した数に入れる", () => {
    const painted = (maskId: string) => ({ rowKind: "painted", maskId, segIndex: 1, key: maskId }) as never;
    const plan = planDelete([painted("a"), painted("b")], [], () => false, (r) => r.maskId === "a");
    expect(plan.painted.map((r) => r.maskId)).toEqual(["b"]);
    expect([plan.total, plan.keptLocked]).toEqual([1, 1]);
  });
});

describe("sameNameRows", () => {
  const own = (patientKey: string, seriesUid: string) => ({ patientKey, seriesUid });
  const names: Record<string, string> = { a: "lesion", b: " lesion ", c: "Lesion", d: "lesion", e: "lesion", f: "lesion", g: "other" };
  const nameOf = (r: ShapeRoiRow) => names[r.uid];
  const rows = [
    shape("a", own("P1", "S1")), shape("b", own("P1", "S1")), shape("c", own("P1", "S1")),
    shape("d", own("P1", "S2")), shape("e", own("P2", "S1")), shape("g", own("P1", "S1")),
    shape("f"),
  ];
  it("同じ患者・シリーズで、前後の空白を除いて完全一致するものだけ", () => {
    expect(sameNameRows(rows, rows[0], nameOf).map((r) => r.uid)).toEqual(["a", "b"]);
  });
  it("大文字小文字は区別する", () => {
    expect(sameNameRows(rows, rows[2], nameOf).map((r) => r.uid)).toEqual(["c"]);
  });
  it("別シリーズ・別患者の同名は含めない", () => {
    const uids = sameNameRows(rows, rows[0], nameOf).map((r) => r.uid);
    expect(uids).not.toContain("d");
    expect(uids).not.toContain("e");
  });
  it("患者・シリーズ不明の行は他の不明行と同じ持ち主とみなさない", () => {
    expect(sameNameRows(rows, rows[6], nameOf).map((r) => r.uid)).toEqual(["f"]);
  });
});
