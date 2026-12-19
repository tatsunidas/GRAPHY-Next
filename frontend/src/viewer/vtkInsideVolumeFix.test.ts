/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@kitware/vtk.js/macros", () => ({ default: { newInstance: () => () => ({}) } }));
vi.mock("@kitware/vtk.js/Rendering/OpenGL/VolumeMapper", () => ({ extend: () => undefined }));
vi.mock("@kitware/vtk.js/Rendering/OpenGL/ViewNodeFactory", () => ({ registerOverride: () => undefined }));

import { cornerBehindNear } from "./vtkInsideVolumeFix";

/** カメラが (cx,cy,cz) にあって -z を向く（回転なし）ときの modelToView（列優先）。 */
const viewFrom = (cx: number, cy: number, cz: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -cx, -cy, -cz, 1];
const BOX = [0, 100, 0, 100, 0, 100];

describe("cornerBehindNear", () => {
  it("カメラが箱の外で、箱が全部前にある → false", () => {
    expect(cornerBehindNear(BOX, viewFrom(50, 50, 300), 1)).toBe(false);
  });
  it("カメラが箱の中 → true", () => {
    expect(cornerBehindNear(BOX, viewFrom(50, 50, 50), 0.05)).toBe(true);
  });
  it("箱が全部カメラの後ろ → true（どのみち描かれない）。near 面をまたぐ角がある → true", () => {
    expect(cornerBehindNear(BOX, viewFrom(50, 50, -10), 1)).toBe(true);
    expect(cornerBehindNear(BOX, viewFrom(50, 50, 100.5), 1)).toBe(true);
    expect(cornerBehindNear(BOX, viewFrom(50, 50, 101.5), 1)).toBe(false);
  });
});
