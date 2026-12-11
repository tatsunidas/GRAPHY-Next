/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import vtkPolyData from "@kitware/vtk.js/Common/DataModel/PolyData";
import { repairMesh, validateMesh } from "./meshRepair";

/** 1 辺 2 の立方体。辺 (0,1) に中点 8 を入れ、面積 0 の三角形 (0,1,8) で閉じている。 */
const POINTS = [0, 0, 0, 2, 0, 0, 2, 2, 0, 0, 2, 0, 0, 0, 2, 2, 0, 2, 2, 2, 2, 0, 2, 2, 1, 0, 0];
const TRIS = [
  0, 3, 2, 0, 2, 1, 4, 5, 6, 4, 6, 7,
  0, 8, 5, 8, 1, 5, 0, 5, 4, 0, 1, 8,
  1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7,
];

function polydata(tris: number[]) {
  const pd = vtkPolyData.newInstance();
  pd.getPoints().setData(Float32Array.from(POINTS), 3);
  const polys: number[] = [];
  for (let t = 0; t < tris.length; t += 3) polys.push(3, tris[t], tris[t + 1], tris[t + 2]);
  pd.getPolys().setData(Uint32Array.from(polys));
  return pd;
}

describe("面積 0 の三角形を含む閉じた面", () => {
  it("閉じていると判定し、面積 0 の数を別に数える", () => {
    const r = validateMesh(polydata(TRIS));
    expect(r.isClosed).toBe(true);
    expect(r.isManifold).toBe(true);
    expect(r.zeroAreaTriangles).toBe(1);
    expect(r.degenerateTriangles).toBe(0);
  });

  it("修復しても閉じたままで、三角形は減らない", () => {
    const r = repairMesh(polydata(TRIS));
    expect(r.removedTriangles).toBe(0);
    expect(r.after.isClosed).toBe(true);
    expect(r.after.zeroAreaTriangles).toBe(1);
  });

  it("頂点が重なる三角形と重複した三角形は、従来どおり取り除く", () => {
    const r = repairMesh(polydata([...TRIS, 0, 0, 1, 0, 3, 2]));
    expect(r.before.degenerateTriangles).toBe(1);
    expect(r.before.duplicateTriangles).toBe(1);
    expect(r.removedTriangles).toBe(2);
    expect(r.after.isClosed).toBe(true);
  });

  it("面を 1 枚外すと、開いていると判定する", () => {
    expect(validateMesh(polydata(TRIS.slice(3))).isClosed).toBe(false);
  });
});
