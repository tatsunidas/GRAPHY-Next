/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it, vi } from "vitest";

const calls: string[] = [];
vi.mock("@cornerstonejs/core", () => ({
  getRenderingEngines: () => [{ render: () => calls.push("render") }],
}));
vi.mock("@cornerstonejs/tools", () => ({
  annotation: {
    selection: { setAnnotationSelected: () => {}, getAnnotationsSelected: () => [] },
    state: { removeAnnotation: (u: string) => calls.push(`remove:${u}`), getAnnotation: () => undefined },
  },
}));
vi.mock("./roiMaskStore", () => ({ getRoiMaskMeta: () => undefined, deleteRoiMaskMeta: () => {} }));
vi.mock("./roiSaveStore", () => ({ scheduleRoiSave: () => {} }));
vi.mock("./roiInteriorGrab", () => ({ spansPatients: () => false }));
vi.mock("./roiLock", () => ({ partitionByLock: (u: string[]) => ({ removable: u, kept: [] }) }));

import { removeRois } from "./roiDelete";

describe("removeRois", () => {
  it("redraws the viewports after removing, so the ROI does not stay on screen", () => {
    removeRois(["a", "b"]);
    expect(calls).toEqual(["remove:a", "remove:b", "render"]);
  });
});
