/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * ガンマ指数（Low ら 1998 の定義）: 参照の各点について、評価分布の周りの点との
 * sqrt((距離/距離許容)² + (線量差/線量許容)²) の最小値。評価分布は三線形補間で、
 * 参照点を中心とする刻み `stepMm` の格子を半径 `maxGamma × 距離許容` まで探す。
 * 線量の勾配が急な所では線量が合う位置が格子点の間に来るので、隣り合う格子点を結ぶ線分の上も調べる。
 * 線分上の位置は線量を一次とみなして選ぶが、値はその位置で読み直した線量から計算する。
 *
 * <p>それでも 1 より大きい点は、評価分布の格子の区画ごとに合う位置を絞り込む（{@link createCellSearch}）。
 * 区画の境目では線量の変化の向きが折れるので、格子点と線分だけでは合う位置を取りこぼすことがある。
 *
 * <p>実在する位置の値だけを使うので、値は連続な最小値以上になる（過大側にだけ外れる）。
 * 除外した点と、答えを出せない点は NaN。0 で埋めない。許容値に既定値は置かない。
 */
import { applyMat4, sampleTrilinear, type RegVolume } from "../regGeometry";

type Vec3 = [number, number, number];

export interface GammaInput {
  volume: RegVolume;
  frameOfReferenceUid: string;
  unit: "Gy" | "relative";
}

export interface GammaSpec {
  reference: GammaInput;
  evaluated: GammaInput;
  doseDifferencePercent: number;
  distanceToAgreementMm: number;
  /** global: 線量許容 = referenceDose の割合。local: その参照点の線量の割合。 */
  normalization: { kind: "global"; referenceDose: number } | { kind: "local" };
  /** この割合（referenceDose、local では参照の最大値）未満の参照点は数えない。 */
  cutoffPercentOfReference?: number;
  /** 表示の上限。これより大きいガンマは上限の値にする（合否は 1 で決まるので変わらない）。 */
  maxGamma: number;
  stepMm: number;
}

export interface GammaSummary {
  evaluated: number;
  passed: number;
  failed: number;
  belowCutoff: number;
  outOfCoverage: number;
  /** evaluated が 0 のときは null（0% でも 100% でもない）。 */
  passRate: number | null;
  gammaMean: number | null;
  gammaMax: number | null;
  searchRadiusMm: number;
  stepMm: number;
}

export interface GammaResult {
  /** 参照の格子の順。 */
  gamma: Float32Array;
  summary: GammaSummary;
}

const ORTHOGONAL_TOLERANCE = 1e-6;
/** 探索点の上限（半径/刻み がこれを超える指定は、刻みの取り違えとみなして断る）。 */
const MAX_STEPS_PER_RADIUS = 200;
/** 区画を分ける下限（距離許容に対する辺の長さ）。これより狭い範囲だけに合う位置は見ない。 */
const MIN_BOX = 0.01;
/** 合格に変わった点の値を、残りの区画でこれ以上下げられなくなるまで詰める。 */
const REFINE_TOLERANCE = 0.02;

export class GammaInputError extends Error {
  constructor(readonly code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = "GammaInputError";
  }
}

function positive(v: unknown, name: string): number {
  if (typeof v !== "number" || !(v > 0) || !Number.isFinite(v)) {
    throw new GammaInputError("gamma.parameter", `${name} must be a positive number`);
  }
  return v;
}

function checkVolume(v: RegVolume, name: string, allAxes = false): void {
  if (v.dims.some((n) => !(n >= 1)) || v.spacing.some((s) => !(s > 0)) || v.data.length !== v.dims[0] * v.dims[1] * v.dims[2]) {
    throw new GammaInputError("gamma.grid", `${name}: degenerate grid`);
  }
  const m = v.indexToWorld;
  const axis = (c: number): Vec3 => [m[c], m[4 + c], m[8 + c]].map((x) => x / v.spacing[c]) as Vec3;
  const orthogonal = (p: number, q: number) => {
    const [a, b] = [axis(p), axis(q)];
    return Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) <= ORTHOGONAL_TOLERANCE;
  };
  if (!orthogonal(0, 1)) throw new GammaInputError("gamma.grid", `${name}: row and column directions are not orthogonal`);
  if (allAxes && v.dims[2] > 1 && !(orthogonal(0, 2) && orthogonal(1, 2))) {
    throw new GammaInputError("gamma.grid", `${name}: slice direction is not orthogonal to the image plane`);
  }
}

interface Offset {
  x: number;
  y: number;
  z: number;
  /** (距離/距離許容)²。 */
  d2: number;
  /** この点と内側の隣を結ぶ線分が、これより小さい (距離/距離許容)² を取らない値。 */
  reach2: number;
  /** 参照点に 1 刻み近い隣の点。k はその隣の、軸方向の参照点からの刻み数。 */
  inner: { index: number; k: number }[];
}

/** 参照の格子の軸に沿った探索点（近い順）。格子が 1 枚・1 列の軸は探さない。 */
function searchOffsets(reference: RegVolume, radius: number, step: number, dta: number): Offset[] {
  const m = reference.indexToWorld;
  const axes = [0, 1, 2]
    .filter((c) => reference.dims[c] > 1)
    .map((c) => [m[c] / reference.spacing[c], m[4 + c] / reference.spacing[c], m[8 + c] / reference.spacing[c]]);
  const n = Math.floor(radius / step + 1e-9);
  let cells: number[][] = [[]];
  for (let a = 0; a < axes.length; a++) {
    const next: number[][] = [];
    for (const cell of cells) {
      for (let s = -n; s <= n; s++) {
        const c = [...cell, s];
        if (c.reduce((l2, v) => l2 + (v * step) ** 2, 0) <= radius * radius * (1 + 1e-9)) next.push(c);
      }
    }
    cells = next;
  }
  const squared = (c: number[]) => c.reduce((sum, v) => sum + v * v, 0);
  // 内側の隣は必ず手前に並ぶ（整数の 2 乗和で並べるので、丸めで順が入れ替わらない）。
  cells.sort((a, b) => squared(a) - squared(b));
  const indexOf = new Map(cells.map((c, i) => [c.join(), i]));
  return cells.map((c) => {
    const at = (c2: number) => axes.reduce((sum, axis, a) => sum + axis[c2] * c[a] * step, 0);
    const length = Math.sqrt(squared(c)) * step;
    const inner = c.flatMap((v, a) => {
      if (v === 0) return [];
      const towards = c.slice();
      towards[a] = v - Math.sign(v);
      return [{ index: indexOf.get(towards.join())!, k: Math.abs(v) - 1 }];
    });
    return { x: at(0), y: at(1), z: at(2), d2: (length / dta) ** 2, reach2: (Math.max(0, length - step) / dta) ** 2, inner };
  });
}

/** 三線形補間。格子の端の丸め（1e-6 index）は端とみなし、外は NaN。 */
function sampleAt(v: RegVolume, x: number, y: number, z: number, out: Vec3): number {
  applyMat4(v.worldToIndex, x, y, z, out);
  for (let c = 0; c < 3; c++) {
    const last = v.dims[c] - 1;
    if (out[c] < 0 && out[c] > -1e-6) out[c] = 0;
    else if (out[c] > last && out[c] < last + 1e-6) out[c] = last;
  }
  return sampleTrilinear(v, out[0], out[1], out[2]);
}

const clamp = (x: number, lo: number, hi: number) => (x < lo ? lo : x > hi ? hi : x);

/**
 * 評価分布の区画（隣り合う 8 画素が囲む直方体）を分割して、ガンマがより小さい位置を探す。
 * 区画内の三線形補間は 8 隅の値の範囲を出ないので、区画が取り得るガンマの下限が分かり、
 * 下限が目標に届かない区画は捨てられる。値は実在する位置の線量から計算する。
 *
 * <p>返すのは `best`（ガンマの 2 乗）以下の値。1 以下の位置が無ければ `best` のままのことがある。
 */
function createCellSearch(evaluated: RegVolume, dta: number) {
  const { data, dims, spacing, worldToIndex } = evaluated;
  const [nx, ny] = dims;
  /** index の 1 が距離許容の何倍か。 */
  const weight = spacing.map((s) => s / dta);
  const centre: Vec3 = [0, 0, 0];
  const corner = new Float64Array(8);
  const at = [0, 0, 0];
  const lo = [0, 0, 0];
  const hi = [1, 1, 1];
  const slope = [0, 0, 0];
  const position = [0, 0, 0];
  let dose = 0;
  let tolerance = 1;
  let best = 0;

  const value = (u: number, v: number, w: number): number => {
    const a = corner[0] + (corner[1] - corner[0]) * u;
    const b = corner[2] + (corner[3] - corner[2]) * u;
    const c = corner[4] + (corner[5] - corner[4]) * u;
    const d = corner[6] + (corner[7] - corner[6]) * u;
    const near = a + (b - a) * v;
    return near + (c + (d - c) * v - near) * w;
  };
  /** 区画内の (u,v,w) と参照点との (距離/距離許容)²。 */
  const distance2 = (u: number, v: number, w: number): number =>
    ((at[0] + u - centre[0]) * weight[0]) ** 2 + ((at[1] + v - centre[1]) * weight[1]) ** 2 + ((at[2] + w - centre[2]) * weight[2]) ** 2;
  /** これ以上の下限を持つ区画は調べない。合格が決まるまでは 1、決まった後は今の値の少し下。 */
  const limit = (): number => (best > 1 ? 1 : Math.max(0, Math.sqrt(best) - REFINE_TOLERANCE) ** 2);
  const consider = (g2: number): void => {
    if (g2 < best) best = g2;
  };

  /**
   * 区画の中央の傾きで線量を一次とみなし、ガンマが最小になる位置を式で出して、そこの値を読み直す。
   * 勾配が急で許容が狭いと合う位置は区画よりずっと薄く、隅の値だけでは当たらない。
   */
  const project = (): void => {
    const m = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
    const diff = (value(m[0], m[1], m[2]) - dose) / tolerance;
    // 距離許容を単位にした座標で、y0 = 中央の位置、h = 線量差の傾き。
    let h2 = 0;
    let along = 0;
    for (let c = 0; c < 3; c++) {
      const half = (hi[c] - lo[c]) / 2;
      const up = c === 0 ? value(m[0] + half, m[1], m[2]) : c === 1 ? value(m[0], m[1] + half, m[2]) : value(m[0], m[1], m[2] + half);
      slope[c] = (up - dose) / tolerance - diff;
      slope[c] /= half * weight[c];
      position[c] = (at[c] + m[c] - centre[c]) * weight[c];
      h2 += slope[c] * slope[c];
      along += slope[c] * position[c];
    }
    const k = (diff - along) / (1 + h2);
    for (let c = 0; c < 3; c++) m[c] = clamp(centre[c] - at[c] - (slope[c] * k) / weight[c], lo[c], hi[c]);
    consider(distance2(m[0], m[1], m[2]) + ((value(m[0], m[1], m[2]) - dose) / tolerance) ** 2);
  };

  const split = (): void => {
    let min = Infinity;
    let max = -Infinity;
    for (let n = 0; n < 8; n++) {
      const u = n & 1 ? hi[0] : lo[0];
      const v = n & 2 ? hi[1] : lo[1];
      const w = n & 4 ? hi[2] : lo[2];
      const x = value(u, v, w);
      if (x < min) min = x;
      if (x > max) max = x;
      consider(distance2(u, v, w) + ((x - dose) / tolerance) ** 2);
    }
    // 参照点にいちばん近い点。下限の距離でもある。
    const u = clamp(centre[0] - at[0], lo[0], hi[0]);
    const v = clamp(centre[1] - at[1], lo[1], hi[1]);
    const w = clamp(centre[2] - at[2], lo[2], hi[2]);
    const near = distance2(u, v, w);
    consider(near + ((value(u, v, w) - dose) / tolerance) ** 2);
    const gap = Math.max(0, min - dose, dose - max) / tolerance;
    if (near + gap * gap >= limit()) return;

    let axis = 0;
    let size = 0;
    for (let c = 0; c < 3; c++) {
      const s = (hi[c] - lo[c]) * weight[c];
      if (s > size) {
        size = s;
        axis = c;
      }
    }
    if (size <= MIN_BOX) {
      project();
      return;
    }
    const from = lo[axis];
    const to = hi[axis];
    const mid = (from + to) / 2;
    const lowerFirst = centre[axis] - at[axis] <= mid;
    for (let half = 0; half < 2; half++) {
      const lower = (half === 0) === lowerFirst;
      lo[axis] = lower ? from : mid;
      hi[axis] = lower ? mid : to;
      split();
    }
    lo[axis] = from;
    hi[axis] = to;
  };

  return (world: Vec3, referenceDose: number, doseTolerance: number, start: number): number => {
    applyMat4(worldToIndex, world[0], world[1], world[2], centre);
    dose = referenceDose;
    tolerance = doseTolerance;
    best = start;
    // 合格できる位置は、距離許容の内側にしかない。
    const range = [0, 1, 2].map((c) => [
      Math.max(0, Math.floor(centre[c] - 1 / weight[c])),
      Math.min(dims[c] - 2, Math.floor(centre[c] + 1 / weight[c])),
    ]);
    const cells: [number, number, number, number][] = [];
    for (let k = range[2][0]; k <= range[2][1]; k++) {
      for (let j = range[1][0]; j <= range[1][1]; j++) {
        for (let i = range[0][0]; i <= range[0][1]; i++) {
          at[0] = i;
          at[1] = j;
          at[2] = k;
          const near = distance2(clamp(centre[0] - i, 0, 1), clamp(centre[1] - j, 0, 1), clamp(centre[2] - k, 0, 1));
          if (near < 1) cells.push([near, i, j, k]);
        }
      }
    }
    cells.sort((a, b) => a[0] - b[0]);
    for (const [near, i, j, k] of cells) {
      if (near >= limit()) break;
      const n = (k * ny + j) * nx + i;
      let covered = true;
      for (let c = 0; c < 8; c++) {
        corner[c] = data[n + (c & 1) + (c & 2 ? nx : 0) + (c & 4 ? nx * ny : 0)];
        if (Number.isNaN(corner[c])) covered = false;
      }
      if (!covered) continue;
      at[0] = i;
      at[1] = j;
      at[2] = k;
      split();
    }
    return best;
  };
}

export function computeGamma(spec: GammaSpec, onProgress?: (fraction: number) => void): GammaResult {
  const { reference, evaluated, normalization } = spec;
  const ddFraction = positive(spec.doseDifferencePercent, "doseDifferencePercent") / 100;
  const dta = positive(spec.distanceToAgreementMm, "distanceToAgreementMm");
  const maxGamma = positive(spec.maxGamma, "maxGamma");
  const step = positive(spec.stepMm, "stepMm");
  const radius = maxGamma * dta;
  if (radius / step > MAX_STEPS_PER_RADIUS) throw new GammaInputError("gamma.parameter", "stepMm is too small for the search radius");
  if (maxGamma < 1) throw new GammaInputError("gamma.parameter", "maxGamma must be at least 1");
  if (normalization?.kind !== "global" && normalization?.kind !== "local") {
    throw new GammaInputError("gamma.parameter", "normalization must be global or local");
  }
  checkVolume(reference.volume, "reference");
  checkVolume(evaluated.volume, "evaluated", true);
  if (!reference.frameOfReferenceUid || reference.frameOfReferenceUid !== evaluated.frameOfReferenceUid) {
    throw new GammaInputError("gamma.frameOfReference", "the two doses are not in the same frame of reference");
  }
  if (reference.unit !== evaluated.unit) throw new GammaInputError("gamma.units", "dose units differ");

  const ref = reference.volume;
  let scaleDose = 0;
  if (normalization.kind === "global") {
    scaleDose = positive(normalization.referenceDose, "referenceDose");
  } else {
    for (const v of ref.data) if (v > scaleDose) scaleDose = v;
  }
  const cutoffPercent = spec.cutoffPercentOfReference ?? 0;
  if (!(cutoffPercent >= 0) || !Number.isFinite(cutoffPercent)) {
    throw new GammaInputError("gamma.parameter", "cutoffPercentOfReference must be 0 or more");
  }
  const cutoff = (cutoffPercent / 100) * scaleDose;

  const offsets = searchOffsets(ref, radius, step, dta);
  const stepD2 = (step / dta) ** 2;
  /** 今の参照点で、各探索点で読んだ評価線量（内側の隣を使い回す）。 */
  const sampled = new Float64Array(offsets.length);
  // 参照が 1 枚・1 列のときは面の外を探さないので、区画の絞り込みもしない。
  const searchCells = ref.dims.every((n) => n > 1) ? createCellSearch(evaluated.volume, dta) : null;
  const [nx, ny, nz] = ref.dims;
  const gamma = new Float32Array(ref.data.length).fill(NaN);
  const world: Vec3 = [0, 0, 0];
  const scratch: Vec3 = [0, 0, 0];
  const summary = { evaluated: 0, passed: 0, failed: 0, belowCutoff: 0, outOfCoverage: 0 };
  let sum = 0;
  let max = 0;
  const max2 = maxGamma * maxGamma;

  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const n = (k * ny + j) * nx + i;
        const dose = ref.data[n];
        if (!(dose >= cutoff)) {
          if (Number.isNaN(dose)) summary.outOfCoverage++;
          else summary.belowCutoff++;
          continue;
        }
        const tolerance = ddFraction * (normalization.kind === "global" ? scaleDose : Math.abs(dose));
        applyMat4(ref.indexToWorld, i, j, k, world);
        // 参照点そのものを評価分布が覆っていないなら、周りの点だけでは最小値を言えない。
        const centre = sampleAt(evaluated.volume, world[0], world[1], world[2], scratch);
        if (Number.isNaN(centre) || !(tolerance > 0)) {
          summary.outOfCoverage++;
          continue;
        }
        let best = max2;
        for (let index = 0; index < offsets.length; index++) {
          const o = offsets[index];
          if (o.reach2 >= best) break; // 近い順なので、これより先は点も線分も小さくならない
          const value = sampleAt(evaluated.volume, world[0] + o.x, world[1] + o.y, world[2] + o.z, scratch);
          sampled[index] = value;
          if (Number.isNaN(value)) continue;
          const diff = (value - dose) / tolerance;
          const g2 = o.d2 + diff * diff;
          if (g2 < best) best = g2;
          for (const { index: from, k: steps } of o.inner) {
            const a = offsets[from];
            const diffA = (sampled[from] - dose) / tolerance;
            const b = diff - diffA;
            // 線分 a → o の割合 t での (距離² + 線量差²) が最小になる t。端は格子点として調べ済み。
            const t = -(steps * stepD2 + diffA * b) / (stepD2 + b * b);
            if (!(t > 0 && t < 1)) continue;
            const d2 = a.d2 + (2 * steps + t) * t * stepD2;
            if (!(d2 + (diffA + b * t) ** 2 < best)) continue;
            const v = sampleAt(evaluated.volume, world[0] + a.x + (o.x - a.x) * t, world[1] + a.y + (o.y - a.y) * t, world[2] + a.z + (o.z - a.z) * t, scratch);
            const between = d2 + ((v - dose) / tolerance) ** 2;
            if (between < best) best = between;
          }
        }
        if (best > 1 && searchCells) best = searchCells(world, dose, tolerance, best);
        const g = Math.sqrt(best);
        gamma[n] = g;
        summary.evaluated++;
        if (g <= 1) summary.passed++;
        else summary.failed++;
        sum += g;
        if (g > max) max = g;
      }
    }
    onProgress?.((k + 1) / nz);
  }

  return {
    gamma,
    summary: {
      ...summary,
      passRate: summary.evaluated ? summary.passed / summary.evaluated : null,
      gammaMean: summary.evaluated ? sum / summary.evaluated : null,
      gammaMax: summary.evaluated ? max : null,
      searchRadiusMm: radius,
      stepMm: step,
    },
  };
}
