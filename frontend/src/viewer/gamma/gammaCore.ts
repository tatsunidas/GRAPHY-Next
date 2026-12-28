/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * ガンマ指数（Low ら 1998 の定義）: 参照の各点について、評価分布の周りの点との
 * sqrt((距離/距離許容)² + (線量差/線量許容)²) の最小値。評価分布は三線形補間で、
 * 参照点を中心とする刻み `stepMm` の格子を半径 `maxGamma × 距離許容` まで探す。
 *
 * <p>離散の探索なので、値は連続な最小値以上になる（過大側にだけ外れる）。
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

function checkVolume(v: RegVolume, name: string): void {
  if (v.dims.some((n) => !(n >= 1)) || v.spacing.some((s) => !(s > 0)) || v.data.length !== v.dims[0] * v.dims[1] * v.dims[2]) {
    throw new GammaInputError("gamma.grid", `${name}: degenerate grid`);
  }
  const m = v.indexToWorld;
  const axis = (c: number): Vec3 => [m[c] / v.spacing[c], m[4 + c] / v.spacing[c], m[8 + c] / v.spacing[c]];
  const [a, b] = [axis(0), axis(1)];
  if (Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) > ORTHOGONAL_TOLERANCE) {
    throw new GammaInputError("gamma.grid", `${name}: row and column directions are not orthogonal`);
  }
}

interface Offset {
  x: number;
  y: number;
  z: number;
  /** (距離/距離許容)²。 */
  d2: number;
}

/** 参照の格子の軸に沿った探索点（近い順）。格子が 1 枚・1 列の軸は探さない。 */
function searchOffsets(reference: RegVolume, radius: number, step: number, dta: number): Offset[] {
  const m = reference.indexToWorld;
  const axes = [0, 1, 2]
    .filter((c) => reference.dims[c] > 1)
    .map((c) => [m[c] / reference.spacing[c], m[4 + c] / reference.spacing[c], m[8 + c] / reference.spacing[c]]);
  const n = Math.floor(radius / step + 1e-9);
  let out: Offset[] = [{ x: 0, y: 0, z: 0, d2: 0 }];
  let lengths = [0];
  for (const axis of axes) {
    const next: Offset[] = [];
    const nextLengths: number[] = [];
    for (let o = 0; o < out.length; o++) {
      for (let s = -n; s <= n; s++) {
        const l2 = lengths[o] + (s * step) ** 2;
        if (l2 > radius * radius * (1 + 1e-9)) continue;
        next.push({ x: out[o].x + axis[0] * s * step, y: out[o].y + axis[1] * s * step, z: out[o].z + axis[2] * s * step, d2: l2 / (dta * dta) });
        nextLengths.push(l2);
      }
    }
    out = next;
    lengths = nextLengths;
  }
  return out.sort((a, b) => a.d2 - b.d2);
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
  checkVolume(evaluated.volume, "evaluated");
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
        for (const o of offsets) {
          if (o.d2 >= best) break; // 近い順なので、これより先は小さくならない
          const value = sampleAt(evaluated.volume, world[0] + o.x, world[1] + o.y, world[2] + o.z, scratch);
          if (Number.isNaN(value)) continue;
          const g2 = o.d2 + ((value - dose) / tolerance) ** 2;
          if (g2 < best) best = g2;
        }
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
