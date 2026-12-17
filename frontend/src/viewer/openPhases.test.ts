// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Series, Study } from "../api";
import { buildPhasesContext, launchViewer3dPhases } from "./openPhases";

const study = { studyInstanceUid: "st", patientId: "P1" } as unknown as Study;
const se = (uid: string) => ({ seriesInstanceUid: uid, modality: "MR" }) as unknown as Series;
const opened = (uids: string[]) => ({ parts: uids.map((u) => ({ study, series: se(u) })), labels: uids.map((u) => `L-${u}`) });

beforeEach(() => { localStorage.clear(); vi.restoreAllMocks(); });

describe("buildPhasesContext", () => {
  it("先頭の時相を series にし、全時相を phaseParts に並べる（順序は渡された順のまま）", () => {
    const c = buildPhasesContext(opened(["b", "c", "a"]), 7)!;
    expect(c.series.seriesInstanceUid).toBe("b");
    expect(c.phase).toEqual({ index: 0, total: 3, label: "L-b" });
    expect(c.phaseParts.map((p) => p.series.seriesInstanceUid)).toEqual(["b", "c", "a"]);
    expect(c.phaseParts.map((p) => p.label)).toEqual(["L-b", "L-c", "L-a"]);
    expect([c.c, c.t, c.ts]).toEqual([0, 0, 7]);
  });
  it("負例: 1 本では時相にならない（null）", () => {
    expect(buildPhasesContext(opened(["a"]), 1)).toBeNull();
    expect(buildPhasesContext(opened([]), 1)).toBeNull();
  });
});

describe("launchViewer3dPhases", () => {
  it("3D の起動コンテキスト（graphy-viewer3d-ctx）を書き、web では 3D の窓を開く", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    expect(launchViewer3dPhases(opened(["a", "b"]))).toBe(true);
    const ctx = JSON.parse(localStorage.getItem("graphy-viewer3d-ctx")!);
    expect(ctx.phaseParts).toHaveLength(2);
    expect(open).toHaveBeenCalledOnce();
    expect(String(open.mock.calls[0][0])).toContain("#viewer3d");
  });
  it("負例: 1 本のときは何も書かず、窓も開かない", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    expect(launchViewer3dPhases(opened(["a"]))).toBe(false);
    expect(localStorage.getItem("graphy-viewer3d-ctx")).toBeNull();
    expect(open).not.toHaveBeenCalled();
  });
});
