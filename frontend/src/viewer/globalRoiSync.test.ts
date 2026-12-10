/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const anns: { annotationUID: string; invalidated?: boolean; metadata: Record<string, unknown> }[] = [];
vi.mock("@cornerstonejs/tools", () => ({
  annotation: { state: { getAllAnnotations: () => anns } },
  utilities: { triggerAnnotationRenderForViewportIds: () => {} },
}));
const scopes = new Map<string, object>();
vi.mock("./roiMaskStore", () => ({ getRoiMaskMeta: (uid: string) => ({ scope: scopes.get(uid) }) }));

import { reconcileGlobalAnnotations } from "./globalRoiSync";
import type { ConcatPhases } from "./phaseRoi";

const stack = (t: number) => [0, 1, 2].map((z) => `p${t}z${z}`);
const phases = (current: number): ConcatPhases => ({ seriesUids: ["A", "B", "C"], current, stack: (_c, t) => stack(t) });
/** 時相 t・スライス z を表示して追従させる。 */
const show = (t: number, z: number) =>
  reconcileGlobalAnnotations({ viewportId: "v", seriesUid: "A", c: 0, t, phases: phases(t) }, stack(t), z);

describe("reconcileGlobalAnnotations（時間連結）", () => {
  beforeEach(() => {
    anns.length = 0;
    scopes.clear();
  });
  const add = (scope: object, imageId: string) => {
    anns.push({ annotationUID: "r", metadata: { referencedImageId: imageId } });
    scopes.set("r", scope);
    return anns[0];
  };

  it("moves an all-T ROI to the displayed phase and remembers its own image", () => {
    const a = add({ seriesUid: "B", z: 1, c: 0, t: "all" }, "p1z1");
    show(2, 0);
    expect(a.metadata).toMatchObject({ referencedImageId: "p2z1", graphyHomeImageId: "p1z1" });
    show(0, 0);
    expect(a.metadata).toMatchObject({ referencedImageId: "p0z1", graphyHomeImageId: "p1z1" });
    show(1, 0);
    expect(a.metadata.referencedImageId).toBe("p1z1");
    expect(a.metadata.graphyHomeImageId).toBeUndefined();
  });

  it("keeps a local ROI on its own phase", () => {
    const a = add({ seriesUid: "B", z: 1, c: 0, t: 0 }, "p1z1");
    show(2, 1);
    expect(a.metadata.referencedImageId).toBe("p1z1");
  });

  it("follows slices within its own phase for an all-Z ROI", () => {
    const a = add({ seriesUid: "B", z: "all", c: 0, t: 0 }, "p1z0");
    show(1, 2);
    expect(a.metadata.referencedImageId).toBe("p1z2");
    show(2, 0);
    expect(a.metadata.referencedImageId).toBe("p1z2");
  });

  it("returns the ROI to its own image when all-T is turned off", () => {
    const a = add({ seriesUid: "B", z: 1, c: 0, t: "all" }, "p1z1");
    show(2, 1);
    scopes.set("r", { seriesUid: "B", z: 1, c: 0, t: 0 });
    show(2, 1);
    expect(a.metadata.referencedImageId).toBe("p1z1");
    expect(a.metadata.graphyHomeImageId).toBeUndefined();
  });

  it("leaves a series outside the concat alone", () => {
    const a = add({ seriesUid: "X", z: 1, c: 0, t: "all" }, "x1");
    show(2, 1);
    expect(a.metadata.referencedImageId).toBe("x1");
  });
});
