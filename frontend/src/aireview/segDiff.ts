/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 2 つの SEG の体積の差（追加・削除）。純関数。
 *
 * <p>同じ画素の格子（行・列・向き・画素間隔・スライス間隔・原点の格子）に乗る場合だけ計算し、
 * それ以外は理由を返す。補間して合わせない。
 */
export type Vec3 = [number, number, number];

export interface SegGrid {
  rows: number;
  columns: number;
  /** ImageOrientationPatient（6 要素）。 */
  iop: number[] | null;
  /** [行の間隔, 列の間隔] mm。 */
  pixelSpacing: [number, number] | null;
  /** 隣り合うスライスの中心間の距離 mm。 */
  sliceSpacing: number | null;
}

export interface SegMask {
  label: string;
  frames: { ipp: Vec3 | null; mask: Uint8Array }[];
}

export interface SegData {
  grid: SegGrid;
  segments: SegMask[];
}

export type DiffReason = "size" | "orientation" | "pixelSpacing" | "sliceSpacing" | "position" | "offGrid" | "duplicate";

export interface LabelDiff {
  label: string;
  beforeMl: number;
  afterMl: number;
  addedMl: number;
  removedMl: number;
}

/** 差の大きいスライス 1 枚（図を描くため）。 */
export interface DiffSlice {
  before: Uint8Array;
  after: Uint8Array;
  changed: number;
}

export type SegDiff =
  | { ok: true; labels: LabelDiff[]; slice: DiffSlice | null; rows: number; columns: number; pixelSpacing: [number, number] }
  | { ok: false; reason: DiffReason };

const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;
const dot = (a: Vec3, b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

function positive(v: number | null | undefined): v is number {
  return typeof v === "number" && Number.isFinite(v) && v > 0;
}

export function diffSegs(before: SegData, after: SegData): SegDiff {
  const a = before.grid;
  const b = after.grid;
  if (a.rows !== b.rows || a.columns !== b.columns) return { ok: false, reason: "size" };
  if (!a.iop || !b.iop || a.iop.length < 6 || b.iop.length < 6 || !a.iop.every((v, i) => near(v, b.iop![i], 1e-4))) {
    return { ok: false, reason: "orientation" };
  }
  const ps = a.pixelSpacing;
  const qs = b.pixelSpacing;
  if (!ps || !qs || !positive(ps[0]) || !positive(ps[1]) || !near(ps[0], qs[0], 1e-4) || !near(ps[1], qs[1], 1e-4)) {
    return { ok: false, reason: "pixelSpacing" };
  }
  const dz = a.sliceSpacing;
  if (!positive(dz) || !positive(b.sliceSpacing) || !near(dz, b.sliceSpacing, 1e-3)) {
    return { ok: false, reason: "sliceSpacing" };
  }
  const row = a.iop.slice(0, 3);
  const col = a.iop.slice(3, 6);
  const normal = [
    row[1] * col[2] - row[2] * col[1],
    row[2] * col[0] - row[0] * col[2],
    row[0] * col[1] - row[1] * col[0],
  ];
  const origin = before.segments.flatMap((s) => s.frames).find((f) => f.ipp)?.ipp;
  if (!origin) return { ok: false, reason: "position" };
  // IPP は DS の丸めを許すが、画素やスライスの一部ぶんのずれは同じ格子とみなさない
  const inPlaneTol = Math.max(0.01, 0.05 * Math.min(ps[0], ps[1]));
  const depthTol = Math.max(0.01, 0.01 * dz);
  const size = a.rows * a.columns;

  /** ラベル → スライス番号 → 画素。 */
  const index = (data: SegData): Map<string, Map<number, Uint8Array>> | DiffReason => {
    const out = new Map<string, Map<number, Uint8Array>>();
    for (const seg of data.segments) {
      const slices = out.get(seg.label) ?? new Map<number, Uint8Array>();
      out.set(seg.label, slices);
      for (const f of seg.frames) {
        if (!f.ipp) return "position";
        if (f.mask.length !== size) return "size";
        const d: Vec3 = [f.ipp[0] - origin[0], f.ipp[1] - origin[1], f.ipp[2] - origin[2]];
        if (!near(dot(d, row), 0, inPlaneTol) || !near(dot(d, col), 0, inPlaneTol)) return "offGrid";
        const depth = dot(d, normal);
        const k = Math.round(depth / dz);
        if (!near(depth, k * dz, depthTol)) return "offGrid";
        const prev = slices.get(k);
        if (prev) {
          // 同じラベルの画素が同じ位置に 2 枚あると、どちらが正しいか決められない
          return "duplicate";
        }
        slices.set(k, f.mask);
      }
    }
    return out;
  };
  const ia = index(before);
  if (typeof ia === "string") return { ok: false, reason: ia };
  const ib = index(after);
  if (typeof ib === "string") return { ok: false, reason: ib };

  // 両方が 1 ラベルなら、名前を変えていても同じ対象として比べる
  if (ia.size === 1 && ib.size === 1) {
    const [name] = ia.keys();
    const [other] = ib.keys();
    if (name !== other) {
      ib.set(name, ib.get(other)!);
      ib.delete(other);
    }
  }

  const ml = (voxels: number) => (voxels * ps[0] * ps[1] * dz) / 1000;
  const empty = new Uint8Array(size);
  let slice: DiffSlice | null = null;
  const labels: LabelDiff[] = [];
  for (const label of new Set([...ia.keys(), ...ib.keys()])) {
    const sa = ia.get(label) ?? new Map<number, Uint8Array>();
    const sb = ib.get(label) ?? new Map<number, Uint8Array>();
    let nBefore = 0, nAfter = 0, added = 0, removed = 0;
    for (const k of new Set([...sa.keys(), ...sb.keys()])) {
      const x = sa.get(k) ?? empty;
      const y = sb.get(k) ?? empty;
      let changed = 0;
      for (let i = 0; i < size; i++) {
        const p = x[i] ? 1 : 0;
        const q = y[i] ? 1 : 0;
        nBefore += p;
        nAfter += q;
        if (q > p) { added++; changed++; } else if (p > q) { removed++; changed++; }
      }
      if (!slice || changed > slice.changed) slice = { before: x, after: y, changed };
    }
    labels.push({ label, beforeMl: ml(nBefore), afterMl: ml(nAfter), addedMl: ml(added), removedMl: ml(removed) });
  }
  return { ok: true, labels, slice, rows: a.rows, columns: a.columns, pixelSpacing: ps };
}
