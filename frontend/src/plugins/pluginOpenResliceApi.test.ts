// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchSeries = vi.fn();
const openViewer = vi.fn();
vi.mock("../api", () => ({ fetchSeries: (uid: string) => fetchSeries(uid) }));
vi.mock("../desktopBridge", () => ({ desktop: () => ({ openViewer }) }));
vi.mock("./pluginResliceApi", async () => {
  const { planeFromPointNormal } = await import("../viewer/patientGeometry");
  return {
    validateReslice: (spec: { plane: { origin: [number, number, number]; normal: [number, number, number] } }) => {
      const made = planeFromPointNormal(spec.plane.origin, spec.plane.normal);
      return made.ok ? { ok: true, plane: made.plane } : { ok: false, error: made.error };
    },
  };
});

import { openResliceFromPlugin, SLICER_CTX_KEY } from "./pluginOpenResliceApi";

const targets = () => [{ studyUid: "s1", seriesUid: "se1", patientKey: "PT" }];
const spec = { source: { seriesUid: "se1" }, plane: { origin: [1, 2, 3] as [number, number, number], normal: [0, 0, 2] as [number, number, number] }, fovMm: [100, 80] as [number, number] };

describe("openResliceFromPlugin", () => {
  beforeEach(() => {
    localStorage.clear();
    openViewer.mockClear();
    fetchSeries.mockResolvedValue([{ seriesInstanceUid: "se1" }]);
  });

  it("開いているシリーズの指定を起動情報に載せて窓を開く", async () => {
    expect(await openResliceFromPlugin("心臓", targets, spec)).toEqual({ ok: true });
    const ctx = JSON.parse(localStorage.getItem(SLICER_CTX_KEY)!);
    expect(ctx.directive.pluginName).toBe("心臓");
    expect(ctx.patientKey).toBe("PT");
    expect(ctx.directive.geometry.center).toEqual([1, 2, 3]);
    expect(ctx.directive.geometry.normal).toEqual([0, 0, 1]);
    expect(ctx.directive.fovMm).toEqual([100, 80]);
    expect(ctx.directive.slab).toBeNull();
    expect(openViewer).toHaveBeenCalledWith("slicer");
  });

  it("開いていないシリーズは断り、何も書かない", async () => {
    const r = await openResliceFromPlugin("心臓", targets, { ...spec, source: { seriesUid: "other" } });
    expect(r.ok).toBe(false);
    expect(localStorage.getItem(SLICER_CTX_KEY)).toBeNull();
    expect(openViewer).not.toHaveBeenCalled();
  });

  it("平面にならない指定は断る", async () => {
    const r = await openResliceFromPlugin("心臓", targets, { ...spec, plane: { origin: [0, 0, 0], normal: [0, 0, 0] } });
    expect(r.ok).toBe(false);
    expect(openViewer).not.toHaveBeenCalled();
  });
});
