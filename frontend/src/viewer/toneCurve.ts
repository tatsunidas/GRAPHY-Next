/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 階調関数（値を明るさに変える式・表）の選び方と、明るさの計算。
 *
 * - linear: 窓の線形（LINEAR・LINEAR_EXACT）。
 * - sigmoid: 1 / (1 + exp(−4 (x − c) / w))（DICOM PS3.3 C.11.2.1.3.1）。
 * - voilut: VOI LUT Sequence の表（PS3.3 C.11.2.1.1）。
 */
import { lookupLut, type LookupTable } from "./lutTable";
import { rangeFromWindow, windowFromRange, type VoiFunction, type VoiRange } from "./voiFunction";

export type Tone = "linear" | "sigmoid" | "voilut";
/** 利用者の選択。dicom は画像の指定どおり（既定）。 */
export type ToneChoice = "dicom" | Tone;

export interface ToneFacts {
  /** 画像の VOI LUT Function。 */
  readonly fn: VoiFunction;
  /** 読める VOI LUT Sequence がある。 */
  readonly hasLut: boolean;
  /** DICOM の窓（中心・幅）がある。 */
  readonly hasWindow: boolean;
  /** 線形に固定する（カラー LUT の使用中・カラー画像・差分画像）。 */
  readonly locked: boolean;
}

/** 画像の指定による階調。窓と表の両方があれば窓、表しか無ければ表。 */
export function dicomTone(f: ToneFacts): Tone {
  if (f.hasLut && !f.hasWindow) return "voilut";
  return f.fn === "SIGMOID" ? "sigmoid" : "linear";
}

export function resolveTone(choice: ToneChoice, f: ToneFacts): Tone {
  if (f.locked) return "linear";
  if (choice === "dicom" || (choice === "voilut" && !f.hasLut)) return dicomTone(f);
  return choice;
}

/** 範囲 ⇄ 窓の約束（SIGMOID だけ違う）。 */
export function rangeConvention(tone: Tone): VoiFunction {
  return tone === "sigmoid" ? "SIGMOID" : "LINEAR";
}

/** 窓（中心・幅）を保ったまま、範囲を別の約束に直す。同じ約束なら同じ値を返す。 */
export function convertRange(range: VoiRange, from: Tone, to: Tone): VoiRange {
  const a = rangeConvention(from);
  const b = rangeConvention(to);
  if (a === b) return range;
  const w = windowFromRange(range, a);
  return rangeFromWindow(w.center, w.width, b);
}

export function sigmoidUnit(v: number, center: number, width: number): number {
  return 1 / (1 + Math.exp((-4 * (v - center)) / (width > 0 ? width : 1e-12)));
}

/** 表の出力の最大（宣言のビット数）。 */
export function lutOutputMax(lut: LookupTable): number {
  return 2 ** lut.bitsPerEntry - 1;
}

/** 表を引いた明るさ（0..1）。 */
export function voiLutUnit(lut: LookupTable, v: number): number {
  return Math.min(1, lookupLut(lut, v) / lutOutputMax(lut));
}

/** 表が受ける入力の区間。項目が 1 つでも幅を持たせる。 */
export function voiLutDomain(lut: LookupTable): VoiRange {
  const lower = lut.firstValueMapped;
  return { lower, upper: lower + Math.max(1, lut.values.length - 1) };
}

/** 表を色関数の節点 [x, r, g, b, …] にする。区間の外は両端の値になる。 */
export function voiLutNodes(lut: LookupTable): number[] {
  const n = Math.max(2, lut.values.length);
  const out = new Array<number>(n * 4);
  for (let i = 0; i < n; i++) {
    const x = lut.firstValueMapped + i;
    const y = voiLutUnit(lut, x);
    out[i * 4] = x;
    out[i * 4 + 1] = out[i * 4 + 2] = out[i * 4 + 3] = y;
  }
  return out;
}

const SIGMOID_NODES = 1024;

/** 窓（中心・幅）の SIGMOID を色関数の節点にする（2D の描画部品と同じく、明るさを等間隔に取る）。 */
export function sigmoidNodes(center: number, width: number, n = SIGMOID_NODES): number[] {
  const out = new Array<number>(n * 4);
  for (let i = 0; i < n; i++) {
    const y = (i + 1) / (n + 2);
    out[i * 4] = center - (width / 4) * Math.log((1 - y) / y);
    out[i * 4 + 1] = out[i * 4 + 2] = out[i * 4 + 3] = y;
  }
  return out;
}

/** 書き出しなど、画素に焼き込むときの階調。linear は呼び出し側の窓の式を使う。 */
export type ToneRender =
  | { readonly kind: "sigmoid" }
  /** scale は、焼き込む値の単位（SUV など）が表の入力の単位の何倍か。 */
  | { readonly kind: "voilut"; readonly lut: LookupTable; readonly scale?: number };

/** ボリューム表示の色関数の節点。線形で描くとき（VOI LUT は窓が表の区間でないとき）は null。 */
export function volumeToneNodes(tone: ToneRender | null | undefined, center: number, width: number): number[] | null {
  if (!tone) return null;
  if (tone.kind === "sigmoid") return sigmoidNodes(center, width);
  const scale = tone.scale || 1;
  const d = voiLutDomain(tone.lut);
  const near = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b));
  if (!near(center, (scale * (d.lower + d.upper)) / 2) || !near(width, scale * (d.upper - d.lower))) return null;
  return voiLutNodes(tone.lut).map((v, i) => (i % 4 === 0 ? v * scale : v));
}

/** SIGMOID・VOI LUT の明るさ（0..255 の実数）。 */
export function toneGray(tone: ToneRender, v: number, center: number, width: number): number {
  if (tone.kind === "sigmoid") return 255 * sigmoidUnit(v, center, width);
  return 255 * voiLutUnit(tone.lut, v / (tone.scale || 1));
}
