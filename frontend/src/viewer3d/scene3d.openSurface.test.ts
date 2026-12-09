/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 開いた面（ボリュームの端に触れる等値面など）は体積を出さない。閉じた面は従来どおり出す。
import vtkSphereSource from "@kitware/vtk.js/Filters/Sources/SphereSource";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { arraysFromPoly, polyFromArrays } from "../viewer/thresholdSurface";
import { addMeshObject } from "./scene3d";
import { clearSceneObjects, getSceneObject } from "./scene3dStore";
import { clearUndo } from "./undoStore";

const sphere = () => vtkSphereSource.newInstance({ radius: 10, thetaResolution: 24, phiResolution: 24 }).getOutputData();

beforeEach(() => {
  clearSceneObjects();
  clearUndo();
});
afterEach(() => {
  clearSceneObjects();
  clearUndo();
});

describe("addMeshObject: 開いた面の体積", () => {
  it("閉じた球は体積を出す（4/3πr³ に近い）", () => {
    const id = addMeshObject(sphere(), { source: { origin: "threshold" } })!;
    const o = getSceneObject(id)!;
    expect(o.volumeMm3).toBeGreaterThan(3500);
    expect(o.volumeMm3).toBeLessThan(4300);
    expect(o.source?.origin).toBe("threshold");
  });

  it("半分を落として開いた球は、体積を出さず（undefined）、面積は出す", () => {
    const a = arraysFromPoly(sphere());
    const keep: number[] = [];
    for (let t = 0; t < a.tris.length; t += 3) {
      const zs = [0, 1, 2].map((k) => a.points[a.tris[t + k] * 3 + 2]);
      if (zs.every((z) => z <= 0)) keep.push(a.tris[t], a.tris[t + 1], a.tris[t + 2]);
    }
    const open = polyFromArrays({ points: a.points, tris: Uint32Array.from(keep) });
    const id = addMeshObject(open)!;
    const o = getSceneObject(id)!;
    expect(o.volumeMm3).toBeUndefined();
    expect(o.volumeMl).toBeUndefined();
    expect(o.surfaceAreaMm2).toBeGreaterThan(100);
  });
});
