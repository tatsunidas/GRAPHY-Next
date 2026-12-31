/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 名前を付けて保存する切り抜きの箱、箱の数値の受け渡し、点や縁の帯から箱を作る計算。 */
import { validateBox, type ContinuousPlanes, type PatientBox, type Vec } from "./patientBox";

export interface SavedBox extends PatientBox {
  id: string;
  label: string;
  studyUid: string;
  seriesUid: string;
  updatedAt: string;
}

const isVec = (v: unknown): v is Vec => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x));

/** 中身を確かめて箱にする。壊れていれば null。 */
export function sanitizeBox(value: unknown): PatientBox | null {
  const v = value as Partial<PatientBox> | null;
  if (!v || typeof v !== "object" || !isVec(v.center) || !isVec(v.size)) return null;
  if (!Array.isArray(v.axes) || v.axes.length !== 3 || !v.axes.every(isVec)) return null;
  const box: PatientBox = {
    center: [...v.center],
    size: [...v.size],
    axes: [[...v.axes[0]], [...v.axes[1]], [...v.axes[2]]],
    frameOfReferenceUid: typeof v.frameOfReferenceUid === "string" ? v.frameOfReferenceUid : null,
  };
  return validateBox(box) ? box : null;
}

export function sanitizeSavedBox(value: unknown): SavedBox | null {
  const v = value as Partial<SavedBox> | null;
  const box = sanitizeBox(value);
  if (!box || typeof v?.id !== "string" || !v.id) return null;
  const text = (s: unknown) => (typeof s === "string" ? s : "");
  return { ...box, id: v.id, label: text(v.label), studyUid: text(v.studyUid), seriesUid: text(v.seriesUid), updatedAt: text(v.updatedAt) };
}

/** 保存の競合で混ぜる: 同じ id は新しい方（同時刻はローカル）、消した id は除く。 */
export function mergeBoxes(remote: SavedBox[], local: SavedBox[], buried: ReadonlySet<string>): SavedBox[] {
  const byId = new Map(remote.map((b) => [b.id, b]));
  for (const l of local) {
    const r = byId.get(l.id);
    byId.set(l.id, r && r.updatedAt > l.updatedAt ? r : l);
  }
  for (const id of buried) byId.delete(id);
  return [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

const CLIPBOARD_TYPE = "graphy.box";

export function boxToText(box: PatientBox): string {
  return JSON.stringify({ type: CLIPBOARD_TYPE, center: box.center, size: box.size, axes: box.axes, frameOfReferenceUid: box.frameOfReferenceUid });
}

export type ParsedBoxText = { ok: true; box: PatientBox } | { ok: false; reason: "format" | "frame" };

/** 貼り付けた文字を箱にする。座標系（Frame of Reference）が違う箱は、同じ場所を指さないので断る。 */
export function boxFromText(text: string, forUid: string | null): ParsedBoxText {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, reason: "format" };
  }
  const box = (raw as { type?: unknown } | null)?.type === CLIPBOARD_TYPE ? sanitizeBox(raw) : null;
  if (!box) return { ok: false, reason: "format" };
  if (!forUid || box.frameOfReferenceUid !== forUid) return { ok: false, reason: "frame" };
  return { ok: true, box };
}

const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/**
 * 点をすべて囲む箱（向きは `axes`）。余白は両側に足す。幅が 0 の軸は `minSize` にする
 * （`widened` が真）。点が無ければ null。
 */
export function boxAroundPoints(
  points: ReadonlyArray<Vec>,
  axes: PatientBox["axes"],
  marginMm: number,
  minSize: Vec,
  frameOfReferenceUid: string | null,
): { box: PatientBox; widened: boolean } | null {
  if (!points.length || !(marginMm >= 0)) return null;
  let widened = false;
  const ranges = axes.map((axis, a) => {
    const at = points.map((p) => dot(p, axis));
    const lo = Math.min(...at) - marginMm;
    const hi = Math.max(...at) + marginMm;
    const size = hi - lo > 1e-6 ? hi - lo : minSize[a];
    if (!(hi - lo > 1e-6)) widened = true;
    return { mid: (lo + hi) / 2, size };
  });
  // 軸は直交の単位ベクトルなので、中心は軸ごとの座標を足し戻すだけでよい。
  const center = [0, 1, 2].map((r) => ranges.reduce((s, x, a) => s + x.mid * axes[a][r], 0)) as Vec;
  return { box: { center, size: ranges.map((x) => x.size) as Vec, axes, frameOfReferenceUid }, widened };
}

/**
 * 縁の一定値の帯を落とした範囲 [i0, i1, j0, j1, k0, k1]。いちばん外の面が 1 つの値だけでできていれば
 * その値を帯の値とし、同じ値だけの面を 6 方向から削る。帯が無ければ全体、全部が帯でも全体を返す。
 */
export function extentWithoutBorder(data: ArrayLike<number>, dims: readonly [number, number, number]): ContinuousPlanes {
  const full = [0, dims[0] - 1, 0, dims[1] - 1, 0, dims[2] - 1] as ContinuousPlanes;
  const ext = [...full] as ContinuousPlanes;
  const uniform = (face: number, value: number | null): number | null => {
    const axis = face >> 1;
    const range = [0, 1, 2].map((a) => (a === axis ? [ext[face], ext[face]] : [ext[2 * a], ext[2 * a + 1]]));
    let found = value;
    for (let k = range[2][0]; k <= range[2][1]; k++) {
      for (let j = range[1][0]; j <= range[1][1]; j++) {
        for (let i = range[0][0]; i <= range[0][1]; i++) {
          const v = data[(k * dims[1] + j) * dims[0] + i];
          if (found === null) found = v;
          else if (!Object.is(v, found)) return null;
        }
      }
    }
    return found;
  };
  let border: number | null = null;
  for (let face = 0; face < 6 && border === null; face++) border = uniform(face, null);
  if (border === null) return full;
  for (let changed = true; changed; ) {
    changed = false;
    for (let face = 0; face < 6; face++) {
      if (uniform(face, border) === null) continue;
      if (ext[face - (face % 2)] === ext[face - (face % 2) + 1]) return full;
      ext[face] += face % 2 ? -1 : 1;
      changed = true;
    }
  }
  return ext;
}
