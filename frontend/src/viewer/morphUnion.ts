/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 整形の入力: 選んだ塗り・面の図形を、同じスライスの並びの上で 1 つの前景に合わせる。純関数。 */
import { alignToStack } from "./maskScope";

/** 塗り 1 件。`sourceIds` の各枚の画素が前景かを `isFg` が答える。 */
export interface PaintedPart {
  sourceIds: string[];
  cols: number;
  rows: number;
  isFg: (slice: number, index: number) => boolean;
}

/** 面の図形 1 件（描いた画像と、その画像の画素にした前景）。 */
export interface ShapePart {
  refImageId: string;
  fg: Uint8Array;
}

/** 和（z-major の 0/1）。並びや大きさが合わないものがあれば "series"。 */
export function unionOnStack(
  stack: string[],
  cols: number,
  rows: number,
  painted: readonly PaintedPart[],
  shapes: readonly ShapePart[],
): Uint8Array | "series" {
  const len = cols * rows;
  const out = new Uint8Array(len * stack.length);
  for (const p of painted) {
    const align = p.cols === cols && p.rows === rows ? alignToStack(stack, p.sourceIds) : null;
    if (!align) return "series";
    for (let s = 0; s < stack.length; s++) {
      if (align[s] < 0) continue;
      for (let i = 0; i < len; i++) if (p.isFg(align[s], i)) out[s * len + i] = 1;
    }
  }
  for (const shape of shapes) {
    const s = stack.indexOf(shape.refImageId);
    if (s < 0 || shape.fg.length !== len) return "series";
    for (let i = 0; i < len; i++) if (shape.fg[i]) out[s * len + i] = 1;
  }
  return out;
}
