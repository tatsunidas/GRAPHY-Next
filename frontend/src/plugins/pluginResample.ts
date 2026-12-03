/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * プラグイン host API のリサンプル（H21 の後半）。
 *
 * <p>**cornerstone に依存しない層**にしてある（`regCore` / `regGeometry` と同じ方針）。
 * ブラウザ無しでテストできることが、幾何の正しさを守る唯一の現実的な方法である
 * （`fw/cornerstone-3d-geometry-caveat.md`）。
 */
import type { RegVolume } from "../viewer/regGeometry";
import { resampleToGrid } from "../viewer/gridResample";
import type { Vec3, WorldTransform } from "../viewer/regTransform";
import type { PluginProjectedPoint, PluginVolume, PluginVolumeGrid } from "./pluginTypes";

/** プラグインが持つ形 → 本体の {@link RegVolume}（データはコピーしない）。 */
export function toRegVolume(v: PluginVolume | PluginVolumeGrid, data?: Float32Array): RegVolume {
  return {
    data: data ?? (v as PluginVolume).data,
    dims: [v.dims[0], v.dims[1], v.dims[2]],
    indexToWorld: Float64Array.from(v.indexToWorld),
    worldToIndex: Float64Array.from(v.worldToIndex),
    spacing: [v.spacing[0], v.spacing[1], v.spacing[2]],
  };
}

/**
 * 位置合わせの結果を使って、`source` を `target` の格子へリサンプルする。
 *
 * <p>変換の向きは本体と同じ **fixed(target) world → moving(source) world**（pull-back）。
 * 範囲外は `NaN`（**0 で埋めない**。0 は CT では実在の値で、「視野の外」と区別が付かなくなる）。
 */
export function resamplePluginVolume(
  source: PluginVolume,
  transform: unknown,
  target: PluginVolumeGrid,
): PluginVolume {
  const src = toRegVolume(source);
  const t = (transform ?? null) as WorldTransform | null;
  const [nx, ny, nz] = target.dims;
  const m = Float64Array.from(target.indexToWorld);
  const out = resampleToGrid(src, t, target);
  return {
    ...source,
    data: out,
    dims: [nx, ny, nz],
    spacing: [target.spacing[0], target.spacing[1], target.spacing[2]],
    indexToWorld: [...target.indexToWorld],
    worldToIndex: [...target.worldToIndex],
    ipp: [m[3], m[7], m[11]],
  };
}



/**
 * 位置合わせの結果で、患者 LPS（mm）の点列を写す（H82）。ROI の頂点や重心を別の時点の画像上へ投影する用途。
 *
 * <p>向きは `resamplePluginVolume` と同じ **fixed world → moving world**。**前の時点を fixed、今の時点を moving**
 * にして位置合わせすると、前の時点の点が今の時点の画像上の位置へ写る。**逆変換は提供しない**
 * （変形場には逆が無い。fixed・moving の選び方で足りる）。`transform` が null なら恒等。
 *
 * <p>結果は**候補位置**で、位置合わせの精度（病変位置の誤差 mm）は保証しない。
 */
export function projectPluginPoints(
  transform: unknown,
  points: ReadonlyArray<readonly [number, number, number]>,
  target?: PluginVolumeGrid,
): PluginProjectedPoint[] {
  const t = (transform ?? null) as WorldTransform | null;
  const w2i = target ? Float64Array.from(target.worldToIndex) : null;
  const out: Vec3 = [0, 0, 0];
  return points.map((p) => {
    if (t) t.mapPoint(p[0], p[1], p[2], out);
    else {
      out[0] = p[0];
      out[1] = p[1];
      out[2] = p[2];
    }
    const lps: [number, number, number] = [out[0], out[1], out[2]];
    if (!w2i || !target) return { lps };
    if (!lps.every(Number.isFinite)) return { lps, outOfFov: true };
    const [x, y, z] = lps;
    const i = w2i[0] * x + w2i[1] * y + w2i[2] * z + w2i[3];
    const j = w2i[4] * x + w2i[5] * y + w2i[6] * z + w2i[7];
    const k = w2i[8] * x + w2i[9] * y + w2i[10] * z + w2i[11];
    const [nx, ny, nz] = target.dims;
    const outside = i < -0.5 || i > nx - 0.5 || j < -0.5 || j > ny - 0.5 || k < -0.5 || k > nz - 0.5;
    return { lps, outOfFov: outside };
  });
}
