/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * AI が生成した画像を書き出す画像（PNG・JPEG・TIFF・動画・印刷）に入れる「AI GENERATED」の帯。
 * DICOM の画素と数値のままの書き出しには入れない（画素の値を変えない）。
 * フォントの読み込みに依らず同じ形になるよう、字形を持つ。
 */
import type { Raster } from "./imageExport";

export const AI_STAMP_TEXT = "AI GENERATED";

/** 5×7 の字形（1 行 = 5 ビット）。 */
const GLYPHS: Record<string, number[]> = {
  A: [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  D: [0x1e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1e],
  E: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
  G: [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0f],
  I: [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  N: [0x11, 0x19, 0x19, 0x15, 0x13, 0x13, 0x11],
  R: [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
  T: [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  " ": [0, 0, 0, 0, 0, 0, 0],
};
export const STAMP_RGB: [number, number, number] = [255, 216, 0];

export interface Rect { x: number; y: number; w: number; h: number }

/** 画像の上の中央に置く帯（黒）と、字の矩形（黄）。画像の幅のおよそ 4 割を超えない大きさ。 */
export function aiStampRects(width: number): { box: Rect; dots: Rect[] } {
  const cells = AI_STAMP_TEXT.length * 6 - 1;
  const s = Math.max(1, Math.floor((width * 0.4) / cells));
  const w = cells * s;
  const left = Math.max(0, Math.floor((width - w) / 2));
  const top = 2 * s;
  const dots: Rect[] = [];
  [...AI_STAMP_TEXT].forEach((ch, i) => {
    GLYPHS[ch].forEach((bits, row) => {
      for (let col = 0; col < 5; col++) {
        if (bits & (0x10 >> col)) dots.push({ x: left + (i * 6 + col) * s, y: top + row * s, w: s, h: s });
      }
    });
  });
  return { box: { x: left - s, y: top - s, w: w + 2 * s, h: 9 * s }, dots };
}

/** 帯を入れた RGB の画素（入力は変えない）。 */
export function stampRaster(r: Raster): Raster {
  const data = new Uint8Array(r.width * r.height * 3);
  for (let i = 0; i < r.width * r.height; i++) {
    for (let c = 0; c < 3; c++) data[i * 3 + c] = r.data[r.channels === 1 ? i : i * 3 + c];
  }
  const fill = (q: Rect, rgb: [number, number, number]) => {
    for (let y = Math.max(0, q.y); y < Math.min(r.height, q.y + q.h); y++) {
      for (let x = Math.max(0, q.x); x < Math.min(r.width, q.x + q.w); x++) data.set(rgb, (y * r.width + x) * 3);
    }
  };
  const { box, dots } = aiStampRects(r.width);
  fill(box, [0, 0, 0]);
  dots.forEach((d) => fill(d, STAMP_RGB));
  return { data, width: r.width, height: r.height, channels: 3 };
}

/** canvas の今の座標系で、幅 {@code width} の画像の上に帯を描く。 */
export function drawAiStamp(ctx: CanvasRenderingContext2D, width: number): void {
  const { box, dots } = aiStampRects(Math.round(width));
  ctx.save();
  ctx.fillStyle = "#000";
  ctx.fillRect(box.x, box.y, box.w, box.h);
  ctx.fillStyle = `rgb(${STAMP_RGB.join(",")})`;
  dots.forEach((d) => ctx.fillRect(d.x, d.y, d.w, d.h));
  ctx.restore();
}

/** canvas の写しに帯を入れた PNG。 */
export function stampedCanvasUrl(source: HTMLCanvasElement): string {
  const out = document.createElement("canvas");
  out.width = source.width;
  out.height = source.height;
  const ctx = out.getContext("2d")!;
  ctx.drawImage(source, 0, 0);
  drawAiStamp(ctx, out.width);
  return out.toDataURL("image/png");
}

/** 画像（dataURL）に帯を入れた PNG。 */
export async function stampDataUrl(url: string): Promise<string> {
  const img = new Image();
  img.src = url;
  await img.decode();
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  canvas.getContext("2d")!.drawImage(img, 0, 0);
  return stampedCanvasUrl(canvas);
}

/** このタイル（またはその中の要素）は、AI が生成した画像を表示している。 */
export function isAiStampedTile(el: Element | null | undefined): boolean {
  return !!el?.closest("[data-tile-id]")?.querySelector("[data-ai-stamp]");
}
