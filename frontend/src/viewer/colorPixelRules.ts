/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */

/**
 * 色の画素（RGB・YBR・PALETTE COLOR）を、正しく色に直せるかの判定。純関数だけ。
 *
 * <p>直せないと分かったものは画像を出さず、理由を出す（取り違えた色や真っ黒を出さない）。
 * モノクロの画像はここでは何も言わない。
 */

export interface PaletteHeader {
  /** 記述子の 1 番目の値（エントリ数）。0 は 65536。記述子が無ければ undefined。 */
  entries: Array<number | undefined>;
  /** 赤・緑・青の表の Value Length（バイト）。無ければ undefined。 */
  bytes: Array<number | undefined>;
  /** Segmented Palette Color Lookup Table Data を持つ。 */
  segmented: boolean;
}

export interface ColorPixelHeader {
  photometric: string;
  rows: number;
  columns: number;
  samplesPerPixel: number;
  bitsAllocated: number;
  frames: number;
  /** 非圧縮の Pixel Data の Value Length。圧縮（カプセル化）なら undefined。 */
  pixelBytes?: number;
  palette?: PaletteHeader;
}

export type ColorProblem =
  | { code: "length"; actual: number; expected: number }
  | { code: "oddColumns" }
  | { code: "unsupported" }
  | { code: "paletteMissing" }
  | { code: "paletteSegmented" }
  | { code: "paletteLength"; entries: number; actual: number };

/**
 * 色の表の 1 エントリが何バイトかを、エントリ数と表の実際の長さから決める（PS3.3 C.7.6.3.1.5 の Note）。
 * 記述子の 3 番目の値は、画像では常に 16 と書くことになっていて、実際の詰め方を示さない。
 * 8 bit 詰めでエントリ数が奇数なら、長さは偶数へ 1 バイト詰められる。合わなければ null。
 */
export function paletteEntryBytes(entries: number, bytes: number): 1 | 2 | null {
  if (bytes >= entries * 2) return 2;
  if (bytes === entries || (entries % 2 === 1 && bytes === entries + 1)) return 1;
  return null;
}

/**
 * 16 bit の枠の表の値が 8 bit の範囲にしか無いか。3 色すべてを見る（赤だけでは決められない）。
 * 本当に 16 bit の表が全部 255 以下なら画面はほぼ真っ黒になるので、8 bit の値が入っていると読む。
 */
export function isEightBitTable(tables: ReadonlyArray<ArrayLike<number>>): boolean {
  return tables.every((t) => {
    for (let i = 0; i < t.length; i++) if (t[i] > 255) return false;
    return true;
  });
}

const COLOR = new Set(["RGB", "YBR_FULL", "YBR_FULL_422", "YBR_PARTIAL_422", "YBR_PARTIAL_420", "PALETTE COLOR"]);

export function colorPixelProblem(h: ColorPixelHeader): ColorProblem | null {
  const pi = h.photometric;
  if (!COLOR.has(pi)) return null;
  const frames = Math.max(1, h.frames || 1);
  const pixels = h.rows * h.columns * frames;

  if (pi === "PALETTE COLOR") {
    const p = paletteProblem(h.palette);
    if (p) return p;
    if (h.pixelBytes === undefined) return null;
    const expected = pixels * (h.bitsAllocated === 16 ? 2 : 1);
    return h.pixelBytes < expected ? { code: "length", actual: h.pixelBytes, expected } : null;
  }

  // 圧縮データは復号部品が画素を組み立てる
  if (h.pixelBytes === undefined) return null;
  if (pi === "YBR_PARTIAL_422" || pi === "YBR_PARTIAL_420") return { code: "unsupported" };
  if (pi === "YBR_FULL_422") {
    if (h.bitsAllocated !== 8) return { code: "unsupported" };
    if (h.columns % 2 !== 0) return { code: "oddColumns" };
    // 1 画素 2 バイト。長いのも短いのも、並びを決められない（列数が偶数なので詰めの 1 バイトは出ない）
    const expected = pixels * 2;
    return h.pixelBytes === expected ? null : { code: "length", actual: h.pixelBytes, expected };
  }
  if (h.samplesPerPixel !== 3) return null;
  const expected = pixels * 3 * (h.bitsAllocated === 16 ? 2 : 1);
  return h.pixelBytes < expected ? { code: "length", actual: h.pixelBytes, expected } : null;
}

function paletteProblem(p: PaletteHeader | undefined): ColorProblem | null {
  if (!p) return { code: "paletteMissing" };
  if (p.bytes.some((b) => b === undefined)) {
    return p.segmented ? { code: "paletteSegmented" } : { code: "paletteMissing" };
  }
  if (p.entries.some((e) => e === undefined)) return { code: "paletteMissing" };
  const widths = p.bytes.map((b, i) => paletteEntryBytes(p.entries[i]!, b!));
  const bad = widths.findIndex((w) => w === null || w !== widths[0]);
  return bad < 0 ? null : { code: "paletteLength", entries: p.entries[bad]!, actual: p.bytes[bad]! };
}
