/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// シネマティック（パストレース）で ROI ごとに色・不透明度を変えるための LUT を作る純関数。DOM・WebGL に触らない。
// 1 つの ROI が 1 層（256 段の RGBA）。段は元の LUT と同じ（値の軸）。色・不透明度・可視の変更はこの表だけを作り直せば済む。

export interface LabelStyle {
  /** RGB 0..1。 */
  color: [number, number, number];
  /** 元の不透明度カーブに掛ける倍率（0..1）。 */
  opacity: number;
  visible: boolean;
}

const LUT_SIZE = 256;

/**
 * @param baseLut 元の LUT（256×4 の RGBA 0..255。W/L・不透明度カーブを焼き込み済み）
 * @param styles 番号 1 から順の ROI の見た目
 * @param outsideHide どの ROI でもない所を消すか（可視を外した ROI の層も同じ扱いにする）
 * @returns 256×1×styles.length の RGBA（層 l−1 が番号 l）
 */
export function buildLabelLut(baseLut: Uint8Array, styles: LabelStyle[], outsideHide: boolean): Uint8Array {
  const out = new Uint8Array(LUT_SIZE * 4 * styles.length);
  styles.forEach((s, li) => {
    const o = li * LUT_SIZE * 4;
    if (!s.visible) {
      // 可視を外した ROI の所は「どの ROI でもない所」と同じに描く。
      for (let v = 0; v < LUT_SIZE; v++) {
        out[o + v * 4] = baseLut[v * 4];
        out[o + v * 4 + 1] = baseLut[v * 4 + 1];
        out[o + v * 4 + 2] = baseLut[v * 4 + 2];
        out[o + v * 4 + 3] = outsideHide ? 0 : baseLut[v * 4 + 3];
      }
      return;
    }
    const r = byte(s.color[0] * 255);
    const g = byte(s.color[1] * 255);
    const b = byte(s.color[2] * 255);
    const k = Math.max(0, Math.min(1, Number.isFinite(s.opacity) ? s.opacity : 1));
    for (let v = 0; v < LUT_SIZE; v++) {
      out[o + v * 4] = r;
      out[o + v * 4 + 1] = g;
      out[o + v * 4 + 2] = b;
      out[o + v * 4 + 3] = byte(baseLut[v * 4 + 3] * k);
    }
  });
  return out;
}

function byte(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}
