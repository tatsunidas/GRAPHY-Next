/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 台帳・同期・保存の司令塔を本物のままつないで、「データが消える経路」を塞いでいることを確かめる。
 * 差し替えるのは保存 API だけ。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Roi3dBox } from "./roi3dBox";
import type { SavedRoi } from "./roiPersistence";

const fetchRoiDocument = vi.fn();
const saveRoiDocument = vi.fn();
vi.mock("./roiPersistenceApi", () => ({
  fetchRoiDocument: (...a: unknown[]) => fetchRoiDocument(...a),
  saveRoiDocument: (...a: unknown[]) => saveRoiDocument(...a),
  deleteRoiDocument: vi.fn(),
}));
vi.mock("../log", () => ({ log: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));

const ledger = await import("./roiLedger");
const store = await import("./roiSaveStore");
const solidSync = await import("./roiSolidSync");
const measureSync = await import("./roiMeasureSync");

const roi = (uid: string): SavedRoi => ({ roiUid: uid, tool: "Length", sopInstanceUid: "1.2.3", points: [[0, 0, 0], [1, 1, 1]] });
/** v0.6.0〜v0.10.0 が書いた球（`uid`・半径）。 */
const sphere = (uid: string, seriesUid = "S1") => ({
  uid, studyUid: "st", seriesUid, refSopInstanceUid: "1.2.3", center: [1, 2, 3], radiusMm: 4, c: "all", t: "all",
  label: "球", color: "#00e5ff", visible: true, groupId: "g1", groupName: "グループ 1",
});
const box = (id: string, seriesUid = "S1"): Roi3dBox => ({ id, shape: "box", center: [0, 0, 0], size: [2, 3, 4], seriesUid });

const docs = new Map<string, { json: string; version: number }>();
const put = (pk: string, body: Record<string, unknown>) => docs.set(pk, { json: JSON.stringify({ schema: 1, rois: [], deleted: [], ...body }), version: 1 });
const stored = (pk: string) => JSON.parse(docs.get(pk)!.json) as {
  rois: SavedRoi[];
  deleted: Array<{ roiUid: string }>;
  analyses?: unknown[];
  spheres?: Array<{ uid: string; groupId?: string }>;
  solids?: Array<{ id: string; patientKey?: string }>;
  measures3d?: Array<{ id: string; patientKey?: string }>;
};

beforeEach(() => {
  vi.useFakeTimers();
  docs.clear();
  fetchRoiDocument.mockReset();
  saveRoiDocument.mockReset();
  fetchRoiDocument.mockImplementation(async (pk: string) => ({
    patientKey: pk, json: docs.get(pk)?.json ?? null, roiCount: 0, updatedAt: "x", version: docs.get(pk)?.version ?? null,
  }));
  saveRoiDocument.mockImplementation(async (pk: string, json: string) => {
    const version = (docs.get(pk)?.version ?? 0) + 1;
    docs.set(pk, { json, version });
    return { patientKey: pk, json, roiCount: 0, updatedAt: "now", version };
  });
  store.resetRoiSaveState();
  solidSync.resetSolidSync();
  measureSync.resetMeasureSync();
  ledger.clearRoi3d();
  ledger.clearMeasure3d();
});
afterEach(() => vi.useRealTimers());

describe("以前の版の文書（球・グループ・解析）を読み書きする", () => {
  it("形の ROI を 1 本足して保存しても、開いていないシリーズの球は落ちず、墓標も立たない", async () => {
    put("P", { rois: [roi("a")], spheres: [sphere("s1"), sphere("s2", "S2")], analyses: [{ id: "q" }] });
    store.registerRoiCollector("P", () => [roi("a"), roi("b")]);
    await store.loadRois("P");
    await store.saveRoiNow("P");
    const f = stored("P");
    expect(f.rois.map((r) => r.roiUid)).toEqual(["a", "b"]);
    expect(f.spheres?.map((s) => [s.uid, s.groupId])).toEqual([["s1", "g1"], ["s2", "g1"]]);
    expect(f.deleted).toEqual([]);
    expect(f.analyses).toEqual([{ id: "q" }]);
  });
});

describe("保存と編集が重なっても失わない", () => {
  it("保存の送信中に solid を足すと、保存の結果で上書きせず、次の保存で書く", async () => {
    put("P", {});
    await store.loadRois("P");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const write = saveRoiDocument.getMockImplementation()!;
    saveRoiDocument.mockImplementationOnce(async (...a: unknown[]) => {
      await gate;
      return write(...a);
    });
    const first = store.setSolidsForSeries("P", "S1", [box("u1")]);
    await vi.advanceTimersByTimeAsync(0);
    const second = store.setSolidsForSeries("P", "S1", [box("u1"), box("u2")]);
    release();
    await Promise.all([first, second]);
    await vi.runAllTimersAsync();
    expect(stored("P").solids?.map((x) => x.id)).toEqual(["u1", "u2"]);
    expect(stored("P").deleted).toEqual([]);
  });

  it("窓が一度も持っていない solid（競合で混ざった分）は、消したことにしない", async () => {
    put("P", { solids: [box("mine"), box("theirs")] });
    await store.loadRois("P");
    await store.setSolidsForSeries("P", "S1", [], new Set(["mine"]));
    expect(stored("P").solids?.map((x) => x.id)).toEqual(["theirs"]);
    expect(stored("P").deleted.map((d) => d.roiUid)).toEqual(["mine"]);
  });
});

describe("閉じる直前", () => {
  it("遅延中の solid と定規の編集を、keepalive で送る", async () => {
    put("P", {});
    await solidSync.hydrateSolidsForSeries("P", "S1");
    await measureSync.hydrateMeasuresForSeries("P", "S1");
    const stops = [solidSync.startSolidAutosave("P"), measureSync.startMeasureAutosave("P")];
    ledger.addRoi3d(box("u1"));
    ledger.addMeasure3d({ id: "m1", a: [0, 0, 0], b: [1, 0, 0], seriesUid: "S1", patientKey: "P" });
    expect(saveRoiDocument).not.toHaveBeenCalled(); // まだ遅延中
    store.flushRoiSavesForUnload();
    expect(saveRoiDocument).toHaveBeenCalledTimes(1); // 閉じる前に要求が出ている
    expect(saveRoiDocument.mock.calls[0][4]).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(stored("P").solids?.map((x) => x.id)).toEqual(["u1"]);
    expect(stored("P").measures3d?.map((x) => [x.id, x.patientKey])).toEqual([["m1", undefined]]);
    stops.forEach((s) => s());
  });
});

describe("台帳を空にする（MPR・3D の後片付け）", () => {
  it("読み込み済みの記録を捨て、空の台帳を「全部消した」と保存しない", async () => {
    put("P", { solids: [box("u1")] });
    await solidSync.hydrateSolidsForSeries("P", "S1");
    ledger.clearRoi3d();
    store.flushRoiSavesForUnload();
    await vi.runAllTimersAsync();
    expect(saveRoiDocument).not.toHaveBeenCalled();
    // 次に開くと読み直す。
    await solidSync.hydrateSolidsForSeries("P", "S1");
    expect(ledger.listRoi3d("S1").map((x) => x.id)).toEqual(["u1"]);
  });
});

describe("2 人の患者を同時に表示", () => {
  it("片方の編集は、その患者の文書にだけ書く。読んだ solid には患者キーが付き、保存はしない", async () => {
    put("A", { spheres: [sphere("sa", "SA")] });
    put("B", { spheres: [sphere("sb", "SB")] });
    await solidSync.hydrateSolidsForSeries("A", "SA");
    await solidSync.hydrateSolidsForSeries("B", "SB");
    expect(ledger.listRoi3d().map((x) => [x.id, x.patientKey])).toEqual([["sa", "A"], ["sb", "B"]]);
    const stops = ["A", "B"].map((pk) => solidSync.startSolidAutosave(pk));
    ledger.updateRoi3d({ ...ledger.getRoi3d("sa")!, label: "直した" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(saveRoiDocument.mock.calls.map((c) => c[0])).toEqual(["A"]);
    expect(stored("A").spheres?.map((s) => s.uid)).toEqual(["sa"]);
    expect(JSON.stringify(stored("A"))).not.toContain("patientKey");
    stops.forEach((s) => s());
  });
});
