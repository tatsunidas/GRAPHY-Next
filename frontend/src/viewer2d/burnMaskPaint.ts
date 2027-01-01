/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * AI へ添える表示画像に、匿名化の「焼き込みマスク」（画像ピクセル座標の閉多角形）を塗る。
 *
 * - `masked`: 表示中の画像に当たるマスクを塗った
 * - `none`: この画像に当たるマスクは無い
 * - `not-applied`: マスクはあるのに塗れなかった（元の画像を特定できない表示、座標へ直せない、など）。
 *   呼び出し側は「塗れた」と扱わない。
 */
import type { AnonMaskPolygon, AnonSeriesMask } from "../api";

export type MaskStatus = "masked" | "none" | "not-applied";

/** backend の PolygonRasterizer の推奨と同じ太らせ量（画像の画素）。 */
export const MASK_DILATE_PX = 2;

/**
 * シリーズのマスクのうち、この SOP・フレームに当たる多角形。`sop` が分からなければ null（判定できない）。
 * モザイクのタイルを見せているときは `tileIndex` を渡す。座標の基準（タイル内か、ファイル全体か）が
 * 画像と合わない多角形が当たるときも null。
 */
export function polygonsFor(mask: AnonSeriesMask, sop: string | null, frame: number, tileIndex?: number): AnonMaskPolygon[] | null {
  const rects: AnonMaskPolygon[] = (mask.rects ?? []).map((r) => ({
    xs: [r.x, r.x + r.w, r.x + r.w, r.x],
    ys: [r.y, r.y, r.y + r.h, r.y + r.h],
    sopInstanceUids: [],
    frames: [],
  }));
  const all = [...rects, ...(mask.polygons ?? [])];
  if (all.length === 0) return [];
  if (!sop) return null;
  const ofSop = all.filter((p) => !p.sopInstanceUids?.length || p.sopInstanceUids.includes(sop));
  if (ofSop.some((p) => !!p.mosaicTile !== (tileIndex !== undefined))) return null;
  return ofSop.filter((p) => {
    const frames = p.frames?.length ? p.frames : mask.frames ?? [];
    return frames.length === 0 || frames.includes(tileIndex ?? frame);
  });
}

/** 表示中の画像が、元のどのファイルの何番目のフレームか。`frame` は 0 始まり。 */
export interface ShownImage {
  /** URL が指す元のファイルの SOP。URL から分からなければ null。 */
  sop: string | null;
  /** URL から分からない画像（合成した表示など）の、メタデータの SOP。当たれば塗るが、「マスクが無い」の根拠にはしない。 */
  metadataSop?: string | null;
  frame: number;
  /** ファイルの一部だけを切り出して見せている（モザイクのタイル）。当てられるのはタイル内の座標のマスクだけ。 */
  tile: boolean;
  /** 見せているタイルの番号（0 始まり）。 */
  tileIndex?: number;
}

/** 表示中の画像に塗る多角形。判定できなければ null（`not-applied`）。空は「この画像に当たるマスクは無い」。 */
export function polygonsToPaint(mask: AnonSeriesMask, shown: ShownImage): AnonMaskPolygon[] | null {
  if (shown.tile && shown.tileIndex === undefined) return null;
  const polygons = polygonsFor(mask, shown.sop ?? shown.metadataSop ?? null, shown.frame, shown.tileIndex);
  if (polygons === null) return null;
  const registered = (mask.rects?.length ?? 0) + (mask.polygons?.length ?? 0);
  if (!shown.sop && polygons.length === 0 && registered > 0) return null;
  return polygons;
}

/**
 * 表示の作り方ごとの、塗る多角形。厚みスライス（`slab`）は使う全スライスのぶんを合わせ、1 枚でも判定できなければ null。
 * 断面の切り替え（`reformat`）は元の画像と座標が違うので、範囲が登録されていれば null。元の画像が引けないときも null。
 */
export function polygonsForSources(mask: AnonSeriesMask, kind: "file" | "slab" | "reformat", sources: ShownImage[]): AnonMaskPolygon[] | null {
  if ((mask.rects?.length ?? 0) + (mask.polygons?.length ?? 0) === 0) return [];
  if (kind === "reformat" || sources.length === 0) return null;
  const all = new Map<string, AnonMaskPolygon>();
  for (const source of sources) {
    const polygons = polygonsToPaint(mask, source);
    if (polygons === null) return null;
    for (const p of polygons) all.set(JSON.stringify([p.xs, p.ys]), p);
  }
  return [...all.values()];
}

/** `url`（画面の写し）の上に、画像の画素座標で表した多角形を黒く塗る。`toPx` は画像の画素 → 写しの画素。 */
export async function paintPolygons(
  url: string,
  polygons: AnonMaskPolygon[],
  toPx: (x: number, y: number) => [number, number],
): Promise<string | null> {
  const img = new Image();
  img.src = url;
  await img.decode();
  const out = document.createElement("canvas");
  out.width = img.naturalWidth;
  out.height = img.naturalHeight;
  const ctx = out.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0);
  ctx.fillStyle = "#000";
  ctx.strokeStyle = "#000";
  ctx.lineJoin = "round";
  for (const p of polygons) {
    const pts = p.xs.map((x, i) => toPx(x, p.ys[i]));
    if (pts.length < 3 || pts.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))) return null;
    // 画像 1 画素が写しで何画素か（拡大表示でも太らせ量が画像の画素で同じになるように）
    const [ax, ay] = toPx(p.xs[0], p.ys[0]);
    const [bx, by] = toPx(p.xs[0] + 1, p.ys[0]);
    ctx.lineWidth = Math.max(2, Math.hypot(bx - ax, by - ay) * MASK_DILATE_PX * 2);
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.closePath();
    ctx.fill("evenodd");
    ctx.stroke();
  }
  return out.toDataURL("image/png");
}
