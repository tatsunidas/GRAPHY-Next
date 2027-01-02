/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * MPR・Slicer の断面へ前景シリーズを写す。画面の画素 → 患者座標 → 前景の添字 の順に引き、
 * 補間は 2D の重ね合わせと同じ式（{@link fusionInterpolate}）を使う。前景の外は NaN（値なし）。
 * 前景が傾いて撮られていても（スライスごとに面内がずれる）、患者座標で引く。
 */
import { Enums } from "@cornerstonejs/core";
import { fusionInterpolate, toImageData, type FusionVolume } from "./fusionEngine";
import { focalSection, type LabelPane } from "./mprMaskOverlay";
import type { Section, Vec3 } from "./mprMaskGeometry";
import type { WorldTransform } from "./regTransform";
import type { ToneRender } from "./toneCurve";
import { fusionBlendCss, type FusionBlend } from "./fusionBlend";

export interface SectionVolume {
  /** 法線の位置の順に並べた前景。 */
  volume: FusionVolume;
  normal: Vec3;
  /** 各スライスの法線の位置（先頭が 0）。 */
  wPos: number[];
  /** 前景の外とみなさない、両端の外側の幅 mm（端のスライスの間隔の半分）。 */
  margin: [number, number];
}

export function prepareSectionVolume(fg: FusionVolume): SectionVolume | null {
  if (!fg.slices.length) return null;
  const r = fg.iop.slice(0, 3), c = fg.iop.slice(3, 6);
  const normal: Vec3 = [r[1] * c[2] - r[2] * c[1], r[2] * c[0] - r[0] * c[2], r[0] * c[1] - r[1] * c[0]];
  const pos = (p: Vec3) => p[0] * normal[0] + p[1] * normal[1] + p[2] * normal[2];
  const slices = [...fg.slices].sort((a, b) => pos(a.ipp) - pos(b.ipp));
  const w0 = pos(slices[0].ipp);
  const wPos = slices.map((s) => pos(s.ipp) - w0);
  const n = wPos.length;
  // 1 枚だけのときは 2D と同じく 5 mm の間隔とみなす
  const first = n > 1 ? wPos[1] - wPos[0] : 5;
  const last = n > 1 ? wPos[n - 1] - wPos[n - 2] : 5;
  return { volume: { ...fg, slices }, normal, wPos, margin: [first / 2, last / 2] };
}

/** 患者座標の点（変換を掛けた後＝前景の座標系）での前景の値。外は NaN。 */
function valueInForeground(s: SectionVolume, x: number, y: number, z: number): number {
  const { volume: fg, normal: n, wPos } = s;
  const p0 = fg.slices[0].ipp;
  const w = (x - p0[0]) * n[0] + (y - p0[1]) * n[1] + (z - p0[2]) * n[2];
  const last = wPos.length - 1;
  if (w < -s.margin[0] || w > wPos[last] + s.margin[1]) return NaN;
  // w を挟むスライス lo と、その先の割合 f
  let lo = 0, hi = last;
  while (lo < hi - 1) {
    const mid = (lo + hi) >> 1;
    if (wPos[mid] <= w) lo = mid;
    else hi = mid;
  }
  const a = fg.slices[lo].ipp, b = fg.slices[hi].ipp;
  const span = wPos[hi] - wPos[lo];
  const f = span > 0 ? Math.min(1, Math.max(0, (w - wPos[lo]) / span)) : 0;
  const dx = x - (a[0] + f * (b[0] - a[0]));
  const dy = y - (a[1] + f * (b[1] - a[1]));
  const dz = z - (a[2] + f * (b[2] - a[2]));
  const iop = fg.iop;
  const u = (dx * iop[0] + dy * iop[1] + dz * iop[2]) / fg.pixelSpacingCol;
  const v = (dx * iop[3] + dy * iop[4] + dz * iop[5]) / fg.pixelSpacingRow;
  return fusionInterpolate(fg, wPos, u, v, w);
}

/** 背景の患者座標の点での前景の値（{@code xf} は背景 → 前景）。 */
export function foregroundValueAt(s: SectionVolume, world: ArrayLike<number>, xf: WorldTransform | null): number {
  const p: Vec3 = [world[0], world[1], world[2]];
  if (xf) xf.mapPoint(p[0], p[1], p[2], p);
  return valueInForeground(s, p[0], p[1], p[2]);
}

/** 断面（画面の画素 (x,y) の中心が origin + (x+0.5)du + (y+0.5)dv）の前景の値。 */
export function sampleForegroundSection(
  s: SectionVolume,
  section: Section,
  width: number,
  height: number,
  xf: WorldTransform | null,
  /** 表示の直前に 1 回だけ掛ける係数（SUV）。 */
  scale = 1,
): Float32Array {
  const out = new Float32Array(width * height);
  const { origin: o, du, dv } = section;
  const p: Vec3 = [0, 0, 0];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      p[0] = o[0] + (x + 0.5) * du[0] + (y + 0.5) * dv[0];
      p[1] = o[1] + (x + 0.5) * du[1] + (y + 0.5) * dv[1];
      p[2] = o[2] + (x + 0.5) * du[2] + (y + 0.5) * dv[2];
      if (xf) xf.mapPoint(p[0], p[1], p[2], p);
      out[y * width + x] = valueInForeground(s, p[0], p[1], p[2]) * scale;
    }
  }
  return out;
}

export interface SectionFusion {
  source: SectionVolume;
  xf: WorldTransform | null;
  /** SUV の係数（校正していなければ 1）。 */
  scale: number;
  window: { center: number; width: number };
  lut: { r: number[]; g: number[]; b: number[] } | null;
  tone: ToneRender | null;
  opacity: number;
  blend: FusionBlend;
}

/** 断面の色（値の無い画素と窓の下限以下は透明。2D と同じ {@link toImageData}）。 */
export function fusionSectionImage(f: SectionFusion, section: Section, width: number, height: number): { image: ImageData; values: Float32Array } {
  const values = sampleForegroundSection(f.source, section, width, height, f.xf, f.scale);
  return { image: toImageData(values, width, height, f.window.center, f.window.width, f.lut, f.tone), values };
}

/** 背景の RGBA に、濃さと重ね方を当てて前景を合成する（CSS の mix-blend-mode＋opacity と同じ式）。重ねた画素数を返す。 */
export function compositeFusion(base: Uint8ClampedArray, fg: Uint8ClampedArray, opacity: number, blend: FusionBlend): number {
  let painted = 0;
  for (let i = 0; i < fg.length; i += 4) {
    if (!fg[i + 3]) continue;
    painted++;
    for (let q = 0; q < 3; q++) {
      const b = base[i + q], f = fg[i + q];
      const mixed = blend === "difference" ? Math.abs(b - f) : blend === "multiply" ? (b * f) / 255 : f;
      base[i + q] = mixed * opacity + b * (1 - opacity);
    }
  }
  return painted;
}

/** MPR の 3 面に前景を重ねる層（操作は受けない）。十字線と注記（SVG）の下に置く。 */
export function attachMprFusionOverlay(panes: LabelPane[], content: () => SectionFusion | null): { redraw(): void; dispose(): void } {
  let frame = 0;
  const EVENTS = [Enums.Events.IMAGE_RENDERED, Enums.Events.CAMERA_MODIFIED] as string[];
  const canvases = panes.map(() => {
    const c = document.createElement("canvas");
    c.dataset.testid = "mpr-fusion-overlay";
    Object.assign(c.style, { position: "absolute", left: "0", top: "0", width: "100%", height: "100%", pointerEvents: "none" });
    return c;
  });
  // 断面と内容が同じ面は描き直さない
  const drawn: Array<{ key: string; content: SectionFusion } | null> = panes.map(() => null);
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(draw);
  };
  const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
  function draw(): void {
    frame = 0;
    panes.forEach((pane, i) => {
      const canvas = canvases[i];
      const host = pane.element.querySelector(".viewport-element");
      // 注記の層（SVG）より後ろに置くと十字線が隠れる。SVG が後からできることがあるので毎回確かめる
      const svg = host?.querySelector(":scope > svg") ?? null;
      if (host && (canvas.parentElement !== host || (svg && svg.compareDocumentPosition(canvas) & Node.DOCUMENT_POSITION_FOLLOWING))) {
        host.insertBefore(canvas, svg);
      }
      const ctx = canvas.getContext("2d");
      const vp = pane.viewport();
      const w = canvas.clientWidth, h = canvas.clientHeight;
      if (!ctx || !vp || !w || !h) return;
      const f = content();
      if (!f) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        canvas.dataset.painted = "0";
        drawn[i] = null;
        return;
      }
      const section = focalSection(vp);
      const key = JSON.stringify([section, w, h]);
      if (drawn[i]?.key === key && drawn[i]?.content === f) return;
      canvas.width = w;
      canvas.height = h;
      canvas.style.opacity = String(f.opacity);
      canvas.style.mixBlendMode = fusionBlendCss(f.blend);
      const { image } = fusionSectionImage(f, section, w, h);
      ctx.putImageData(image, 0, 0);
      let painted = 0;
      for (let k = 3; k < image.data.length; k += 4) if (image.data[k]) painted++;
      canvas.dataset.painted = String(painted);
      canvas.dataset.section = JSON.stringify(section);
      drawn[i] = { key, content: f };
    });
  }
  panes.forEach((pane) => {
    EVENTS.forEach((e) => pane.element.addEventListener(e, schedule));
    observer?.observe(pane.element);
  });
  schedule();
  return {
    redraw: schedule,
    dispose() {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      panes.forEach((pane, i) => {
        EVENTS.forEach((e) => pane.element.removeEventListener(e, schedule));
        canvases[i].remove();
      });
    },
  };
}
