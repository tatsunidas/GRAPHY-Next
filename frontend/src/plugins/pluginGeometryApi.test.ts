import { describe, expect, it } from "vitest";
import { buildSaveFile, parseSaveFile } from "../viewer/roiPersistence";
import type { PatientGeometry } from "../viewer/patientGeometry";
import { getPluginGeometry, measurePluginGeometry, proposePluginGeometry, subscribePluginGeometry, withdrawPluginGeometry, type GeometryDeps } from "./pluginGeometryApi";
import type { PluginGeometryProposal, PluginManifest } from "./pluginTypes";

const me = { id: "me", version: "1.0.0" } as PluginManifest;

/** 保存は本物の保存ファイルの形を通す（往復で落ちる欄があれば分かる）。 */
function fake(patientSpace = true) {
  let file = JSON.stringify(buildSaveFile([], [], "test"));
  let n = 0;
  const deps: GeometryDeps = {
    openSeries: () => [
      { patientKey: "p", studyUid: "st", seriesUid: "se", imageId: "img" },
      { patientKey: "p", studyUid: "st", seriesUid: "se", imageId: "img2" },
    ],
    hasPatientSpace: async () => patientSpace,
    frameOfReference: () => "for-1",
    load: async () => undefined,
    read: (_p, seriesUid) => parseSaveFile(file).geometry.filter((g) => g.space.seriesUid === seriesUid),
    write: async (_p, _s, items) => {
      file = JSON.stringify(buildSaveFile([], [], "test", [], [], [], items));
      return { ok: true };
    },
    newId: () => `id-${++n}`,
    now: () => "2026-01-01T00:00:00.000Z",
  };
  const put = (items: PatientGeometry[]) => deps.write("p", "se", items);
  return { deps, put };
}

const objects: PluginGeometryProposal[] = [
  { kind: "plane", label: "annulus", plane: { origin: [0, 0, 10], normal: [0, 0, 2] }, pluginKey: "k1" },
  { kind: "contour", curve: { points: [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]], closed: true, interpolation: "linear" } },
];
const user: PatientGeometry = {
  id: "u1", kind: "point", label: null, point: [1, 2, 3],
  space: { frameOfReferenceUid: "for-1", studyUid: "st", seriesUid: "se" },
  provenance: { source: "user" }, review: "user",
};

describe("プラグインの患者座標の形", () => {
  it("提案は保存され、出所と座標系は本体が入れ、値が付いて読める", async () => {
    const { deps } = fake();
    let notified = 0;
    const off = subscribePluginGeometry(() => notified++);
    const res = await proposePluginGeometry(me, deps, { seriesUid: "se" }, objects);
    off();
    expect(res).toEqual({ ok: true, ids: ["id-1", "id-2"], rejected: [] });
    expect(notified).toBe(1);
    const [plane, contour] = await getPluginGeometry(deps);
    expect(plane).toMatchObject({
      review: "proposed", pluginKey: "k1", label: "annulus",
      plane: { origin: [0, 0, 10], normal: [0, 0, 1] },
      provenance: { source: "plugin", pluginId: "me", pluginVersion: "1.0.0" },
      space: { frameOfReferenceUid: "for-1", seriesUid: "se" },
    });
    expect(contour.measurements.areaMm2).toBeCloseTo(100, 9);
    expect(contour.measurements.lengthMm).toBeCloseTo(40, 9);
    expect(await getPluginGeometry(deps, { kinds: ["plane"] })).toHaveLength(1);
    expect(await getPluginGeometry(deps, { frameOfReferenceUid: "other" })).toHaveLength(0);
  });

  it("壊れた形は番号と理由つきで断り、残りは置く", async () => {
    const { deps } = fake();
    const res = await proposePluginGeometry(me, deps, { seriesUid: "se" }, [
      { kind: "point", point: [NaN, 0, 0] },
      { kind: "plane", plane: { origin: [0, 0, 0], normal: [0, 0, 0] } },
      { kind: "contour", curve: { points: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], closed: false, interpolation: "linear" } },
      { kind: "point", point: [1, 1, 1] },
    ]);
    expect(res.ids).toHaveLength(1);
    expect(res.rejected!.map((r) => r.index)).toEqual([0, 1, 2]);
  });

  it("開いていないシリーズと、患者座標の無いシリーズは断り、何も書かない", async () => {
    const closed = fake();
    expect(await proposePluginGeometry(me, closed.deps, { seriesUid: "other" }, objects)).toMatchObject({ ok: false });
    const flat = fake(false);
    expect(await proposePluginGeometry(me, flat.deps, { seriesUid: "se" }, objects)).toMatchObject({ ok: false });
    expect(await getPluginGeometry(flat.deps)).toEqual([]);
  });

  it("取り下げは自分の未決の提案だけ。利用者のもの・採用済み・他のプラグインのものは残る", async () => {
    const { deps, put } = fake();
    const plugin = (id: string, pluginId: string, review: "proposed" | "accepted"): PatientGeometry => ({
      ...user, id, review, provenance: { source: "plugin", pluginId, pluginVersion: "1", createdAt: "x" },
    });
    await put([user, plugin("mine", "me", "proposed"), plugin("taken", "me", "accepted"), plugin("theirs", "them", "proposed")]);
    expect(await withdrawPluginGeometry(me, deps, ["u1", "mine", "taken", "theirs"])).toBe(1);
    expect((await getPluginGeometry(deps)).map((g) => g.id).sort()).toEqual(["taken", "theirs", "u1"]);
  });

  it("保存せずに計算する。壊れた入力は値を返さない", () => {
    const plane = { origin: [0, 0, 10] as [number, number, number], normal: [0, 0, 1] as [number, number, number] };
    expect(measurePluginGeometry({ kind: "pointPlaneDistance", point: [5, 5, 25], plane })).toMatchObject({ ok: true, distanceMm: 15, foot: [5, 5, 10] });
    const tilted = { origin: [0, 0, 0] as [number, number, number], normal: [0, 1, 1] as [number, number, number] };
    const angle = measurePluginGeometry({ kind: "planeAngle", a: plane, b: tilted });
    expect(angle.ok && angle.angleDeg).toBeCloseTo(45, 9);
    expect(measurePluginGeometry({ kind: "planeFromPoints", points: [[0, 0, 0], [1, 1, 1], [2, 2, 2]], minSpacingMm: 0.5 }).ok).toBe(false);
    expect(measurePluginGeometry({ kind: "pointPlaneDistance", point: [0, 0, NaN], plane }).ok).toBe(false);
    const curve = measurePluginGeometry({ kind: "curve", curve: { points: [[0, 0, 0], [3, 4, 0], [3, 4, 12]], closed: false, interpolation: "linear" } });
    expect(curve.ok && curve.measurements!.lengthMm).toBeCloseTo(17, 9);
  });
});
