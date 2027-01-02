/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */

/**
 * GRAPHY FusionEngine の TypeScript 移植。
 *
 * ImageOrientationPatient × ImagePositionPatient を用いたワールド座標変換 + 3D trilinear 補間で
 * 前景ボリュームを背景スライスの画素グリッドにリサンプリングする。
 *
 * アルゴリズム出典: GRAPHY/src/main/java/com/vis/core/fusion/ImagePairingEngine.java
 *
 * <p><b>レジストレーション</b>（`fw/registration-design.md` §2）: `computeFusionSlice` は元々
 * 「背景ボクセル → 患者 world → 前景ボクセル」を実座標で回しているので、その真ん中に
 * world→world の変換を 1 つ挟むだけで位置合わせに対応できる。それが第 3 引数 `xf`。
 * **省略時は挟まないので、従来と完全に同一の結果になる**（Fusion にリグレッションを持ち込まない）。
 */
import { autoWindowOrFlat, tagWindowFromVoiLut } from "./autoWindow";
import { dataRangeWithoutPadding } from "./pixelPadding";
import { windowOverlaps } from "./voiFunction";
import { toneGray, type ToneRender } from "./toneCurve";
import type { Vec3, WorldTransform } from "./regTransform";

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

/** 1 スライス分のピクセルデータと空間メタ。 */
export interface FusionSlice {
  ipp: Vec3;
  /** ストレージ輝度値（rescale 前）。 */
  pixels: ArrayLike<number>;
  slope: number;
  intercept: number;
}

/** Fusion オーバーレイ対象ボリューム（前景シリーズ）。 */
export interface FusionVolume {
  /** IOP: [row0,row1,row2, col0,col1,col2]。 */
  iop: [number, number, number, number, number, number];
  /** 列方向ピクセル間隔 [mm]（1 ピクセル動くと iop[0..2] 方向に何 mm 移動するか）。 */
  pixelSpacingCol: number;
  /** 行方向ピクセル間隔 [mm]（1 ピクセル動くと iop[3..5] 方向に何 mm 移動するか）。 */
  pixelSpacingRow: number;
  cols: number;
  rows: number;
  /** z 昇順に並んだスライス配列。 */
  slices: FusionSlice[];
}

/** 背景スライスの空間メタ。 */
export interface BackgroundSliceMeta {
  iop: [number, number, number, number, number, number];
  ipp: Vec3;
  pixelSpacingCol: number;
  pixelSpacingRow: number;
  cols: number;
  rows: number;
}

/**
 * 面内のずれを無いとみなす上限（前景の画素の単位）。1/100 画素の位置の違いは補間の値にほとんど効かず、
 * IPP・IOP の書き出しの丸め（斜めの断面で数 µm 未満）はこれより小さい。ずれの無いシリーズは計算が変わらない。
 */
const SHEAR_TOL_PX = 0.01;

/** 各スライスの IPP の、先頭スライスからの面内のずれ（前景の画素の単位。u は列方向、v は行方向）。 */
export interface SliceShifts {
  u: number[];
  v: number[];
}

/**
 * 傾いて撮られた前景（ガントリ傾斜など。スライスごとに面内の位置がずれる）のずれ。ずれが無ければ null。
 */
export function sliceShifts(fg: FusionVolume): SliceShifts | null {
  if (fg.slices.length < 2) return null;
  const p0 = fg.slices[0].ipp;
  const r: Vec3 = [fg.iop[0], fg.iop[1], fg.iop[2]];
  const c: Vec3 = [fg.iop[3], fg.iop[4], fg.iop[5]];
  const u = fg.slices.map((s) => dot(sub(s.ipp, p0), r) / fg.pixelSpacingCol);
  const v = fg.slices.map((s) => dot(sub(s.ipp, p0), c) / fg.pixelSpacingRow);
  const flat = (a: number[]) => a.every((x) => Math.abs(x) <= SHEAR_TOL_PX);
  return flat(u) && flat(v) ? null : { u, v };
}

/**
 * 手動の位置合わせの回転の中心（前景の体積の中心、患者座標）。`ipps` は法線の位置の順のスライスの IPP。
 * 傾いた前景は、先頭と末尾の面内のずれの中ほどが中心（位置合わせの記録の再生・演算の保存と同じ点）。
 */
export function fusionVolumeCenter(
  fg: Pick<FusionVolume, "iop" | "pixelSpacingCol" | "pixelSpacingRow" | "cols" | "rows">,
  ipps: Vec3[],
): Vec3 {
  const r: Vec3 = [fg.iop[0], fg.iop[1], fg.iop[2]];
  const c: Vec3 = [fg.iop[3], fg.iop[4], fg.iop[5]];
  const n: Vec3 = [r[1] * c[2] - r[2] * c[1], r[2] * c[0] - r[0] * c[2], r[0] * c[1] - r[1] * c[0]];
  const ipp0 = ipps[0];
  const w = ipps.map((p) => dot(sub(p, ipp0), n));
  const midW = (Math.min(...w) + Math.max(...w)) / 2;
  const shifts = sliceShifts({ ...fg, slices: ipps.map((ipp) => ({ ipp, pixels: new Float32Array(0), slope: 1, intercept: 0 })) });
  const midU = ((fg.cols - 1) / 2 + (shifts ? shifts.u[shifts.u.length - 1] / 2 : 0)) * fg.pixelSpacingCol;
  const midV = ((fg.rows - 1) / 2 + (shifts ? shifts.v[shifts.v.length - 1] / 2 : 0)) * fg.pixelSpacingRow;
  return [0, 1, 2].map((a) => ipp0[a] + midU * r[a] + midV * c[a] + midW * n[a]) as Vec3;
}

/**
 * 背景の 1 断面を描くのに読む前景のスライス（`wPos` の添字、昇順）。`wLo`〜`wHi` は背景の断面が掛かる法線の位置。
 * 近傍に加えて、その範囲を挟むスライスを必ず含める（間隔が不均一だと、隣が近傍の幅より遠いことがある）。
 */
export function fusionSliceIndices(wPos: readonly number[], wCenter: number, dev: number, wLo: number, wHi: number): number[] {
  const n = wPos.length;
  if (n === 0) return [];
  const spacing = n > 1 ? Math.abs(wPos[1] - wPos[0]) : 5;
  const threshold = Math.max(spacing * 2, 10) + dev; // mm
  const picked = new Set<number>();
  for (let i = 0; i < n; i++) if (Math.abs(wPos[i] - wCenter) <= threshold) picked.add(i);
  if (picked.size === 0) {
    let best = 0;
    for (let i = 1; i < n; i++) if (Math.abs(wPos[i] - wCenter) < Math.abs(wPos[best] - wCenter)) best = i;
    for (const i of [best - 1, best, best + 1]) if (i >= 0 && i < n) picked.add(i);
  }
  let first = 0;
  while (first + 1 < n && wPos[first + 1] <= wLo) first++;
  let last = n - 1;
  while (last - 1 >= 0 && wPos[last - 1] >= wHi) last--;
  for (let i = first; i <= last; i++) picked.add(i);
  return [...picked].sort((a, b) => a - b);
}

/** 法線の位置 w_mm の高さでの面内のずれを out.u・out.v から引く（挟む 2 枚の IPP の間を直線で結ぶ。端の外は端のスライス）。 */
function unshear(shifts: SliceShifts, wPos: number[], w_mm: number, out: { u: number; v: number }): void {
  const d = wPos.length;
  const iw = lowerBound(wPos, w_mm);
  const lo = iw < 0 ? 0 : iw >= d - 1 ? d - 1 : iw;
  const hi = iw < 0 || iw >= d - 1 ? lo : lo + 1;
  const dw = wPos[hi] - wPos[lo];
  const f = dw > 0 ? (w_mm - wPos[lo]) / dw : 0;
  out.u -= shifts.u[lo] + f * (shifts.u[hi] - shifts.u[lo]);
  out.v -= shifts.v[lo] + f * (shifts.v[hi] - shifts.v[lo]);
}

/**
 * 前景ボリュームを背景スライスの画素グリッドにリサンプリングする。
 *
 * 返り値: Float32Array (size = bg.rows × bg.cols)。
 * 前景範囲外の画素は NaN。
 *
 * 計算量: O(bg.rows × bg.cols × log(fg.slices.length))
 *
 * @param xf **fixed(背景) world → moving(前景) world** の変換（pull-back）。
 *   `fw/registration-design.md` §2 のとおり向きに注意すること
 *   （「前景をこう動かす」というユーザーの直感の**逆**）。
 *   省略／恒等なら一切挟まないので従来と同一の結果になる。
 */
export function computeFusionSlice(
  fg: FusionVolume,
  bg: BackgroundSliceMeta,
  xf?: WorldTransform | null,
): Float32Array {
  const nOut = bg.rows * bg.cols;
  const out = new Float32Array(nOut);
  out.fill(NaN);

  const d = fg.slices.length;
  if (d === 0) return out;

  const fRr: Vec3 = [fg.iop[0], fg.iop[1], fg.iop[2]];
  const fRc: Vec3 = [fg.iop[3], fg.iop[4], fg.iop[5]];
  const fRs = cross(fRr, fRc); // 前景スライス法線

  const bRr: Vec3 = [bg.iop[0], bg.iop[1], bg.iop[2]];
  const bRc: Vec3 = [bg.iop[3], bg.iop[4], bg.iop[5]];

  const fgIpp0 = fg.slices[0].ipp;
  // 各前景スライスの法線方向距離（fgIpp0 基点）
  const wPos = fg.slices.map((s) => dot(sub(s.ipp, fgIpp0), fRs));
  const shifts = sliceShifts(fg);
  const uv = { u: 0, v: 0 };

  const fgW = fg.cols;
  const fgH = fg.rows;
  const bPx = bg.pixelSpacingCol;
  const bPy = bg.pixelSpacingRow;
  const bgIpp = bg.ipp;

  // 変換の出力先。ホットループ内で割り付けないよう 1 本だけ使い回す
  // （`WorldTransform.mapPoint` が out 引数を取る契約なのはこのため）。
  const useXf = !!xf && xf.kind !== "identity";
  const xp: Vec3 = [0, 0, 0];

  for (let by = 0; by < bg.rows; by++) {
    const Py0 = bgIpp[0] + by * bPy * bRc[0];
    const Py1 = bgIpp[1] + by * bPy * bRc[1];
    const Py2 = bgIpp[2] + by * bPy * bRc[2];

    for (let bx = 0; bx < bg.cols; bx++) {
      // 背景画素 (bx=列, by=行) → ワールド座標
      let Px = Py0 + bx * bPx * bRr[0];
      let Py = Py1 + bx * bPx * bRr[1];
      let Pz = Py2 + bx * bPx * bRr[2];

      // ★ レジストレーション: fixed world → moving world（pull-back）。
      if (useXf) {
        xf!.mapPoint(Px, Py, Pz, xp);
        Px = xp[0]; Py = xp[1]; Pz = xp[2];
      }

      // ワールド → 前景座標
      const dx = Px - fgIpp0[0];
      const dy = Py - fgIpp0[1];
      const dz = Pz - fgIpp0[2];

      let u = (dx * fRr[0] + dy * fRr[1] + dz * fRr[2]) / fg.pixelSpacingCol;
      let v = (dx * fRc[0] + dy * fRc[1] + dz * fRc[2]) / fg.pixelSpacingRow;
      const w_mm = dx * fRs[0] + dy * fRs[1] + dz * fRs[2];
      if (shifts) {
        uv.u = u; uv.v = v;
        unshear(shifts, wPos, w_mm, uv);
        u = uv.u; v = uv.v;
      }

      // 面内境界チェック
      if (u < -0.5 || u > fgW - 0.5 || v < -0.5 || v > fgH - 0.5) continue;

      // z 方向 trilinear のための前景スライスインデックス探索
      const iw = lowerBound(wPos, w_mm);

      let val: number;
      if (iw < 0) {
        val = bilinear(fg.slices[0].pixels, fgW, fgH, u, v);
        if (!isNaN(val)) val = val * fg.slices[0].slope + fg.slices[0].intercept;
      } else if (iw >= d - 1) {
        val = bilinear(fg.slices[d - 1].pixels, fgW, fgH, u, v);
        if (!isNaN(val)) val = val * fg.slices[d - 1].slope + fg.slices[d - 1].intercept;
      } else {
        const dw = wPos[iw + 1] - wPos[iw];
        const wFrac = dw > 0 ? (w_mm - wPos[iw]) / dw : 0;
        val = trilinear(fg.slices[iw], fg.slices[iw + 1], fgW, fgH, u, v, wFrac);
      }

      if (!isNaN(val)) out[by * bg.cols + bx] = val;
    }
  }

  return out;
}

/*
 * ⚠ `computeFusionSlice`（上。画素ループを展開した元の実装）と `computeFusionPixel`（下。1 点版）は同じ式の二重実装。
 * 1 点版を呼ぶ形に統合すると 512² で CPU が 20〜60% 遅くなった（関数境界と出力の書き込み。2026-11 実測）ので、
 * ホットループは元のまま残してある。2 つが全画素でビット一致することは fusionEngine.bitParity.test.ts が縛る。
 * 式を変えるときは両方を直すこと。
 */

/**
 * 1 枚の背景スライスに対するリサンプルの前計算（画素に依らない量）。
 * `computeFusionPixel` と、GPU 経路との一致検査（gpuResample/）が同じ量を使う。
 */
export interface FusionSliceContext {
  fg: FusionVolume;
  bg: BackgroundSliceMeta;
  xf: WorldTransform | null;
  useXf: boolean;
  fRr: Vec3;
  fRc: Vec3;
  fRs: Vec3;
  bRr: Vec3;
  bRc: Vec3;
  fgIpp0: Vec3;
  /** 各前景スライスの法線方向距離（fgIpp0 基点）。 */
  wPos: number[];
  /** 傾いた前景の面内のずれ。無ければ null。 */
  shifts: SliceShifts | null;
  /** 変換の出力先。画素ごとに割り付けないよう使い回す（単一スレッド前提）。 */
  xp: Vec3;
  /** 背景の行 by ごとの前計算（`Py0..2 = bgIpp + by·bPy·bRc`）。行が変わったときだけ更新する。 */
  rowBy: number;
  rowP0: number;
  rowP1: number;
  rowP2: number;
}

/** 前景が 0 枚なら null。 */
export function prepareFusionSlice(
  fg: FusionVolume,
  bg: BackgroundSliceMeta,
  xf?: WorldTransform | null,
): FusionSliceContext | null {
  if (fg.slices.length === 0) return null;
  const fRr: Vec3 = [fg.iop[0], fg.iop[1], fg.iop[2]];
  const fRc: Vec3 = [fg.iop[3], fg.iop[4], fg.iop[5]];
  const fRs = cross(fRr, fRc); // 前景スライス法線
  const fgIpp0 = fg.slices[0].ipp;
  return {
    fg,
    bg,
    xf: xf ?? null,
    useXf: !!xf && xf.kind !== "identity",
    fRr,
    fRc,
    fRs,
    bRr: [bg.iop[0], bg.iop[1], bg.iop[2]],
    bRc: [bg.iop[3], bg.iop[4], bg.iop[5]],
    fgIpp0,
    wPos: fg.slices.map((s) => dot(sub(s.ipp, fgIpp0), fRs)),
    shifts: sliceShifts(fg),
    xp: [0, 0, 0],
    rowBy: -1,
    rowP0: 0,
    rowP1: 0,
    rowP2: 0,
  };
}

/** 背景画素 (bx=列, by=行) が前景の画素格子・法線方向のどこに載るか。 */
export interface FusionSamplePoint {
  u: number;
  v: number;
  w_mm: number;
}

/** 背景画素 → ワールド →（xf があれば fixed→moving の pull-back）→ 前景 (u, v, w_mm)。 */
function fusionSamplePoint(ctx: FusionSliceContext, bx: number, by: number, out: FusionSamplePoint): void {
  const bg = ctx.bg;
  const bRr = ctx.bRr;
  if (ctx.rowBy !== by) {
    const bRc = ctx.bRc;
    const bPy = bg.pixelSpacingRow;
    ctx.rowP0 = bg.ipp[0] + by * bPy * bRc[0];
    ctx.rowP1 = bg.ipp[1] + by * bPy * bRc[1];
    ctx.rowP2 = bg.ipp[2] + by * bPy * bRc[2];
    ctx.rowBy = by;
  }
  const bPx = bg.pixelSpacingCol;

  // 背景画素 (bx=列, by=行) → ワールド座標
  let Px = ctx.rowP0 + bx * bPx * bRr[0];
  let Py = ctx.rowP1 + bx * bPx * bRr[1];
  let Pz = ctx.rowP2 + bx * bPx * bRr[2];

  // ★ レジストレーション: fixed world → moving world（pull-back）。
  if (ctx.useXf) {
    const xp = ctx.xp;
    ctx.xf!.mapPoint(Px, Py, Pz, xp);
    Px = xp[0]; Py = xp[1]; Pz = xp[2];
  }

  // ワールド → 前景座標
  const ip = ctx.fgIpp0;
  const dx = Px - ip[0];
  const dy = Py - ip[1];
  const dz = Pz - ip[2];
  const fRr = ctx.fRr, fRc = ctx.fRc, fRs = ctx.fRs;

  out.u = (dx * fRr[0] + dy * fRr[1] + dz * fRr[2]) / ctx.fg.pixelSpacingCol;
  out.v = (dx * fRc[0] + dy * fRc[1] + dz * fRc[2]) / ctx.fg.pixelSpacingRow;
  out.w_mm = dx * fRs[0] + dy * fRs[1] + dz * fRs[2];
  if (ctx.shifts) unshear(ctx.shifts, ctx.wPos, out.w_mm, out);
}

const _pt: FusionSamplePoint = { u: 0, v: 0, w_mm: 0 };

/**
 * 背景画素 1 つ分の前景値（物理値）。前景範囲外は NaN。
 * `computeFusionSlice` のループ本体を切り出したもの（式・演算の順序は同じ）。
 */
export function computeFusionPixel(ctx: FusionSliceContext, bx: number, by: number): number {
  fusionSamplePoint(ctx, bx, by, _pt);
  return fusionInterpolate(ctx.fg, ctx.wPos, _pt.u, _pt.v, _pt.w_mm);
}

/**
 * 前景の (u, v, w_mm) での物理値（面内境界の外は NaN）。`computeFusionPixel` の後半で、式・分岐は同じ。
 * (u, v, w_mm) を別の方法（GPU の計画層など）で求めた実装の、補間の部分だけを CPU の正で検査するために切り出してある。
 */
export function fusionInterpolate(fg: FusionVolume, wPos: number[], u: number, v: number, w_mm: number): number {
  const d = fg.slices.length;
  const fgW = fg.cols;
  const fgH = fg.rows;

  // 面内境界チェック
  if (u < -0.5 || u > fgW - 0.5 || v < -0.5 || v > fgH - 0.5) return NaN;

  // z 方向 trilinear のための前景スライスインデックス探索
  const iw = lowerBound(wPos, w_mm);

  if (iw < 0) {
    const val = bilinear(fg.slices[0].pixels, fgW, fgH, u, v);
    return isNaN(val) ? val : val * fg.slices[0].slope + fg.slices[0].intercept;
  }
  if (iw >= d - 1) {
    const val = bilinear(fg.slices[d - 1].pixels, fgW, fgH, u, v);
    return isNaN(val) ? val : val * fg.slices[d - 1].slope + fg.slices[d - 1].intercept;
  }
  const dw = wPos[iw + 1] - wPos[iw];
  const wFrac = dw > 0 ? (w_mm - wPos[iw]) / dw : 0;
  return trilinear(fg.slices[iw], fg.slices[iw + 1], fgW, fgH, u, v, wFrac);
}

/**
 * 一致検査器が CPU 側で 8 点を読み直すための材料。`computeFusionPixel` と同じ (u, v, w_mm)・iw・wFrac を返す。
 * 前景範囲外（面内境界の外）は null。検査専用で、描画経路は呼ばない。
 */
export interface FusionNeighborhood extends FusionSamplePoint {
  /** 使う前景スライス（z 端のクランプでは 1 枚、通常は 2 枚）。 */
  lo: FusionSlice;
  hi: FusionSlice;
  wFrac: number;
}

export function fusionNeighborhood(ctx: FusionSliceContext, bx: number, by: number): FusionNeighborhood | null {
  const { fg, wPos } = ctx;
  const d = fg.slices.length;
  const pt: FusionSamplePoint = { u: 0, v: 0, w_mm: 0 };
  fusionSamplePoint(ctx, bx, by, pt);
  if (pt.u < -0.5 || pt.u > fg.cols - 0.5 || pt.v < -0.5 || pt.v > fg.rows - 0.5) return null;
  const iw = lowerBound(wPos, pt.w_mm);
  if (iw < 0) return { ...pt, lo: fg.slices[0], hi: fg.slices[0], wFrac: 0 };
  if (iw >= d - 1) return { ...pt, lo: fg.slices[d - 1], hi: fg.slices[d - 1], wFrac: 0 };
  const dw = wPos[iw + 1] - wPos[iw];
  return { ...pt, lo: fg.slices[iw], hi: fg.slices[iw + 1], wFrac: dw > 0 ? (pt.w_mm - wPos[iw]) / dw : 0 };
}

/** wPos[result] <= w_mm < wPos[result+1] となる最大インデックスを返す（境界外: <0 または >=d-1）。 */
function lowerBound(wPos: number[], w_mm: number): number {
  const d = wPos.length;
  if (d === 0 || w_mm < wPos[0]) return -1;
  if (w_mm >= wPos[d - 1]) return d - 1;
  let lo = 0, hi = d - 1;
  while (lo < hi - 1) {
    const mid = (lo + hi) >> 1;
    if (wPos[mid] <= w_mm) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** バイリニア補間（1 スライス内）。範囲外は nearest clamp。 */
function bilinear(pixels: ArrayLike<number>, w: number, h: number, u: number, v: number): number {
  const iu = Math.floor(u);
  const iv = Math.floor(v);
  const iu1 = Math.min(iu + 1, w - 1);
  const iv1 = Math.min(iv + 1, h - 1);
  const iu0 = Math.max(0, iu);
  const iv0 = Math.max(0, iv);
  const uu = Math.min(1, Math.max(0, u - iu));
  const vv = Math.min(1, Math.max(0, v - iv));
  const c00 = pixels[iv0 * w + iu0];
  const c10 = pixels[iv0 * w + iu1];
  const c01 = pixels[iv1 * w + iu0];
  const c11 = pixels[iv1 * w + iu1];
  return c00 * (1 - uu) * (1 - vv) + c10 * uu * (1 - vv) + c01 * (1 - uu) * vv + c11 * uu * vv;
}

/** 3D trilinear 補間（2 スライス間）。rescale も適用して物理値を返す。 */
function trilinear(
  lo: FusionSlice,
  hi: FusionSlice,
  w: number,
  h: number,
  u: number,
  v: number,
  wFrac: number,
): number {
  const vLo = bilinear(lo.pixels, w, h, u, v) * lo.slope + lo.intercept;
  const vHi = bilinear(hi.pixels, w, h, u, v) * hi.slope + hi.intercept;
  return vLo * (1 - wFrac) + vHi * wFrac;
}

/**
 * Float32Array（物理値）を RGBA ImageData に変換する。
 * lut を指定するとカラーマッピングを適用する。NaN 画素は透明。
 */
export function toImageData(
  values: Float32Array,
  cols: number,
  rows: number,
  windowCenter: number,
  windowWidth: number,
  lut?: { r: number[]; g: number[]; b: number[] } | null,
  /** 前景の SIGMOID・VOI LUT。明るさだけに使い、透明にするかは線形の値で決める。 */
  tone?: ToneRender | null,
): ImageData {
  const rgba = new Uint8ClampedArray(cols * rows * 4);
  const half = windowWidth / 2;
  const lo = windowCenter - half;
  const range = windowWidth;

  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (isNaN(v)) {
      rgba[i * 4 + 3] = 0;
      continue;
    }
    let g = Math.round(Math.max(0, Math.min(255, ((v - lo) / range) * 255)));
    // 8bit 化で 0（=窓下限以下＝背景）になった画素は完全透明にする。
    // GRAPHY の ImageRoi.setZeroTransparent(true) 相当。これにより背景が黒く
    // 被って base が暗転するのを防ぎ、信号部分のみがオーバーレイされる。
    if (g === 0) {
      rgba[i * 4 + 3] = 0;
      continue;
    }
    if (tone) g = Math.round(Math.max(0, Math.min(255, toneGray(tone, v, windowCenter, windowWidth))));
    rgba[i * 4] = lut ? lut.r[g] : g;
    rgba[i * 4 + 1] = lut ? lut.g[g] : g;
    rgba[i * 4 + 2] = lut ? lut.b[g] : g;
    rgba[i * 4 + 3] = 255;
  }
  return new ImageData(rgba, cols, rows);
}

/** 値の分布から自動の窓を決める（本体の自動の窓と同じ規則。有限の値が無ければ 400 幅）。 */
export function autoWindowLevel(values: Float32Array): { center: number; width: number } {
  return autoWindowOrFlat(values) ?? { center: 0, width: 400 };
}

/** SUV の表示の既定の窓（0〜7）。 */
const SUV_DEFAULT_WINDOW = { center: 3.5, width: 7 };

/**
 * 融合の前景の初期の窓。`values` は校正を掛けた値（SUV など）。
 * SUV（4 種）は 0〜7。それ以外は DICOM の窓（校正していれば同じ係数を掛ける）、
 * 無いか値とまったく交わらなければ分布から決める。
 */
export function fusionDefaultWindow(
  voiLut: { windowCenter?: unknown; windowWidth?: unknown } | null | undefined,
  calibration: { type: string; scale: number } | undefined,
  values: Float32Array,
): { center: number; width: number } {
  if (calibration && calibration.type !== "pid" && calibration.type !== "suvr") return { ...SUV_DEFAULT_WINDOW };
  const tag = tagWindowFromVoiLut(voiLut, calibration?.scale ?? 1);
  if (tag) {
    const data = dataRangeWithoutPadding(values);
    const range = { lower: tag.center - tag.width / 2, upper: tag.center + tag.width / 2 };
    // 一様な値（背景だけのスライス）では DICOM の窓を捨てない。
    if (!data || data.hi === data.lo || windowOverlaps(range, data)) return tag;
  }
  return autoWindowLevel(values);
}
