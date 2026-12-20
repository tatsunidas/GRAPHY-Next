/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 等値面（頂点と三角形）を、内視鏡の 3D 表示へ置く物体にする。法線を付けて、なめらかな陰影にする。 */
import vtkActor from "@kitware/vtk.js/Rendering/Core/Actor";
import vtkMapper from "@kitware/vtk.js/Rendering/Core/Mapper";
import vtkPolyData from "@kitware/vtk.js/Common/DataModel/PolyData";
import vtkPolyDataNormals from "@kitware/vtk.js/Filters/Core/PolyDataNormals";
import type { SurfaceArrays } from "../viewer/thresholdSurface";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
export interface SurfaceActor {
  actor: Any;
  setColor: (hex: string) => void;
  /** 不透明度（0〜1）。1 未満で、向こうの面が透ける。 */
  setOpacity: (opacity: number) => void;
}
/** 壁の色を選んでいないときの面の色（明るいグレー）。 */
export const SURFACE_GRAY = "#d9d9d9";

export function makeSurfaceActor(surface: SurfaceArrays, hex: string): SurfaceActor {
  const pd: Any = vtkPolyData.newInstance();
  pd.getPoints().setData(surface.points, 3);
  const nTri = surface.tris.length / 3;
  const cells = new Uint32Array(nTri * 4);
  for (let t = 0; t < nTri; t++) {
    cells[4 * t] = 3;
    cells[4 * t + 1] = surface.tris[3 * t];
    cells[4 * t + 2] = surface.tris[3 * t + 1];
    cells[4 * t + 3] = surface.tris[3 * t + 2];
  }
  pd.getPolys().setData(cells);
  const normals: Any = vtkPolyDataNormals.newInstance();
  normals.setInputData(pd);
  const mapper: Any = vtkMapper.newInstance();
  mapper.setInputData(normals.getOutputData());
  mapper.setScalarVisibility(false);
  const actor: Any = vtkActor.newInstance();
  actor.setMapper(mapper);
  const prop = actor.getProperty();
  // 内側（カメラのいる側）から見るので、裏面を捨てない。陰影は、ボリューム表示の内腔と同じくらいの強さ。
  prop.setBackfaceCulling(false);
  prop.setFrontfaceCulling(false);
  prop.setAmbient(0.3);
  prop.setDiffuse(0.75);
  prop.setSpecular(0.15);
  prop.setSpecularPower(8);
  const setColor = (h: string) => prop.setColor(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);
  setColor(hex);
  return { actor, setColor, setOpacity: (o: number) => prop.setOpacity(Math.min(1, Math.max(0, o))) };
}
