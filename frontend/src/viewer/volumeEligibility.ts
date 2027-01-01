/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * ボリュームを作ってよいか、画素の間隔をどこから取るかを決める**ただ 1 つの場所**（純ロジック）。
 *
 * <p>画素の間隔が無いシリーズに 1 mm を当てて組むと、形が歪み、mm の値に意味が無くなる。MPR・3D・Slicer・
 * Curved MPR・仮想内視鏡・位置合わせは、組む前にここの判定を通る（画面と保存への配線は `volumeSpacingGate.ts`）。
 */

/** 画素の間隔（mm／画素）。row = 縦（行方向）、col = 横（列方向）。DICOM の PixelSpacing は [row, col]。 */
export interface PixelSpacingMm {
  row: number;
  col: number;
}

export type RefusalReason = "video" | "noPosition" | "cancelled" | "noSpacing";

export type VolumeDecision =
  | { kind: "refuse"; reason: "video" | "noPosition" }
  | { kind: "proceed"; source: "device" | "dicom"; spacing: PixelSpacingMm }
  | { kind: "proceed"; source: "manual"; spacing: PixelSpacingMm }
  | { kind: "ask" };

export interface EligibilityInput {
  isVideo: boolean;
  /** すべてのスライスに ImagePositionPatient と ImageOrientationPatient があるか。 */
  hasPositions: boolean;
  /** 装置の校正（超音波の領域・XA の空間校正）。無ければ null。 */
  deviceCalibration: PixelSpacingMm | null;
  /** 画像に書かれた画素の間隔。無ければ null。 */
  pixelSpacing: PixelSpacingMm | null;
  /** このシリーズに保存した手入力の値。無ければ null。 */
  saved: PixelSpacingMm | null;
}

const positive = (v: number): boolean => Number.isFinite(v) && v > 0;

export function validSpacing(s: PixelSpacingMm | null | undefined): PixelSpacingMm | null {
  return s && positive(s.row) && positive(s.col) ? { row: s.row, col: s.col } : null;
}

export function decideVolumeEligibility(i: EligibilityInput): VolumeDecision {
  if (i.isVideo) return { kind: "refuse", reason: "video" };
  if (!i.hasPositions) return { kind: "refuse", reason: "noPosition" };
  const device = validSpacing(i.deviceCalibration);
  if (device) return { kind: "proceed", source: "device", spacing: device };
  const dicom = validSpacing(i.pixelSpacing);
  if (dicom) return { kind: "proceed", source: "dicom", spacing: dicom };
  const saved = validSpacing(i.saved);
  if (saved) return { kind: "proceed", source: "manual", spacing: saved };
  return { kind: "ask" };
}

/**
 * `imagePlaneModule` に書かれた画素の間隔。無ければ null（**1 で埋めない**）。
 * 縦横比だけを間隔の欄に入れたもの（mm ではない）も、無い扱いにする。
 */
export function planeSpacing(plane: unknown, aspectOnlyKey?: string): PixelSpacingMm | null {
  const p = (plane ?? {}) as Record<string, unknown>;
  if (aspectOnlyKey && p[aspectOnlyKey]) return null;
  const pair = p.pixelSpacing as ArrayLike<unknown> | undefined;
  return validSpacing({
    row: Number(p.rowPixelSpacing ?? pair?.[0]),
    col: Number(p.columnPixelSpacing ?? pair?.[1]),
  });
}

/** 位置と向きがそろっているか。 */
export function planeHasPosition(plane: unknown): boolean {
  const p = (plane ?? {}) as Record<string, unknown>;
  const finite = (a: unknown, n: number): boolean => {
    const v = a as ArrayLike<unknown> | undefined;
    if (!v || v.length < n) return false;
    for (let i = 0; i < n; i++) if (v[i] === null || v[i] === "" || !Number.isFinite(Number(v[i]))) return false;
    return true;
  };
  return finite(p.imagePositionPatient, 3) && finite(p.imageOrientationPatient, 6);
}

/** 入力欄の文字列を mm にする。正の有限の数だけを通し、ほかは null（全角の数字は半角にして読む）。 */
export function parseSpacingMm(text: string): number | null {
  const s = text.normalize("NFKC").trim();
  if (!/^(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?$/i.test(s)) return null;
  const v = Number(s);
  return positive(v) ? v : null;
}

/** 表示用: 小数 2 桁を基本に、細かい値は 4 桁まで出す。 */
export function formatSpacingMm(v: number): string {
  const four = v.toFixed(4).replace(/0{1,2}$/, "");
  return Number(four) === 0 ? v.toPrecision(3) : four;
}
