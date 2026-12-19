/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * カメラがボリュームの中にあるとき（内視鏡）に、ボリュームレンダリングが画面の一部にしか描かれないのを防ぐ。
 *
 * vtk.js の OpenGL VolumeMapper は、ボリュームの箱の 8 つの角を画面へ投影して、その外接矩形の中だけを描く。
 * 透視投影でカメラが箱の中にあると、カメラの後ろにある角が反対側へ投影されて、矩形が実際より狭くなる
 * （画面の一部が黒いまま残る）。後ろに角があるときは、矩形を画面全体にする。描く範囲を広げるだけで、絵の中身は変えない。
 *
 * このモジュールを読み込むと、vtk.js の VolumeMapper の描画ノードが差し替わる（アプリ全体で 1 回）。
 */
import macro from "@kitware/vtk.js/macros";
// @ts-expect-error vtk.js はこの 2 つの型定義を配っていない
import { extend as extendOpenGLVolumeMapper } from "@kitware/vtk.js/Rendering/OpenGL/VolumeMapper";
// @ts-expect-error 同上
import { registerOverride } from "@kitware/vtk.js/Rendering/OpenGL/ViewNodeFactory";

/**
 * 箱（bounds = [xmin,xmax,ymin,ymax,zmin,zmax]）の角のどれかが、カメラの near 面より手前（後ろ側を含む）にあるか。
 * modelToView は列優先の 4×4（カメラは原点、視線は -z）。
 */
export function cornerBehindNear(bounds: ArrayLike<number>, modelToView: ArrayLike<number>, near: number): boolean {
  for (let i = 0; i < 8; i++) {
    const x = bounds[i % 2];
    const y = bounds[2 + (Math.floor(i / 2) % 2)];
    const z = bounds[4 + Math.floor(i / 4)];
    const w = modelToView[3] * x + modelToView[7] * y + modelToView[11] * z + modelToView[15];
    const vz = (modelToView[2] * x + modelToView[6] * y + modelToView[10] * z + modelToView[14]) / (w || 1);
    if (vz > -near) return true;
  }
  return false;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function extend(publicAPI: any, model: any, initialValues: any = {}): void {
  extendOpenGLVolumeMapper(publicAPI, model, initialValues);
  const base = publicAPI.setCameraShaderParameters;
  publicAPI.setCameraShaderParameters = (cellBO: any, ren: any, actor: any) => {
    base(cellBO, ren, actor);
    const cam = model.openGLCamera?.getRenderable?.();
    if (!cam || cam.getParallelProjection() || !model.currentInput || !model.modelToView) return;
    if (!cornerBehindNear(model.currentInput.getBounds(), model.modelToView, cam.getClippingRange()[0])) return;
    const program = cellBO.getProgram();
    program.setUniformf("dcxmin", -1);
    program.setUniformf("dcxmax", 1);
    program.setUniformf("dcymin", -1);
    program.setUniformf("dcymax", 1);
  };
}

registerOverride("vtkVolumeMapper", (macro as any).newInstance(extend, "vtkOpenGLVolumeMapper"));
