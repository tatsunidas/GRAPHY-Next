/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * ボリュームの切り取り方（投げ縄の列）の持ち運び。
 *
 * <p>1 回の切り取りは「患者座標（LPS・mm）→ 画面」の行列と投げ縄の多角形で持つ。窓の大きさ・カメラ・
 * ボクセルの並びに依存しないので、別のボリュームにもその幾何を掛けて当てられる。画素と患者の情報は持たない。
 */
import type { VolumeGeom } from "../viewer/labelVolume";
import type { CutMode, ScreenMap } from "./volumeCut";
import type { Runs } from "./volumeSculpt";

/** 投げ縄の切り取り。ファイルに書き出せるのはこれだけ。`kind` の無い旧い記録も投げ縄として読む。 */
export interface LassoOp {
  kind?: "lasso";
  mode: CutMode;
  /** 患者座標 (L,P,S,1) → 画面の同次座標。 */
  map: ScreenMap;
  polygon: [number, number][];
  /** かけた範囲（切る前のボリューム全体に対する区間）。窓の中だけで持ち、ファイルには書かない。 */
  runs?: Runs;
}

/** 3D の ROI（マスク）による切り取り（ファイルには書き出さない）。 */
export interface MaskOp {
  kind: "mask";
  /** roi＝3D の ROI、seg＝保存した DICOM SEG。 */
  source: "roi" | "seg";
  mode: CutMode;
  runs: Runs;
}

/** 骨の除去 1 件の数値（画面の一覧に出す）。 */
export interface BoneOpInfo {
  /** 窓の中の通し番号。 */
  id: number;
  /** 起点（患者座標 LPS・mm）。 */
  seedMm: [number, number, number];
  T: number;
  /** 縁の幅（mm）。 */
  rMm: number;
  filledMl: number;
  /** 守る血管に当たったので除かなかったボクセル数。 */
  protectedKept: number;
  /** 縁の測定で除外した線の本数。 */
  excludedRays: number;
}

/** 骨の除去（ファイルには書き出さない）。 */
export interface BoneOp {
  kind: "bone";
  runs: Runs;
  bone: BoneOpInfo;
}

export type CutOp = LassoOp | MaskOp | BoneOp;

export const isLassoOp = <T extends CutOp>(op: T): op is T & LassoOp => op.kind === undefined || op.kind === "lasso";
export const isBoneOp = <T extends CutOp>(op: T): op is T & BoneOp => op.kind === "bone";

export interface CutSet {
  format: "graphy-3d-cut";
  version: 1;
  geom: VolumeGeom;
  /** 保存したときのボリュームの中心（LPS・mm）。 */
  center: [number, number, number];
  cuts: LassoOp[];
}

export const MAX_SET_BYTES = 2 * 1024 * 1024;
const MAX_CUTS = 100;
const MAX_POINTS = 5000;

const rows = (map: ScreenMap, f: (r: number[]) => number[]): ScreenMap => ({ x: f(map.x), y: f(map.y), w: f(map.w) });
const axes = [0, 1, 2] as const;

/** ボクセル添字の行列を、患者座標の行列にする（direction は正規直交）。 */
export function toLpsMap(map: ScreenMap, { origin, spacing, direction: d }: VolumeGeom): ScreenMap {
  return rows(map, (r) => {
    const l = axes.map((a) => axes.reduce<number>((s, n) => s + (r[n] * d[a * 3 + n]) / spacing[n], 0));
    return [...l, r[3] - axes.reduce<number>((s, a) => s + l[a] * origin[a], 0)];
  });
}

/** 患者座標の行列を、そのボリュームのボクセル添字の行列にする。 */
export function toVoxelMap(map: ScreenMap, { origin, spacing, direction: d }: VolumeGeom): ScreenMap {
  return rows(map, (l) => [
    ...axes.map((n) => axes.reduce<number>((s, a) => s + l[a] * d[a * 3 + n], 0) * spacing[n]),
    l[3] + axes.reduce<number>((s, a) => s + l[a] * origin[a], 0),
  ]);
}

export function volumeCenter({ dims, spacing, origin, direction: d }: VolumeGeom): [number, number, number] {
  const half = axes.map((n) => ((dims[n] - 1) / 2) * spacing[n]);
  const c = axes.map((a) => origin[a] + axes.reduce<number>((s, n) => s + d[a * 3 + n] * half[n], 0));
  return [c[0], c[1], c[2]];
}

export function sameGeom(a: VolumeGeom, b: VolumeGeom): boolean {
  const flat = (g: VolumeGeom) => [...g.dims, ...g.spacing, ...g.origin, ...g.direction];
  const other = flat(b);
  return flat(a).every((v, i) => Math.abs(v - other[i]) < 1e-3);
}

/** 当てる先の患者座標で使える行列にする。`center` は中心どうしを重ねる（平行移動だけ）。 */
export function opsFor(set: CutSet, target: VolumeGeom, align: "center" | "patient"): LassoOp[] {
  if (align === "patient") return set.cuts;
  const dst = volumeCenter(target);
  const shift = axes.map((a) => set.center[a] - dst[a]);
  return set.cuts.map((op) => ({
    ...op,
    map: rows(op.map, (l) => [l[0], l[1], l[2], l[3] + axes.reduce<number>((s, a) => s + l[a] * shift[a], 0)]),
  }));
}

/** 投げ縄だけを書き出す（ROI・骨の除去は含めない）。 */
export function buildCutSet(geom: VolumeGeom, cuts: CutOp[]): CutSet {
  const lasso = cuts.filter(isLassoOp).map(({ runs: _runs, ...op }) => op);
  return { format: "graphy-3d-cut", version: 1, geom, center: volumeCenter(geom), cuts: lasso };
}

const numbers = (v: unknown, n: number): v is number[] => Array.isArray(v) && v.length === n && v.every((x) => Number.isFinite(x));

function validOp(v: unknown): v is LassoOp {
  const op = v as Partial<LassoOp> | null;
  if (!op || (op.kind !== undefined && op.kind !== "lasso") || (op.mode !== "inside" && op.mode !== "outside")) return false;
  if (!op.map || !numbers(op.map.x, 4) || !numbers(op.map.y, 4) || !numbers(op.map.w, 4)) return false;
  const p = op.polygon;
  return Array.isArray(p) && p.length >= 3 && p.length <= MAX_POINTS && p.every((q) => numbers(q, 2));
}

/** 読めなければ null（形式が違う・壊れている・大きすぎる）。 */
export function parseCutSet(text: string): CutSet | null {
  if (text.length > MAX_SET_BYTES) return null;
  let v: Partial<CutSet> | null;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (!v || v.format !== "graphy-3d-cut" || v.version !== 1) return null;
  const g = v.geom;
  if (!g || !numbers(g.dims, 3) || !numbers(g.spacing, 3) || !numbers(g.origin, 3) || !numbers(g.direction, 9)) return null;
  if (!numbers(v.center, 3) || !Array.isArray(v.cuts) || v.cuts.length < 1 || v.cuts.length > MAX_CUTS || !v.cuts.every(validOp)) return null;
  return v as CutSet;
}
