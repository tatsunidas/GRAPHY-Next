/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 印刷のページ割り付け。長さはすべて紙の上の mm（画面の大きさに依存しない）。

/** 用紙の短辺・長辺（mm）。B 判は JIS の大きさ。 */
export const PAPERS = {
  A4: [210, 297],
  A3: [297, 420],
  B4: [257, 364],
  B5: [182, 257],
  Letter: [215.9, 279.4],
} as const;

export type PaperName = keyof typeof PAPERS;

export const MAX_MARGIN_MM = 40;
export const HEADER_MM = 7;
export const FOOTER_MM = 5;
export const CAPTION_MM = 4.5;
export const GAP_MM = 2;

export interface PrintCellRect {
  /** 何番目の画像か（0 始まり、全ページ通し）。 */
  index: number;
  x: number;
  y: number;
  /** 見出しを含むセル全体の大きさ。画像は下の CAPTION_MM を除いた範囲に収める。 */
  w: number;
  h: number;
}

export interface PrintLayout {
  pageW: number;
  pageH: number;
  margin: number;
  headerH: number;
  footerH: number;
  /** 画像を収める範囲（mm）。 */
  imageW: number;
  imageH: number;
  pages: PrintCellRect[][];
}

export function pageSizeMm(paper: PaperName, landscape: boolean): [number, number] {
  const [short, long] = PAPERS[paper];
  return landscape ? [long, short] : [short, long];
}

/** 割り付けられない指定（行列が正の整数でない・余白が範囲外・セルが潰れる）は null。 */
export function layoutPrint(a: {
  paper: PaperName;
  landscape: boolean;
  marginMm: number;
  rows: number;
  cols: number;
  count: number;
  header: boolean;
}): PrintLayout | null {
  const { rows, cols, count, marginMm } = a;
  if (![rows, cols, count].every((n) => Number.isInteger(n) && n > 0)) return null;
  if (!Number.isFinite(marginMm) || marginMm < 0 || marginMm > MAX_MARGIN_MM) return null;
  const [pageW, pageH] = pageSizeMm(a.paper, a.landscape);
  const headerH = a.header ? HEADER_MM : 0;
  const areaW = pageW - 2 * marginMm;
  const areaH = pageH - 2 * marginMm - headerH - FOOTER_MM;
  const w = (areaW - GAP_MM * (cols - 1)) / cols;
  const h = (areaH - GAP_MM * (rows - 1)) / rows;
  if (w < 5 || h < CAPTION_MM + 5) return null;
  const perPage = rows * cols;
  const pages: PrintCellRect[][] = [];
  for (let index = 0; index < count; index++) {
    const slot = index % perPage;
    if (slot === 0) pages.push([]);
    pages[pages.length - 1].push({
      index,
      x: marginMm + (slot % cols) * (w + GAP_MM),
      y: marginMm + headerH + Math.floor(slot / cols) * (h + GAP_MM),
      w,
      h,
    });
  }
  return { pageW, pageH, margin: marginMm, headerH, footerH: FOOTER_MM, imageW: w, imageH: h - CAPTION_MM, pages };
}

/** 縦横比を保って範囲に収めた大きさ（mm）と、紙の上の実効解像度（画素/インチ）。 */
export function containImage(boxW: number, boxH: number, pixelW: number, pixelH: number): { w: number; h: number; ppi: number } {
  const scale = Math.min(boxW / pixelW, boxH / pixelH);
  const w = pixelW * scale;
  return { w, h: pixelH * scale, ppi: pixelW / (w / 25.4) };
}

/** PNG の data URL から画素数を読む（IHDR）。PNG でなければ null。 */
export function pngSize(dataUrl: string): [number, number] | null {
  const m = /^data:image\/png;base64,([A-Za-z0-9+/]{32})/.exec(dataUrl);
  if (!m) return null;
  const head = atob(m[1]);
  if (head.slice(12, 16) !== "IHDR") return null;
  const u32 = (o: number) => ((head.charCodeAt(o) << 24) | (head.charCodeAt(o + 1) << 16) | (head.charCodeAt(o + 2) << 8) | head.charCodeAt(o + 3)) >>> 0;
  const w = u32(16);
  const h = u32(20);
  return w > 0 && h > 0 ? [w, h] : null;
}
