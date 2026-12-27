/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * DICOM の表（LUT Descriptor・LUT Data）の読み取りと表引き（DICOM PS3.3 C.11.1.1）。Modality LUT と VOI LUT で共通の形。
 *
 * <ul>
 *   <li>LUT Descriptor の 1 番目は項目数（0 は 65536）、2 番目は表の先頭に写す入力値（型は入力の符号に従う）、
 *       3 番目は 1 項目のビット数。</li>
 *   <li>表の中身（出力値）は符号なし。</li>
 *   <li>8 bit の表は、1 項目 1 byte で詰めた形と、1 項目を 16 bit の語に入れた形の 2 通りを受ける（長さで見分ける）。</li>
 *   <li>先頭に写す値より小さい入力は先頭の項目、項目の数を超える入力は末尾の項目になる。</li>
 * </ul>
 */

export interface LookupTable {
  /** 表の先頭の項目に写す入力値。 */
  readonly firstValueMapped: number;
  readonly bitsPerEntry: number;
  /** 出力値。長さが項目数（1..65536）。 */
  readonly values: Uint16Array;
}

export type LutParseError = "descriptor" | "noData" | "shortData";

export type LutParseResult = { ok: true; lut: LookupTable } | { ok: false; error: LutParseError };

/**
 * @param descriptor LUT Descriptor の 3 値。16 bit の語を符号なし・符号つきのどちらで読んだ値でもよい。
 * @param data LUT Data の byte 列（little endian）。
 * @param signedInput 入力（格納値）が符号つきか。
 */
export function parseLut(
  descriptor: readonly (number | undefined)[] | null | undefined,
  data: Uint8Array | null | undefined,
  signedInput: boolean,
): LutParseResult {
  const d = descriptor ?? [];
  if (d.length < 3 || !d.slice(0, 3).every((v) => Number.isInteger(v))) return { ok: false, error: "descriptor" };
  const entries = (d[0]! & 0xffff) || 65536;
  const raw = d[1]! & 0xffff;
  const firstValueMapped = signedInput && raw >= 0x8000 ? raw - 0x10000 : raw;
  const bitsPerEntry = d[2]!;
  if (bitsPerEntry < 8 || bitsPerEntry > 16) return { ok: false, error: "descriptor" };
  if (!data || data.length === 0) return { ok: false, error: "noData" };

  const values = new Uint16Array(entries);
  if (data.length >= entries * 2) {
    // 1 項目 = 16 bit の語。8 bit の表は下位 byte。
    const mask = bitsPerEntry === 8 ? 0xff : 0xffff;
    for (let i = 0; i < entries; i++) values[i] = (data[2 * i] | (data[2 * i + 1] << 8)) & mask;
  } else if (bitsPerEntry === 8 && data.length >= entries) {
    values.set(data.subarray(0, entries));
  } else {
    return { ok: false, error: "shortData" };
  }
  return { ok: true, lut: { firstValueMapped, bitsPerEntry, values } };
}

/** 入力値が引く項目の位置。常に 0..entries-1。 */
export function lutIndex(firstValueMapped: number, entries: number, v: number): number {
  const i = Math.round(v) - firstValueMapped;
  if (!(i > 0)) return 0; // NaN も先頭
  return i >= entries ? entries - 1 : i;
}

export function lookupLut(lut: LookupTable, v: number): number {
  return lut.values[lutIndex(lut.firstValueMapped, lut.values.length, v)];
}

/**
 * 入力の区間 [lo, hi]（整数）の出力値の区間。区間の外の入力（表の範囲内と、そのすぐ外）にも同じ区間の出力値があれば、
 * 出力の値では区別できないので null。
 */
export function lutOutputRange(lut: LookupTable, lo: number, hi: number): { lo: number; hi: number } | null {
  const from = Math.max(Math.round(lo), -0x8000);
  const to = Math.min(Math.round(hi), 0xffff);
  if (from > to) return null;
  let outLo = Infinity;
  let outHi = -Infinity;
  for (let s = from; s <= to; s++) {
    const v = lookupLut(lut, s);
    if (v < outLo) outLo = v;
    if (v > outHi) outHi = v;
  }
  const first = lut.firstValueMapped;
  const last = first + lut.values.length - 1;
  for (let s = first; s <= last; s++) {
    if (s >= from && s <= to) continue;
    const v = lookupLut(lut, s);
    if (v >= outLo && v <= outHi) return null;
  }
  return { lo: outLo, hi: outHi };
}
