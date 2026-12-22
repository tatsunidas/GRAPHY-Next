/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 内視鏡の表示で「内腔を透明に、壁を不透明に」する境目。純関数。
 * 空気の内腔（気道・大腸）は境目より低い値が透明、造影された内腔（血管）は境目より高い値が透明。
 */
import { makeWorldSampler, type ResliceVolume, type Vec3 } from "../viewer/reslice";
import type { VtkOpacityPoint } from "../viewer/vtkVolumeView";

export type LumenKind = "air" | "contrast";
export interface Lumen {
  kind: LumenKind;
  /** 境目の値（CT なら HU）。 */
  threshold: number;
}

/** 軟部組織の代表値（HU）。内腔の値との中間を、壁の境目（半値）とする。 */
export const SOFT_TISSUE = 40;

/**
 * 経路の上の値（中央値）から、内腔の種類と境目を決める。境目は、内腔の値と軟部組織の値の中間（半値）。
 * 内腔が軟部組織より低ければ空気、高ければ造影。経路が無い・値が読めないときは null。
 */
export function suggestLumen(vol: ResliceVolume, path: Vec3[]): Lumen | null {
  if (path.length === 0) return null;
  const sample = makeWorldSampler(vol, "linear");
  const values = path.map((p) => sample(p)).filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (values.length === 0) return null;
  const median = values[Math.floor(values.length / 2)];
  return { kind: median < SOFT_TISSUE ? "air" : "contrast", threshold: Math.round((median + SOFT_TISSUE) / 2) };
}

/** 境目のまわりで 0→1（空気）／1→0（造影）に変わる不透明度。幅は、値の範囲の 2%（少なくとも 1）。 */
export function lumenOpacity(l: Lumen, range: [number, number]): VtkOpacityPoint[] {
  const half = Math.max(1, (range[1] - range[0]) * 0.01);
  const [lo, hi] = l.kind === "air" ? [0, 1] : [1, 0];
  return [
    { value: Math.min(range[0], l.threshold - half) - 1, opacity: lo },
    { value: l.threshold - half, opacity: lo },
    { value: l.threshold + half, opacity: hi },
    { value: Math.max(range[1], l.threshold + half) + 1, opacity: hi },
  ];
}

/** 壁の色の候補（#rrggbb）。gray は色を付けない（濃淡のまま）。 */
export const WALL_COLORS: { key: string; hex: string | null }[] = [
  { key: "gray", hex: null },
  { key: "mucosa", hex: "#f0a59a" },
  { key: "skin", hex: "#e8c4a0" },
  { key: "bone", hex: "#f2ead2" },
  { key: "blue", hex: "#8fb8ff" },
];

/** 黒 → 指定の色 の 256 段の LUT（明るさの付き方は濃淡のときと同じで、色みだけが付く）。色が読めなければ null。 */
export function wallLut(hex: string | null): { r: number[]; g: number[]; b: number[] } | null {
  const m = hex ? /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex) : null;
  if (!m) return null;
  const ramp = (c: string) => Array.from({ length: 256 }, (_, i) => Math.round((parseInt(c, 16) * i) / 255));
  return { r: ramp(m[1]), g: ramp(m[2]), b: ramp(m[3]) };
}
