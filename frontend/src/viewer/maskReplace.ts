/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * ROI の内外の画素値を置き換えた派生シリーズ: 画面にもビューアにも依存しない処理。
 * マスクは z-major の cols×rows×depth（z はスタックの番号）。奥行きの順と距離は `layout` で渡す。
 */
import { chooseRescale, encodeFrames, framePixelsBase64 } from "./derivedSeriesEncode";
import { frameOfImageId } from "./imageId";
import { signedDistance } from "./roiInterpolate";

export type ReplaceSide = "inside" | "outside";
export type GapFill = "shape" | "or" | "none";

/** 1 つの構造（塗りは segment ごと、図形 ROI はまとめて 1 つ）の前景。 */
export interface MaskStructure {
  name: string;
  fg: Uint8Array;
}

export interface StackLayout {
  cols: number;
  rows: number;
  /** 奥行きの順に並べたスタックの番号。 */
  order: ReadonlyArray<number>;
  /** order の各スライスの法線方向の位置（mm）。 */
  positions: ReadonlyArray<number>;
}

export interface Gap {
  structure: number;
  /** 欠けているスライス（スタックの番号）。 */
  slice: number;
  /** 前後の、前景があるスライス（スタックの番号）。 */
  below: number;
  above: number;
  /** 0=below、1=above。法線方向の距離の比。 */
  t: number;
}

export interface FilledMask {
  /** 欠けを埋めた後の、全構造の和。 */
  fg: Uint8Array;
  /** 形状補間の結果が空になったスライス（スタックの番号）。1 つでもあれば保存しない。 */
  empty: number[];
}

const sliceOf = (fg: Uint8Array, len: number, s: number) => fg.subarray(s * len, (s + 1) * len);

/**
 * 欠け＝構造ごとに、最初と最後の前景スライス（奥行きの順）の間にある前景 0 のスライス。
 * `present` にないスライス（空白埋め）は数えない。端より外は欠けにしない。
 */
export function findGaps(structures: ReadonlyArray<MaskStructure>, layout: StackLayout, present?: ReadonlyArray<boolean>): Gap[] {
  const len = layout.cols * layout.rows;
  const gaps: Gap[] = [];
  structures.forEach((st, structure) => {
    const filled: number[] = []; // order 上の番号
    layout.order.forEach((s, k) => {
      if (sliceOf(st.fg, len, s).includes(1)) filled.push(k);
    });
    for (let n = 0; n + 1 < filled.length; n++) {
      const a = filled[n], b = filled[n + 1];
      for (let k = a + 1; k < b; k++) {
        if (present && !present[layout.order[k]]) continue;
        const span = layout.positions[b] - layout.positions[a];
        gaps.push({
          structure,
          slice: layout.order[k],
          below: layout.order[a],
          above: layout.order[b],
          t: span > 0 ? (layout.positions[k] - layout.positions[a]) / span : 0.5,
        });
      }
    }
  });
  return gaps;
}

/** 欠けを埋めて、全構造の和を作る。元の `structures` は変えない。 */
export function fillGaps(
  structures: ReadonlyArray<MaskStructure>,
  gaps: ReadonlyArray<Gap>,
  layout: StackLayout,
  method: GapFill,
): FilledMask {
  const { cols, rows } = layout;
  const len = cols * rows;
  const depth = layout.order.length;
  const fg = new Uint8Array(len * depth);
  for (const st of structures) for (let i = 0; i < fg.length; i++) if (st.fg[i]) fg[i] = 1;
  const empty = new Set<number>();
  if (method === "none") return { fg, empty: [] };

  const distances = new Map<string, Float64Array>();
  const distanceOf = (structure: number, s: number) => {
    const key = `${structure}:${s}`;
    let d = distances.get(key);
    if (!d) distances.set(key, (d = signedDistance(sliceOf(structures[structure].fg, len, s), cols, rows)));
    return d;
  };
  for (const g of gaps) {
    const out = sliceOf(fg, len, g.slice);
    if (method === "or") {
      const a = sliceOf(structures[g.structure].fg, len, g.below);
      const b = sliceOf(structures[g.structure].fg, len, g.above);
      for (let i = 0; i < len; i++) if (a[i] || b[i]) out[i] = 1;
      continue;
    }
    const da = distanceOf(g.structure, g.below);
    const db = distanceOf(g.structure, g.above);
    let any = false;
    for (let i = 0; i < len; i++) {
      if ((1 - g.t) * da[i] + g.t * db[i] >= 0) {
        out[i] = 1;
        any = true;
      }
    }
    if (!any) empty.add(g.slice);
  }
  return { fg, empty: [...empty].sort((a, b) => a - b) };
}

/** 内側または外側を `value` にした新しい配列を返す。 */
export function replaceValues(values: Float32Array, fg: Uint8Array, side: ReplaceSide, value: number): Float32Array {
  const out = new Float32Array(values.length);
  const inside = side === "inside" ? 1 : 0;
  for (let i = 0; i < values.length; i++) out[i] = (fg[i] ? 1 : 0) === inside ? value : values[i];
  return out;
}

export interface ValueStats {
  min: number;
  max: number;
  integral: boolean;
}

export function addToStats(stats: ValueStats | null, values: Float32Array): ValueStats {
  let { min, max, integral } = stats ?? { min: Infinity, max: -Infinity, integral: true };
  for (const v of values) {
    if (!Number.isFinite(v)) continue;
    if (v < min) min = v;
    if (v > max) max = v;
    if (integral && !Number.isInteger(v)) integral = false;
  }
  return { min, max, integral };
}

export type ValueCheck =
  /** 元の値をそのまま保てる。 */
  | { ok: true; exact: true }
  /** 元から量子化が要る。`errorBound` は保存値の誤差の上限（モダリティ値）。 */
  | { ok: true; exact: false; errorBound: number }
  | { ok: false; reason: "not-a-number" | "integer-range" };

/**
 * 画面の単位で入れた値を、保存する単位（モダリティ値）へ。校正した単位（SUV など）で入れた値は保存単位で整数に
 * ならないので、整数で保存するシリーズでは丸める（元の画素の値を保つため）。
 */
export function toModalityValue(source: ValueStats, display: number, scale: number): { value: number; rounded: boolean } {
  const raw = display / scale;
  if (scale === 1 || !Number.isFinite(raw) || !source.integral || !chooseRescale(source, true).identity) {
    return { value: raw, rounded: false };
  }
  const value = Math.round(raw);
  return { value, rounded: Math.abs(value - raw) > 1e-9 };
}

/** 置換値が、元の値の保存のしかた（そのままか量子化か）を悪くしないかを見る。値はモダリティ値。 */
export function checkValue(source: ValueStats, value: number): ValueCheck {
  if (!Number.isFinite(value)) return { ok: false, reason: "not-a-number" };
  const exactSource = chooseRescale(source, source.integral).identity && source.integral;
  const min = Math.min(source.min, value);
  const max = Math.max(source.max, value);
  const next = chooseRescale({ min, max }, source.integral && Number.isInteger(value));
  if (exactSource) {
    return Number.isInteger(value) && value >= -32768 && value <= 32767
      ? { ok: true, exact: true }
      : { ok: false, reason: "integer-range" };
  }
  return { ok: true, exact: false, errorBound: next.identity ? 0.5 : next.slope / 2 };
}

/** 出力の 1 スライス（スタックの順）。 */
export interface MaskedFrame {
  /** 置き換えた後のモダリティ値。 */
  values: Float32Array;
  imagePositionPatient: number[];
  sourceSopInstanceUid: string | null;
  sourceSopClassUid: string | null;
  /** 元が多フレーム形式のときだけ（1 始まり）。 */
  sourceFrameNumber: number | null;
}

export interface MaskedSeriesInput {
  studyUid: string;
  seriesUid: string;
  seriesDescription: string;
  derivationDescription: string;
  cols: number;
  rows: number;
  pixelSpacing: [number, number];
  sliceThickness: number;
  spacingBetweenSlices: number;
  imageOrientationPatient: number[];
  /** 元の ImageType の値の並び。 */
  sourceImageType: ReadonlyArray<string>;
  frames: ReadonlyArray<MaskedFrame>;
}

const CS_VALUE = /^[A-Z0-9_ ]{1,16}$/;

/**
 * 多フレームのファイル内のフレーム番号（0 始まり）。imageId は、ローダがフレームを選ぶ形（`&frame=N`）と、
 * backend が切り出す形（`/frames/N/file`）の 2 通り。
 */
export function frameIndexOf(imageId: string): number | null {
  const extracted = /\/frames\/(\d+)\/file/.exec(imageId);
  return extracted ? Number(extracted[1]) : frameOfImageId(imageId);
}

/** DERIVED\SECONDARY に、元の値 3 以降を続ける（CS に合わない値の手前で打ち切る）。 */
export function derivedImageType(source: ReadonlyArray<string>): string[] {
  const out = ["DERIVED", "SECONDARY"];
  for (const raw of source.slice(2)) {
    const v = raw.trim();
    if (!CS_VALUE.test(v) || v === "RESLICE") break;
    out.push(v);
  }
  return out;
}

/** `/api/series/derived` の要求。PixelPaddingValue は書かない（置換値は実在する値と区別しない）。 */
export function buildMaskedRequest(input: MaskedSeriesInput) {
  const encoded = encodeFrames(input.frames.map((f) => f.values));
  return {
    studyInstanceUid: input.studyUid,
    seriesInstanceUid: input.seriesUid,
    seriesDescription: input.seriesDescription,
    seriesNumber: null,
    rows: input.rows,
    columns: input.cols,
    pixelSpacing: input.pixelSpacing,
    sliceThickness: input.sliceThickness,
    spacingBetweenSlices: input.spacingBetweenSlices,
    imageOrientationPatient: input.imageOrientationPatient,
    derivationDescription: input.derivationDescription.slice(0, 1024),
    rescaleSlope: encoded.slope,
    rescaleIntercept: encoded.intercept,
    imageType: derivedImageType(input.sourceImageType),
    frames: input.frames.map((f, k) => ({
      instanceNumber: k + 1,
      imagePositionPatient: f.imagePositionPatient,
      pixels: framePixelsBase64(encoded.frames[k]),
      sourceSopInstanceUid: f.sourceSopInstanceUid,
      sourceSopClassUid: f.sourceSopClassUid,
      sourceFrameNumber: f.sourceFrameNumber,
    })),
  };
}

/** 派生シリーズの既定の名前（SeriesDescription は 64 文字まで）。 */
export function maskedSeriesName(
  description: string,
  side: ReplaceSide,
  valueText: string,
  unit: string,
  t: (key: string, vars: { value: string }) => string,
): string {
  const value = unit ? `${valueText} ${unit}` : valueText;
  return `${description} (${t(`roiMgr.replace.name.${side}`, { value })})`.trim().slice(0, 64);
}

/** DerivationDescription（英文）。 */
export function maskDerivationText(o: {
  side: ReplaceSide;
  value: number;
  unit: string;
  roiNames: ReadonlyArray<string>;
  gapSlices: number;
  gapFill: GapFill | null;
}): string {
  const gap = !o.gapSlices
    ? ""
    : o.gapFill === "shape"
      ? `; ${o.gapSlices} slices without ROI filled by shape interpolation (estimated)`
      : o.gapFill === "or"
        ? `; ${o.gapSlices} slices without ROI filled with the union of the neighbours (estimated)`
        : `; ${o.gapSlices} slices without ROI left unfilled`;
  return `Pixels ${o.side} ROI ${o.roiNames.map((n) => `"${n}"`).join(", ")} replaced with ${o.value}${o.unit ? ` ${o.unit}` : ""}${gap} (GRAPHY-Next)`;
}
