/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 向き・行列数・画素間隔が違う面のマスク（DICOM SEG のフレーム）を、画像の画素格子へ当てる計算（純関数）。
 * すべて患者座標（LPS・mm）で考え、画素の番号への対応は {@link GridMap} の 1 つにまとめる。
 *
 * <p>面内の 90 度単位の回転・反転で、画素間隔が同じなら、対応は整数で画素の値は変わらない。画素間隔が違うときは
 * 画像の画素の中心に最も近い画素の値を使う（ラベル値は混ぜない）。斜めの面と、画素の升目がずれた格子は当てない。
 *
 * <p>位置だけがずれた面は、ずれが画素のちょうど整数個で、基準座標系が同じときだけ当てる（解析の `MaskGeometry` と同じ規則）。
 */

export type Vec3 = readonly [number, number, number];

export interface PlaneGrid {
  /** 画素 (0,0) の中心の位置。 */
  ipp: Vec3;
  /** 列の番号が増える向き（ImageOrientationPatient の前半）。 */
  xDir: Vec3;
  /** 行の番号が増える向き（後半）。 */
  yDir: Vec3;
  rowSpacing: number;
  colSpacing: number;
  rows: number;
  cols: number;
}

/** 面の配列をどう回す・返すと画像の向きになるか。 */
export const GRID_TURNS = ["none", "right90", "left90", "rot180", "flipLr", "flipUd", "transpose", "antiTranspose"] as const;
export type GridTurn = (typeof GRID_TURNS)[number];

/** 画像の画素 (col, row) → 面の画素。col' = c0 + cc·col + cr·row、row' = r0 + rc·col + rr·row。 */
export interface GridMap {
  c0: number;
  cc: number;
  cr: number;
  r0: number;
  rc: number;
  rr: number;
}

/** 位置のずれ。画素番号どうしで重ねた場合から、画像の右・下へ何画素動かして当てたか（左・上は負）。 */
export interface GridShift {
  right: number;
  down: number;
  rightMm: number;
  downMm: number;
}

/** そろえ直した内容（通知と ROI の行に出す）。大きさは [列数, 行数]、間隔は [行, 列] mm。 */
export interface RegridInfo {
  from: [number, number];
  to: [number, number];
  turn: GridTurn;
  spacing?: { from: [number, number]; to: [number, number] };
  shift?: GridShift;
}

export type GridRelation =
  /** 向き・行列数・画素間隔・面内の位置が同じ（面の法線方向の一致は呼び出し側の判定に任せる）。 */
  | { kind: "same" }
  | { kind: "map"; map: GridMap; info: RegridInfo; needsSameSpace: boolean }
  | { kind: "reject"; why: "oblique"; needsSameSpace: boolean }
  /** 画素の升目がずれている。`offset` は右・下へのずれ [画素]、`shifted` は位置だけがずれた面（大きさ・間隔は同じ）。 */
  | { kind: "reject"; why: "position"; needsSameSpace: boolean; shifted: boolean; offset: [number, number] };

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const length = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): Vec3 => scale(a, 1 / length(a));

const vec3 = (v: unknown): Vec3 | null => {
  const a = v as ArrayLike<unknown> | null | undefined;
  if (!a || a.length < 3) return null;
  const out: Vec3 = [Number(a[0]), Number(a[1]), Number(a[2])];
  return out.every(Number.isFinite) ? out : null;
};

const positive = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};

function grid(ipp: unknown, x: unknown, y: unknown, rowSp: unknown, colSp: unknown, rows: unknown, cols: unknown): PlaneGrid | null {
  const p = vec3(ipp);
  const xDir = vec3(x);
  const yDir = vec3(y);
  const r = positive(rowSp);
  const c = positive(colSp);
  const nr = positive(rows);
  const nc = positive(cols);
  if (!p || !xDir || !yDir || !r || !c || !nr || !nc || !length(xDir) || !length(yDir)) return null;
  return { ipp: p, xDir: unit(xDir), yDir: unit(yDir), rowSpacing: r, colSpacing: c, rows: nr, cols: nc };
}

/** SEG のフレームの格子。位置・向き・画素間隔のどれかが無ければ null。 */
export function segPlaneGrid(
  frame: { imagePositionPatient?: unknown; imageOrientationPatient?: number[] | null; pixelSpacing?: number[] | null },
  rows: number,
  cols: number,
): PlaneGrid | null {
  const iop = frame.imageOrientationPatient;
  const sp = frame.pixelSpacing;
  if (!iop || iop.length < 6 || !sp) return null;
  return grid(frame.imagePositionPatient, iop.slice(0, 3), iop.slice(3, 6), sp[0], sp[1], rows, cols);
}

/** 画像の格子（Cornerstone の `imagePlaneModule`）。幾何が無い・仮の値のときは null。 */
export function imagePlaneGrid(pm: Record<string, unknown>): PlaneGrid | null {
  if (pm.usingDefaultValues) return null;
  return grid(pm.imagePositionPatient, pm.rowCosines, pm.columnCosines, pm.rowPixelSpacing, pm.columnPixelSpacing, pm.rows, pm.columns);
}

/** 画像の面から点までの距離 [mm]。 */
export function planeDistanceMm(point: Vec3, image: PlaneGrid): number {
  return Math.abs(dot(sub(point, image.ipp), unit(cross(image.xDir, image.yDir))));
}

const TURNS: Record<"straight" | "turned", Record<string, GridTurn>> = {
  straight: { "1,1": "none", "-1,-1": "rot180", "-1,1": "flipLr", "1,-1": "flipUd" },
  turned: { "1,1": "transpose", "-1,-1": "antiTranspose", "1,-1": "left90", "-1,1": "right90" },
};

/**
 * 面 `seg` と画像の面 `image` の面内の関係。面のずれ（法線方向の距離）は見ない。
 *
 * <p>向き・画素間隔の違いは、画像の端まで進んでも半画素未満なら同じとみなす（最も近い画素が変わらない）。
 *
 * @param tolMm 原点の一致の許容 [mm]
 */
export function relateGrids(seg: PlaneGrid, image: PlaneGrid, tolMm: number): GridRelation {
  const turned = Math.abs(dot(image.xDir, seg.yDir)) > Math.abs(dot(image.xDir, seg.xDir));
  const axisX = turned ? seg.yDir : seg.xDir;
  const axisY = turned ? seg.xDir : seg.yDir;
  const sx = dot(image.xDir, axisX) < 0 ? -1 : 1;
  const sy = dot(image.yDir, axisY) < 0 ? -1 : 1;
  const lastCol = image.cols - 1;
  const lastRow = image.rows - 1;
  const stepX = turned ? seg.rowSpacing : seg.colSpacing;
  const stepY = turned ? seg.colSpacing : seg.rowSpacing;
  const kx = image.colSpacing / stepX;
  const ky = image.rowSpacing / stepY;
  const sameSpacing = Math.abs(kx - 1) * lastCol < 0.5 && Math.abs(ky - 1) * lastRow < 0.5;
  const sameSize = (turned ? seg.rows : seg.cols) === image.cols && (turned ? seg.cols : seg.rows) === image.rows;
  let needsSameSpace = !(sameSpacing && sameSize);

  const drift =
    length(sub(image.xDir, scale(axisX, sx))) * lastCol * image.colSpacing +
    length(sub(image.yDir, scale(axisY, sy))) * lastRow * image.rowSpacing;
  if (drift >= 0.5 * Math.min(image.rowSpacing, image.colSpacing)) return { kind: "reject", why: "oblique", needsSameSpace };

  const turn = TURNS[turned ? "turned" : "straight"][`${sx},${sy}`]!;
  const offset = sub(image.ipp, seg.ipp);
  let c0 = dot(offset, seg.xDir) / seg.colSpacing;
  let r0 = dot(offset, seg.yDir) / seg.rowSpacing;
  const ax = sameSpacing ? 1 : kx;
  const ay = sameSpacing ? 1 : ky;
  const linear = turned ? { cc: 0, cr: sy * ay, rc: sx * ax, rr: 0 } : { cc: sx * ax, cr: 0, rc: 0, rr: sy * ay };

  let shift: GridShift | undefined;
  if (sameSpacing) {
    // 間隔が同じ格子は、升目が合っていなければならない。大きさが同じなら、範囲の違いは「位置のずれ」
    const wantC = sameSize ? (linear.cc + linear.cr < 0 ? seg.cols - 1 : 0) : Math.round(c0);
    const wantR = sameSize ? (linear.rc + linear.rr < 0 ? seg.rows - 1 : 0) : Math.round(r0);
    const dc = c0 - wantC;
    const dr = r0 - wantR;
    // 面の画素のずれ → 画像の右・下へのずれ（+ 0 は -0 を 0 にする）
    const toImage = (c: number, r: number): [number, number] =>
      turned ? [-r * sx + 0, -c * sy + 0] : [-c * sx + 0, -r * sy + 0];
    const shifted = sameSize && (Math.abs(dc) * seg.colSpacing > tolMm || Math.abs(dr) * seg.rowSpacing > tolMm);
    if (shifted) needsSameSpace = true;
    const kc = Math.round(dc);
    const kr = Math.round(dr);
    if (Math.abs(dc - kc) * seg.colSpacing > tolMm || Math.abs(dr - kr) * seg.rowSpacing > tolMm) {
      return { kind: "reject", why: "position", needsSameSpace, shifted, offset: toImage(dc, dr) };
    }
    c0 = wantC + kc;
    r0 = wantR + kr;
    if (shifted) {
      const [right, down] = toImage(kc, kr);
      shift = { right, down, rightMm: right * image.colSpacing, downMm: down * image.rowSpacing };
    } else if (turn === "none" && sameSize) {
      return { kind: "same" };
    }
  }
  const info: RegridInfo = {
    from: [seg.cols, seg.rows],
    to: [image.cols, image.rows],
    turn,
    ...(sameSpacing ? {} : { spacing: { from: [seg.rowSpacing, seg.colSpacing], to: [image.rowSpacing, image.colSpacing] } }),
    ...(shift ? { shift } : {}),
  };
  return { kind: "map", map: { c0, r0, ...linear }, info, needsSameSpace };
}

/**
 * 基準座標系（Frame of Reference UID）の条件。行列数・画素間隔・位置が違うときは、同じと確かめられる場合だけ当てる。
 * 回転・反転だけのときは、違うと分かる場合に断る。
 */
export function sameSpaceAllows(needsSameSpace: boolean, segUid: string | null | undefined, imageUid: string | null | undefined): boolean {
  if (segUid && imageUid) return segUid === imageUid;
  return !needsSameSpace;
}

/** 丸めの境目を、向きによらず同じ側にするための余裕（画素）。 */
const EPS = 1e-6;

export interface RegridResult {
  /** 画像の格子の 0/1 の平面。 */
  plane: Uint8Array;
  /** 塗られた画素の中心が、画像の範囲の外にある（当てると欠ける）。 */
  outside: boolean;
  /** 画像の画素に当てた結果、塗りが残らなかった。 */
  empty: boolean;
}

/** `source`（面の格子の平面）を画像の格子へ当てる。 */
export function regridPlane(source: Uint8Array, seg: PlaneGrid, image: PlaneGrid, map: GridMap): RegridResult {
  const plane = new Uint8Array(image.rows * image.cols);
  let empty = true;
  for (let row = 0; row < image.rows; row++) {
    for (let col = 0; col < image.cols; col++) {
      const c = Math.floor(map.c0 + map.cc * col + map.cr * row + 0.5 + EPS);
      const r = Math.floor(map.r0 + map.rc * col + map.rr * row + 0.5 + EPS);
      if (c < 0 || r < 0 || c >= seg.cols || r >= seg.rows) continue;
      const v = source[r * seg.cols + c]!;
      if (v !== 0) {
        plane[row * image.cols + col] = v;
        empty = false;
      }
    }
  }
  const turned = map.cc === 0;
  const within = (v: number, n: number) => v >= -0.5 - EPS && v <= n - 0.5 + EPS;
  let outside = false;
  for (let i = 0; i < source.length && !outside; i++) {
    if (source[i] === 0) continue;
    const c = i % seg.cols;
    const r = (i - c) / seg.cols;
    const col = turned ? (r - map.r0) / map.rc : (c - map.c0) / map.cc;
    const row = turned ? (c - map.c0) / map.cr : (r - map.r0) / map.rr;
    outside = !within(col, image.cols) || !within(row, image.rows);
  }
  return { plane, outside, empty };
}
