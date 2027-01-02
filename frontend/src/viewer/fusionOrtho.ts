/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 3D ビューアの直交断面に前景を重ねた画像を作る（描画ライブラリに依らない部分）。
 * 前景の値・色・重ね方は MPR の断面と同じ関数を使う。重ね方（差分・乗算）を MPR と同じ式にするため、
 * 下の画像の色もここで作り、1 枚に合成する。
 */
import { voxelToWorld, type VolumeGeom } from "./labelVolume";
import type { Section, Vec3 } from "./mprMaskGeometry";
import { compositeFusion, fusionSectionImage, type SectionFusion } from "./mprFusionLayer";

/** 断面 1 枚の画素の並び。面は添字 -0.5〜n-0.5（端のボクセルの外縁まで）を張る（vtk の断面表示と同じ範囲）。 */
export interface OrthoGrid {
  width: number;
  height: number;
  /** 画素 (x,y) の中心が origin + (x+0.5)du + (y+0.5)dv（患者 LPS mm）。 */
  section: Section;
  /** 面の横・縦の添字軸と、面の法線の添字軸。 */
  axes: [number, number, number];
  index: number;
}

const MAX_SIDE = 1024;

export function orthoSliceGrid(geom: VolumeGeom, axis: 0 | 1 | 2, index: number): OrthoGrid | null {
  const [u, v] = [0, 1, 2].filter((a) => a !== axis);
  const nu = geom.dims[u], nv = geom.dims[v];
  if (nu < 2 || nv < 2) return null;
  // 画素はボクセルの細かい方の半分の大きさ（上限つき）
  const pixel = Math.min(geom.spacing[u], geom.spacing[v]) / 2;
  const size = (n: number, s: number) => Math.max(2, Math.min(MAX_SIDE, Math.ceil((n * s) / pixel)));
  const width = size(nu, geom.spacing[u]), height = size(nv, geom.spacing[v]);
  const at = (a: number, b: number): Vec3 => {
    const ijk = [0, 0, 0];
    ijk[axis] = index;
    ijk[u] = a;
    ijk[v] = b;
    return voxelToWorld(geom, ijk[0], ijk[1], ijk[2]);
  };
  const origin = at(-0.5, -0.5), endU = at(nu - 0.5, -0.5), endV = at(-0.5, nv - 0.5);
  const du = origin.map((o, i) => (endU[i] - o) / width) as Vec3;
  const dv = origin.map((o, i) => (endV[i] - o) / height) as Vec3;
  return { width, height, section: { origin, du, dv }, axes: [u, v, axis], index };
}

/** 下の画像の色（画面の色関数と同じもの。RGB 0〜1 を書く）。 */
export type ColorAt = (value: number, rgb: number[]) => void;

/** 下の画像の断面を、面内の双一次補間で RGBA にする。 */
export function baseSliceRgba(grid: OrthoGrid, dims: readonly number[], scalars: ArrayLike<number>, colorAt: ColorAt): Uint8ClampedArray {
  const { width, height, axes: [u, v, n], index } = grid;
  const stride = [1, dims[0], dims[0] * dims[1]];
  const out = new Uint8ClampedArray(width * height * 4);
  const rgb = [0, 0, 0];
  for (let y = 0; y < height; y++) {
    // 端のボクセルの外側半分は、端の値
    const b = Math.min(dims[v] - 1, Math.max(0, ((y + 0.5) / height) * dims[v] - 0.5));
    const b0 = Math.min(dims[v] - 2, Math.floor(b)), fb = b - b0;
    for (let x = 0; x < width; x++) {
      const a = Math.min(dims[u] - 1, Math.max(0, ((x + 0.5) / width) * dims[u] - 0.5));
      const a0 = Math.min(dims[u] - 2, Math.floor(a)), fa = a - a0;
      const p = index * stride[n] + a0 * stride[u] + b0 * stride[v];
      const top = scalars[p] * (1 - fa) + scalars[p + stride[u]] * fa;
      const bottom = scalars[p + stride[v]] * (1 - fa) + scalars[p + stride[u] + stride[v]] * fa;
      colorAt(top * (1 - fb) + bottom * fb, rgb);
      const q = (y * width + x) * 4;
      out[q] = rgb[0] * 255;
      out[q + 1] = rgb[1] * 255;
      out[q + 2] = rgb[2] * 255;
      out[q + 3] = 255;
    }
  }
  return out;
}

/** 下の画像に前景を重ねた断面。`painted` は前景を塗った画素数。 */
export function composeOrthoSlice(
  grid: OrthoGrid,
  base: Uint8ClampedArray,
  fusion: SectionFusion,
  /** 前景の断面の色（同じ面なら使い回す）。省けばここで作る。 */
  foreground: ImageData = fusionSectionImage(fusion, grid.section, grid.width, grid.height).image,
): { rgba: Uint8ClampedArray; painted: number } {
  const rgba = new Uint8ClampedArray(base);
  const painted = compositeFusion(rgba, foreground.data, fusion.opacity, fusion.blend);
  return { rgba, painted };
}
