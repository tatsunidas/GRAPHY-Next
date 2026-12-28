/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 線量を背景の画素格子に載せ、色と等線量線の値にする（描画は `DoseOverlayViewer`）。 */
import { sampleWorld, type RegVolume } from "./regGeometry";
import type { BackgroundSliceMeta } from "./fusionEngine";

export interface DoseViewSettings {
  /** 100% にする線量。null は格子の最大。 */
  reference: number | null;
  /** この割合（%）未満は色を塗らない。 */
  cutoffPercent: number;
  /** 等線量線の割合（%）。 */
  levels: number[];
  /** 消してある等線量線。 */
  hidden: number[];
  wash: boolean;
}

export const DEFAULT_DOSE_VIEW: DoseViewSettings = { reference: null, cutoffPercent: 10, levels: [95, 90, 50], hidden: [], wash: true };

const LEVEL_COLORS: Record<number, string> = { 95: "#ffffff", 90: "#ffd400", 50: "#00e5ff" };
const OTHER_COLORS = ["#ff5ad1", "#7dff6a", "#ff8a3d", "#b79cff"];

export const levelColor = (level: number): string => LEVEL_COLORS[level] ?? OTHER_COLORS[Math.round(level) % OTHER_COLORS.length];

/** 0..1 → 青・水・緑・黄・赤。 */
export function doseColor(t: number): [number, number, number] {
  const v = Math.min(1, Math.max(0, t));
  const f = (c: number) => Math.round(255 * Math.min(1, Math.max(0, 1.5 - Math.abs(4 * v - c))));
  return [f(3), f(2), f(1)];
}

/** 背景の各画素の中心の線量。格子の外は NaN（0 にしない）。 */
export function sampleDoseOnSlice(dose: RegVolume, bg: BackgroundSliceMeta): Float32Array {
  const out = new Float32Array(bg.cols * bg.rows);
  const [rx, ry, rz, cx, cy, cz] = bg.iop;
  for (let j = 0; j < bg.rows; j++) {
    const dy = j * bg.pixelSpacingRow;
    for (let i = 0; i < bg.cols; i++) {
      const dx = i * bg.pixelSpacingCol;
      out[j * bg.cols + i] = sampleWorld(dose, bg.ipp[0] + rx * dx + cx * dy, bg.ipp[1] + ry * dx + cy * dy, bg.ipp[2] + rz * dx + cz * dy);
    }
  }
  return out;
}

/** 色の重ねの RGBA。下限未満と格子の外は透明。 */
export function doseRgba(values: ArrayLike<number>, reference: number, cutoffPercent: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(values.length * 4);
  if (!(reference > 0)) return out;
  const cutoff = (cutoffPercent / 100) * reference;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!(v >= cutoff) || v <= 0) continue;
    const [r, g, b] = doseColor(v / reference);
    out.set([r, g, b, 255], i * 4);
  }
  return out;
}
