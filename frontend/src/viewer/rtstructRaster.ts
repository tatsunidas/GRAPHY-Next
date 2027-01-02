/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * RTSTRUCT の 1 構造（輪郭群）を、スライスごとの塗りつぶしに直す純関数。
 *
 * 穴は別の閉輪郭として入っている（本アプリの書き出しも同じ）。そのため輪郭ごとに塗って足し合わせる
 * （OR）と穴が埋まってしまう。同じスライスの閉輪郭をまとめて画素中心の偶奇判定で塗り、穴を穴のまま戻す。
 */
import type { RtStructImportContour } from "../api";
import { fillPolygonsEvenOdd, type Pt } from "./maskContour";

/** 塗りにできる種別。XOR も閉じた多角形で、内外の組み合わせは偶奇判定と同じになる。 */
export const isClosedContourType = (type: string | null | undefined): boolean => {
  const t = type || "CLOSED_PLANAR";
  return t === "CLOSED_PLANAR" || t === "CLOSEDPLANAR_XOR";
};

/** 塗りではなく注釈（点・折れ線）として戻す輪郭。点は患者座標 mm。 */
export interface StructureShape {
  z: number;
  kind: "point" | "line";
  points: [number, number, number][];
}

/** 表示中の並びの 1 枚。 */
export interface ContourSlice {
  sop: string | null;
  /** 複数フレームの画像のフレーム番号（1 始まり）。1 フレームの画像は null。 */
  frameNumber: number | null;
  /** モザイクのタイル（frameNumber はファイルのフレーム番号ではない）。 */
  tile?: boolean;
  /** 画像の面。位置か向きの記録が無ければ null。 */
  plane: { ipp: ArrayLike<number>; rowCosines: ArrayLike<number>; columnCosines: ArrayLike<number>; tolMm: number } | null;
}

export type ContourReject = "noSlice" | "frameNotShown" | "frameUnknown" | "noGeometry";

/** 点がすべて面の上にあるか。 */
function onPlane(plane: ContourSlice["plane"], points: ArrayLike<number>): boolean {
  if (!plane) return false;
  const { ipp, rowCosines: r, columnCosines: c, tolMm } = plane;
  const n = [r[1] * c[2] - r[2] * c[1], r[2] * c[0] - r[0] * c[2], r[0] * c[1] - r[1] * c[0]];
  for (let i = 0; i + 2 < points.length; i += 3) {
    const d = (points[i] - ipp[0]) * n[0] + (points[i + 1] - ipp[1]) * n[1] + (points[i + 2] - ipp[2]) * n[2];
    if (!(Math.abs(d) <= tolMm)) return false;
  }
  return true;
}

/**
 * 輪郭を置くスライス。複数フレームの画像は全フレームが同じ SOP なので、フレーム番号で当て、
 * 番号が無ければ輪郭の点が面に載るフレームが 1 枚だけのときに当てる。
 */
export function placeContour(
  contour: RtStructImportContour,
  slices: ReadonlyArray<ContourSlice>,
): { z: number[] } | { reject: ContourReject } {
  const same = slices.flatMap((s, z) => (s.sop && s.sop === contour.referencedSopInstanceUid ? [z] : []));
  if (!same.length) return { reject: "noSlice" };
  let hits: number[];
  if (same.length === 1 && slices[same[0]].frameNumber === null) {
    hits = same;
  } else {
    const numbers = contour.referencedFrameNumbers;
    if (numbers?.length && !same.some((z) => slices[z].tile)) {
      hits = same.filter((z) => numbers.includes(slices[z].frameNumber ?? 1));
      if (!hits.length) return { reject: "frameNotShown" };
      // 1 つの輪郭が複数のフレームを指すときは、輪郭の面にあるものに置く
      if (hits.length > 1) hits = hits.filter((z) => onPlane(slices[z].plane, contour.points));
    } else {
      hits = same.filter((z) => onPlane(slices[z].plane, contour.points));
      if (hits.length > 1) hits = [];
    }
    if (!hits.length) return { reject: "frameUnknown" };
  }
  // 位置の記録が無い画像では、患者座標を画素へ直せない
  return hits.every((z) => slices[z].plane) ? { z: hits } : { reject: "noGeometry" };
}

export interface StructureRaster {
  /** スライス番号 → 前景（cols*rows）。 */
  slices: Map<number, Uint8Array>;
  shapes: StructureShape[];
  /** 戻せなかった輪郭の数（種別ごと。非共面の開いた線・未知の種別・点数の不足）。 */
  skippedByType: Record<string, number>;
  /** 置き場が決まらなかった輪郭数（理由ごと。`noSlice` は参照 SOP が表示中スタックに無い）。 */
  rejected: Record<ContourReject, number>;
}

/**
 * @param stack   表示中の並び
 * @param toImage スライス z の画像で、world(mm) → 画素座標（左上隅が原点、画素 (c,r) は [c,c+1]×[r,r+1]）
 */
export function rasterizeStructure(
  contours: ReadonlyArray<RtStructImportContour>,
  stack: ReadonlyArray<ContourSlice>,
  toImage: (z: number, world: [number, number, number]) => Pt,
  cols: number,
  rows: number,
): StructureRaster {
  const polysByZ = new Map<number, Pt[][]>();
  const shapes: StructureShape[] = [];
  const skippedByType: Record<string, number> = {};
  const rejected: Record<ContourReject, number> = { noSlice: 0, frameNotShown: 0, frameUnknown: 0, noGeometry: 0 };
  for (const c of contours) {
    const type = c.geometricType || "CLOSED_PLANAR";
    const n = Math.floor((c.points?.length ?? 0) / 3);
    const kind = type === "POINT" ? "point" : type === "OPEN_PLANAR" ? "line" : null;
    const min = isClosedContourType(type) ? 3 : kind === "line" ? 2 : kind === "point" ? 1 : Infinity;
    if (n < min) {
      skippedByType[type] = (skippedByType[type] ?? 0) + 1;
      continue;
    }
    const placed = placeContour(c, stack);
    if ("reject" in placed) {
      rejected[placed.reject]++;
      continue;
    }
    for (const z of placed.z) {
      if (kind) {
        const points: [number, number, number][] = [];
        for (let i = 0; i < (kind === "point" ? 1 : n); i++) points.push([c.points[3 * i], c.points[3 * i + 1], c.points[3 * i + 2]]);
        shapes.push({ z, kind, points });
        continue;
      }
      const poly: Pt[] = [];
      for (let i = 0; i + 2 < c.points.length; i += 3) poly.push(toImage(z, [c.points[i], c.points[i + 1], c.points[i + 2]]));
      const list = polysByZ.get(z) ?? [];
      list.push(poly);
      polysByZ.set(z, list);
    }
  }
  const slices = new Map<number, Uint8Array>();
  for (const [z, polys] of polysByZ) {
    const fg = fillPolygonsEvenOdd(polys, cols, rows);
    if (fg.some((v) => v)) slices.set(z, fg);
  }
  return { slices, shapes, skippedByType, rejected };
}
