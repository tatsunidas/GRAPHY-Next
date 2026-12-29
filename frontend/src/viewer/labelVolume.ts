/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 3D ROI の**確定計算層**（`fw/3d-viewer-design.md` §8.1）。
 *
 * 3D 画面の格子（表示の体積と同じ。不均等な並びは取り直した等間隔の格子）に載せた `LabelVolume` が
 * メッシュ化・ボクセル化・体積計測の入力。塗り ROI を載せるのは `maskFrames.framesToLabelVolume`。
 *
 * ⚠️ 座標系（要件 11）: 頂点/世界座標は全て**患者 LPS mm**。`vtkImageData` の direction にIOPを載せるが、
 * `vtkImageMarchingCubes` は direction を無視して `origin + index*spacing` で頂点を出す（`roiMesh.ts` で後段補正）。
 * ここでは幾何を正しく保持し、voxel↔world 変換を提供する（`voxelToWorld`/`worldToVoxel`）。
 */
import vtkImageData from "@kitware/vtk.js/Common/DataModel/ImageData";
import vtkDataArray from "@kitware/vtk.js/Common/Core/DataArray";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
type V3 = [number, number, number];

/** 実空間ボリューム幾何（患者 LPS mm）。 */
export interface VolumeGeom {
  /** [nx(=cols), ny(=rows), nz(=slices)] */
  dims: [number, number, number];
  /** [sx(col), sy(row), sz(slice)] mm */
  spacing: [number, number, number];
  /** voxel(0,0,0) の world（= 先頭スライス IPP） */
  origin: [number, number, number];
  /** vtk row-major 3×3。列 = 各 index 軸の単位方向（col0=x, col1=y, col2=z）。 */
  direction: number[];
}

/** 密な実空間 labelmap（3D ROI マスク本体）。 */
export interface LabelVolume {
  geom: VolumeGeom;
  /** 長さ nx*ny*nz。0=背景, >0=前景（segment index）。 */
  data: Uint8Array;
  /** 1 ボクセルの体積 mm³ = sx*sy*sz。 */
  voxelMm3: number;
}

/**
 * 3×3 の向きの行列を転置する（vtk・Cornerstone の並び ↔ {@link VolumeGeom} の並び）。
 * vtk の `get/setDirection` と Cornerstone の `volume.direction` は先頭 3 つが i 軸（行の向き）、次が j 軸、最後が k 軸。
 * `VolumeGeom.direction` は行優先で、軸 b は列 `[d[b], d[3+b], d[6+b]]`。軸に沿ったシリーズでは同じ値になるが、
 * 斜めのシリーズでは境目で入れ替えないと位置がずれる（実データ: 約 1.5° の傾きで面内 15 ボクセル）。
 */
export function transposeDirection(d: ArrayLike<number>): number[] {
  return [d[0], d[3], d[6], d[1], d[4], d[7], d[2], d[5], d[8]];
}

/** LabelVolume（または任意 geom+data）から vtkImageData を組み立てる。 */
export function labelVolumeToImageData(lv: LabelVolume): Any {
  return imageDataFromGeom(lv.geom, lv.data);
}

/** geom + scalar 配列 から vtkImageData を作る（direction 付き）。 */
export function imageDataFromGeom(geom: VolumeGeom, data: ArrayLike<number>): Any {
  const id: Any = vtkImageData.newInstance();
  id.setDimensions(geom.dims[0], geom.dims[1], geom.dims[2]);
  id.setSpacing(geom.spacing[0], geom.spacing[1], geom.spacing[2]);
  id.setOrigin(geom.origin[0], geom.origin[1], geom.origin[2]);
  if (geom.direction && geom.direction.length === 9) {
    id.setDirection(Float32Array.from(transposeDirection(geom.direction)));
  }
  const scalars = vtkDataArray.newInstance({
    numberOfComponents: 1,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    values: data as any,
  });
  id.getPointData().setScalars(scalars);
  return id;
}

/** 同一幾何の空 LabelVolume（メッシュ→ROI ボクセル化の出力先）。 */
export function emptyLabelVolume(geom: VolumeGeom): LabelVolume {
  const [nx, ny, nz] = geom.dims;
  const [sx, sy, sz] = geom.spacing;
  return {
    geom,
    data: new Uint8Array(nx * ny * nz),
    voxelMm3: sx * sy * sz,
  };
}

/** vtkImageData の幾何を VolumeGeom に読み出す（表示 volume から ROI 幾何を得る等）。 */
export function geomFromImageData(imageData: Any): VolumeGeom | null {
  try {
    const dims = imageData.getDimensions() as number[];
    const spacing = imageData.getSpacing() as number[];
    const origin = imageData.getOrigin() as number[];
    let direction = imageData.getDirection() as number[] | undefined;
    if (!dims || dims.length < 3) return null;
    if (!direction || direction.length !== 9) direction = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    return {
      dims: [dims[0], dims[1], dims[2]],
      spacing: [spacing[0], spacing[1], spacing[2]],
      origin: [origin[0], origin[1], origin[2]],
      direction: transposeDirection(direction),
    };
  } catch {
    return null;
  }
}

/** voxel index (i,j,k, 連続値可) → world mm。 */
export function voxelToWorld(geom: VolumeGeom, i: number, j: number, k: number): V3 {
  const { origin: o, spacing: s, direction: d } = geom;
  const lx = i * s[0];
  const ly = j * s[1];
  const lz = k * s[2];
  return [
    o[0] + d[0] * lx + d[1] * ly + d[2] * lz,
    o[1] + d[3] * lx + d[4] * ly + d[5] * lz,
    o[2] + d[6] * lx + d[7] * ly + d[8] * lz,
  ];
}

/** world mm → voxel index (連続値, 丸めなし)。direction は正規直交前提（転置＝逆）。 */
export function worldToVoxel(geom: VolumeGeom, w: V3): V3 {
  const { origin: o, spacing: s, direction: d } = geom;
  const dx = w[0] - o[0];
  const dy = w[1] - o[1];
  const dz = w[2] - o[2];
  // local = R^T · (w - origin)。R^T 行 b = R 列 b = 軸方向 b。
  const l0 = d[0] * dx + d[3] * dy + d[6] * dz;
  const l1 = d[1] * dx + d[4] * dy + d[7] * dz;
  const l2 = d[2] * dx + d[5] * dy + d[8] * dz;
  return [l0 / (s[0] || 1), l1 / (s[1] || 1), l2 / (s[2] || 1)];
}

/** 前景ボクセル数。 */
export function countForeground(lv: LabelVolume): number {
  let n = 0;
  const d = lv.data;
  for (let i = 0; i < d.length; i++) if (d[i] > 0) n++;
  return n;
}

/** 前景ボクセル数 × 1 ボクセルの体積（2D ROI マネージャの Σ³ と同じ定義）。 */
export function voxelVolumeMm3(lv: LabelVolume): number {
  return countForeground(lv) * lv.voxelMm3;
}
