/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SeriesLayoutDto } from "../api";
import { checkFindings, pluginFindingsApi } from "./pluginFindingsApi";
import type { PluginFinding, PluginManifest } from "./pluginTypes";

// 4×4 画素・1 mm、z = 0 と 5 の 2 枚
const layout: SeriesLayoutDto = {
  nZ: 2, nC: 1, nT: 1, cDimension: null, tDimension: null,
  cells: [
    { c: 0, z: 0, t: 0, sopInstanceUid: "a", frame: -1 },
    { c: 0, z: 1, t: 0, sopInstanceUid: "b", frame: -1 },
  ],
  imageOrientationPatient: [1, 0, 0, 0, 1, 0],
  pixelSpacingRow: 1, pixelSpacingCol: 1, imageWidth: 4, imageHeight: 4,
  zSpatial: [{ z: 0, imagePositionPatient: [0, 0, 0] }, { z: 1, imagePositionPatient: [0, 0, 5] }],
  frameOfReferenceUID: "f",
};

const request = (findings: PluginFinding[]) => ({
  series: { studyUid: "s", seriesUid: "e" },
  model: { name: "det", version: "1" },
  allowedClasses: ["nodule"],
  findings,
});
const point = (z: number): PluginFinding => ({ className: "nodule", probability: 0.5, point: { lps: [1, 1, z] } });
const one = (f: unknown, l = layout) => checkFindings(l, request([point(0), f as PluginFinding]));

describe("所見の検査", () => {
  it("点・箱・領域は最も近い画像に対応づける。位置の無い所見と 0 件も受ける", () => {
    const r = checkFindings(layout, request([
      point(0),
      point(4.6),
      { className: "nodule", box: { fromLps: [0, 0, 5], toLps: [2, 2, 5] }, needsReview: true },
      { className: "nodule", region: { points: [[0, 0, 0], [2, 0, 0], [2, 2, 0]] } },
      { className: "nodule" },
    ]));
    expect(r.ok && r.value.findings.map((f) => [f.shape, f.sopInstanceUid])).toEqual([
      ["point", "a"], ["point", "b"], ["box", "b"], ["region", "a"], [null, null],
    ]);
    expect(r.ok && r.value.findings.map((f) => f.needsReview)).toEqual([null, null, true, null, null]);
    expect(checkFindings(layout, request([])).ok).toBe(true);
  });

  it.each([
    ["label-out-of-range", { className: "mass" }],
    ["value-out-of-range", { className: "nodule", probability: 1.2 }],
    ["value-out-of-range", { className: "nodule", probability: NaN }],
    ["bad-result", { className: "nodule", point: { lps: [1, NaN, 0] } }],
    ["point-outside", { className: "nodule", point: { lps: [10, 1, 0] } }],
    ["point-outside", { className: "nodule", point: { lps: [1, 1, 12] } }],
    ["point-outside", { className: "nodule", region: { points: [[0, 0, 0], [2, 0, 0], [2, 2, 5]] } }],
    ["point-outside", { className: "nodule", box: { fromLps: [0, 0, 0], toLps: [2, 2, 5] } }],
    ["bad-box", { className: "nodule", box: { fromLps: [2, 2, 0], toLps: [0, 0, 0] } }],
    ["unknown-image", { className: "nodule", point: { lps: [1, 1, 0] }, sopInstanceUid: "b" }],
    ["unknown-image", { className: "nodule", sopInstanceUid: "zzz" }],
    ["bad-result", { className: "nodule", point: { lps: [1, 1, 0] }, box: { fromLps: [0, 0, 0], toLps: [1, 1, 0] } }],
    ["bad-result", { className: "nodule", region: { points: [[0, 0, 0], [1, 1, 0]] } }],
  ])("%s は丸ごと断る: %j", (error, finding) => {
    expect(one(finding)).toMatchObject({ ok: false, error, index: 1 });
  });

  it("患者座標の無いシリーズは、位置のある所見だけ断る", () => {
    const flat = { ...layout, zSpatial: null };
    expect(one({ className: "nodule" }, flat)).toMatchObject({ ok: false, error: "no-geometry", index: 0 });
    expect(checkFindings(flat, request([{ className: "nodule" }])).ok).toBe(true);
  });

  it("多フレームはフレーム番号（1 始まり）を付ける", () => {
    const multi: SeriesLayoutDto = {
      ...layout,
      cells: layout.cells.map((c, i) => ({ ...c, sopInstanceUid: "m", frame: i })),
      axes: { z: null, c: null, t: null, stackAxis: "z", loaderFrames: true },
    };
    const r = checkFindings(multi, request([point(5)]));
    expect(r.ok && r.value.findings[0]).toMatchObject({ sopInstanceUid: "m", frameNumber: 2 });
    expect(checkFindings(multi, request([{ ...point(5), sopInstanceUid: "m", frame: 1 }]))).toMatchObject({ error: "unknown-image" });
  });
});

describe("host.findings.record", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("外れがあれば backend に書かない", async () => {
    const calls: string[] = [];
    vi.stubGlobal("window", {});
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push(init?.method ?? "GET");
      const body = url.endsWith("/layout") ? layout : { runId: 7, count: 1 };
      return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
    });
    const api = pluginFindingsApi({ id: "p", name: "P", version: "1" } as PluginManifest);
    expect(await api.record(request([point(99)]))).toMatchObject({ ok: false, error: "point-outside", index: 0 });
    expect(calls).toEqual(["GET"]);
    expect(await api.record(request([point(0)]))).toEqual({ ok: true, runId: 7, count: 1 });
    expect(calls).toEqual(["GET", "GET", "POST"]);
  });
});
