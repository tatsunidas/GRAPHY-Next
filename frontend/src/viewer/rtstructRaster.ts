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

export interface StructureRaster {
  /** スライス番号 → 前景（cols*rows）。 */
  slices: Map<number, Uint8Array>;
  shapes: StructureShape[];
  /** 戻せなかった輪郭の数（種別ごと。非共面の開いた線・未知の種別・点数の不足）。 */
  skippedByType: Record<string, number>;
  /** 参照 SOP が表示中スタックに無く、置き場が決まらなかった輪郭数。 */
  skippedNoSlice: number;
}

/**
 * @param sopToZ  参照 SOPInstanceUID → 表示中スタックのスライス番号
 * @param toImage スライス z の画像で、world(mm) → 画素座標（左上隅が原点、画素 (c,r) は [c,c+1]×[r,r+1]）
 */
export function rasterizeStructure(
  contours: ReadonlyArray<RtStructImportContour>,
  sopToZ: ReadonlyMap<string, number>,
  toImage: (z: number, world: [number, number, number]) => Pt,
  cols: number,
  rows: number,
): StructureRaster {
  const polysByZ = new Map<number, Pt[][]>();
  const shapes: StructureShape[] = [];
  const skippedByType: Record<string, number> = {};
  let skippedNoSlice = 0;
  for (const c of contours) {
    const type = c.geometricType || "CLOSED_PLANAR";
    const n = Math.floor((c.points?.length ?? 0) / 3);
    const kind = type === "POINT" ? "point" : type === "OPEN_PLANAR" ? "line" : null;
    const min = isClosedContourType(type) ? 3 : kind === "line" ? 2 : kind === "point" ? 1 : Infinity;
    if (n < min) {
      skippedByType[type] = (skippedByType[type] ?? 0) + 1;
      continue;
    }
    const z = c.referencedSopInstanceUid ? sopToZ.get(c.referencedSopInstanceUid) : undefined;
    if (z === undefined) {
      skippedNoSlice++;
      continue;
    }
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
  const slices = new Map<number, Uint8Array>();
  for (const [z, polys] of polysByZ) {
    const fg = fillPolygonsEvenOdd(polys, cols, rows);
    if (fg.some((v) => v)) slices.set(z, fg);
  }
  return { slices, shapes, skippedByType, skippedNoSlice };
}
