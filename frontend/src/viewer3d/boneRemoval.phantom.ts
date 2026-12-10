/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 骨の塊の抽出のテスト用の合成ファントム（テストとベンチだけが使う。本体は import しない）。
 *
 * 各物体は**解析的な符号付き距離（SDF）**で定義し、値は「縁の値 = 背景 + Δ·Φ(−d/σ_psf)」
 * （物体の値で背景を上塗りする。d は物体の外側が正の SDF）で作る。これは SDF の勾配方向に沿って
 * 厳密にガウスの階段（誤差関数の縁）になるので、縁の幅の解析解がファントムの設定値だけから出せる。
 * 数値はファントムの設定値で、臨床の値ではない。雑音は種固定の正規乱数（全ボクセル同じ SD）。
 *
 * 形（単位 mm、ボリュームの中心が原点、z は 0〜(nz−1)·sz）:
 *  - 椎体: z 軸の円柱（皮質の殻 + 髄質。髄質の値は造影した内腔の値の範囲）
 *  - 大動脈: 椎体に一部で接する太い管（接する所は椎体が上書き）
 *  - 椎体に触れる細い管: 椎体の反対側の細い血管（縁の幅の測定を長く伸ばす線を作る）
 *  - 骨の輪: xy 面のトーラス。その穴を z 方向に通る細い血管
 *  - 骨に触れない石灰化: 小さな球
 */

export interface PhantomOptions {
  dims?: [number, number, number];
  spacing?: [number, number, number];
  seed?: number;
  noiseSd?: number;
  /** PSF の標準偏差（mm）。 */
  sigmaPsf?: number;
  bgHu?: number;
  /** 皮質・骨の輪の値。 */
  boneHu?: number;
  lumenHu?: number;
  marrowHu?: number;
  calcHu?: number;
}

export interface Phantom {
  data: Float32Array;
  dims: [number, number, number];
  spacing: [number, number, number];
  opts: Required<PhantomOptions>;
  /** 各物体の SDF（外側が正・mm）。 */
  sdf: {
    vertebra: Float32Array;
    marrow: Float32Array;
    aorta: Float32Array;
    thinTouch: Float32Array;
    ring: Float32Array;
    ringVessel: Float32Array;
    calc: Float32Array;
  };
  /** 各物体の中心などの設定（添字を作る・拾う点に使う）。 */
  geom: { vertebraCenter: [number, number]; vertebraRadius: number; cortexMm: number; aortaCenter: [number, number]; aortaRadius: number; ringCenter: [number, number, number]; calcCenter: [number, number, number] };
  index: (i: number, j: number, k: number) => number;
  /** mm（ボリューム中心が原点）から最寄りの添字。 */
  indexAt: (xMm: number, yMm: number, zMm: number) => number;
}

/** Abramowitz & Stegun 7.1.26（最大誤差 1.5e-7）。本体の実装とは独立。 */
export function phiRef(x: number): number {
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z);
  return x >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y);
}

function mulberry32(a: number): () => number {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function makePhantom(options: PhantomOptions = {}): Phantom {
  const o: Required<PhantomOptions> = {
    dims: [96, 96, 80],
    spacing: [0.7, 0.7, 1.0],
    seed: 12345,
    noiseSd: 15,
    sigmaPsf: 0.64,
    bgHu: 40,
    boneHu: 1200,
    lumenHu: 350,
    marrowHu: 345,
    calcHu: 700,
    ...options,
  };
  const [nx, ny, nz] = o.dims;
  const [sx, sy, sz] = o.spacing;
  const N = nx * ny * nz;
  const geom = {
    vertebraCenter: [-12, 0] as [number, number],
    vertebraRadius: 12,
    cortexMm: 3,
    aortaCenter: [11.5, 0] as [number, number],
    aortaRadius: 12.5,
    ringCenter: [-12, 24, ((nz - 1) * sz) / 2] as [number, number, number],
    calcCenter: [-12, -24, ((nz - 1) * sz) / 2] as [number, number, number],
  };
  const zMid = ((nz - 1) * sz) / 2;
  const hv = 32;
  const sdf = {
    vertebra: new Float32Array(N),
    marrow: new Float32Array(N),
    aorta: new Float32Array(N),
    thinTouch: new Float32Array(N),
    ring: new Float32Array(N),
    ringVessel: new Float32Array(N),
    calc: new Float32Array(N),
  };
  const cyl = (rho: number, dz: number, R: number, h: number) => {
    const qx = rho - R;
    const qy = Math.abs(dz) - h;
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0);
  };
  const rand = mulberry32(o.seed);
  const data = new Float32Array(N);
  const paint = (v: number, m: number, d: number) => v + (m - v) * phiRef(-d / o.sigmaPsf);
  const [vx, vy] = geom.vertebraCenter;
  const [ax, ay] = geom.aortaCenter;
  const tx = vx - geom.vertebraRadius - 1.5 + 0.5;
  const [rx, ry, rz] = geom.ringCenter;
  const [cx, cy, cz] = geom.calcCenter;
  let spare = NaN;
  const normal = () => {
    if (!Number.isNaN(spare)) {
      const s = spare;
      spare = NaN;
      return s;
    }
    const u = Math.max(rand(), 1e-12);
    const v = rand();
    const r = Math.sqrt(-2 * Math.log(u));
    spare = r * Math.sin(2 * Math.PI * v);
    return r * Math.cos(2 * Math.PI * v);
  };
  let n = 0;
  for (let k = 0; k < nz; k++) {
    const z = k * sz;
    for (let j = 0; j < ny; j++) {
      const y = (j - (ny - 1) / 2) * sy;
      for (let i = 0; i < nx; i++, n++) {
        const x = (i - (nx - 1) / 2) * sx;
        const dVert = cyl(Math.hypot(x - vx, y - vy), z - zMid, geom.vertebraRadius, hv);
        const dMarrow = cyl(Math.hypot(x - vx, y - vy), z - zMid, geom.vertebraRadius - geom.cortexMm, hv - geom.cortexMm);
        const dAorta = Math.hypot(x - ax, y - ay) - geom.aortaRadius;
        const dThin = Math.hypot(x - tx, y - 0) - 1.5;
        const rhoRing = Math.hypot(x - rx, y - ry);
        const dRing = Math.hypot(rhoRing - 5, z - rz) - 1.8;
        const dRingVessel = rhoRing - 1.2;
        const dCalc = Math.hypot(x - cx, y - cy, z - cz) - 2.5;
        sdf.vertebra[n] = dVert;
        sdf.marrow[n] = dMarrow;
        sdf.aorta[n] = dAorta;
        sdf.thinTouch[n] = dThin;
        sdf.ring[n] = dRing;
        sdf.ringVessel[n] = dRingVessel;
        sdf.calc[n] = dCalc;
        let v = o.bgHu;
        v = paint(v, o.lumenHu, dAorta);
        v = paint(v, o.lumenHu, dThin);
        v = paint(v, o.lumenHu, dRingVessel);
        v = paint(v, o.boneHu, dVert);
        v = paint(v, o.marrowHu, dMarrow);
        v = paint(v, o.boneHu, dRing);
        v = paint(v, o.calcHu, dCalc);
        data[n] = v + o.noiseSd * normal();
      }
    }
  }
  const index = (i: number, j: number, k: number) => i + nx * (j + ny * k);
  const indexAt = (xMm: number, yMm: number, zMm: number) =>
    index(Math.round(xMm / sx + (nx - 1) / 2), Math.round(yMm / sy + (ny - 1) / 2), Math.round(zMm / sz));
  return { data, dims: o.dims, spacing: o.spacing, opts: o, sdf, geom, index, indexAt };
}
