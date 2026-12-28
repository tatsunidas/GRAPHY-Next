/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 画面で囲んだ範囲の画素から窓を決める（純関数）。式は「自動」と同じ（{@link autoWindowFromScalars}）。
 */
import { autoWindowFromScalars, type Win } from "./autoWindow";
import type { ImageRect } from "./overlayPlacement";
import { dataRangeWithoutPadding, type ValueRange } from "./pixelPadding";
import { minWindowWidth } from "../viewer2d/wlScale";

/** 画面の矩形（画像の要素の左上が原点。CSS px）。 */
export interface CanvasBox {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

/**
 * 画素の中心が画面の矩形に入る画素の値。`rect` は画像の画面上の配置（回転・反転・拡大を含む）。
 */
export function pixelsInBox(values: ArrayLike<number>, cols: number, rows: number, rect: ImageRect, box: CanvasBox): number[] {
  const [a, b, c, d] = rect.linear;
  const ux = (a * rect.width) / cols;
  const uy = (b * rect.width) / cols;
  const vx = (c * rect.height) / rows;
  const vy = (d * rect.height) / rows;
  const [x0, x1] = box.x0 <= box.x1 ? [box.x0, box.x1] : [box.x1, box.x0];
  const [y0, y1] = box.y0 <= box.y1 ? [box.y0, box.y1] : [box.y1, box.y0];
  const out: number[] = [];
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const x = rect.left + (i + 0.5) * ux + (j + 0.5) * vx;
      if (x < x0 || x > x1) continue;
      const y = rect.top + (i + 0.5) * uy + (j + 0.5) * vy;
      if (y >= y0 && y <= y1) out.push(values[j * cols + i]);
    }
  }
  return out;
}

/** 1 目盛りの刻みの基準（W/L 調整のスライダーと同じ分割数）。 */
const STEPS = 1000;

/**
 * 範囲の画素の窓。値が一様なら、その値を中心にした最小の幅（「自動」と同じ扱い）。値のある画素が無ければ null。
 */
export function regionWindow(values: ArrayLike<number>, padding?: ValueRange | null): Win | null {
  const range = dataRangeWithoutPadding(values, padding);
  if (!range) return null;
  const integral = Array.prototype.every.call(values, (v: number) => !Number.isFinite(v) || Number.isInteger(v));
  const min = minWindowWidth(integral, range.lo, range.hi, 1, STEPS);
  const w = autoWindowFromScalars(values, undefined, padding);
  return { center: w?.center ?? (range.lo + range.hi) / 2, width: Math.max(min, w?.width ?? range.hi - range.lo) };
}
