import { describe, expect, it } from "vitest";
import { gaussianSmooth, gaussianSmoothSteps } from "./regGeometry";
import {
  bytesPerVoxelOf,
  castLike,
  isValidSigmaMm,
  runSmoothing,
  sigmaVoxFromMm,
  smoothingFits,
} from "./volumeSmoothing";

/** 独立の参照実装: 軸ごとに素朴に畳み込む（端は複製）。 */
function reference(data: ArrayLike<number>, dims: [number, number, number], sigmaVox: [number, number, number]): Float64Array {
  let src = Float64Array.from(data as ArrayLike<number>);
  const [nx, ny, nz] = dims;
  for (let axis = 0; axis < 3; axis++) {
    const s = sigmaVox[axis];
    if (!(s > 1e-3)) continue;
    const r = Math.max(1, Math.ceil(3 * s));
    const w: number[] = [];
    let sum = 0;
    for (let t = -r; t <= r; t++) {
      const v = Math.exp(-0.5 * (t / s) ** 2);
      w.push(v);
      sum += v;
    }
    const dst = new Float64Array(src.length);
    for (let k = 0; k < nz; k++)
      for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++) {
          let acc = 0;
          for (let t = -r; t <= r; t++) {
            const ii = axis === 0 ? Math.min(nx - 1, Math.max(0, i + t)) : i;
            const jj = axis === 1 ? Math.min(ny - 1, Math.max(0, j + t)) : j;
            const kk = axis === 2 ? Math.min(nz - 1, Math.max(0, k + t)) : k;
            acc += (w[t + r] / sum) * src[(kk * ny + jj) * nx + ii];
          }
          dst[(k * ny + j) * nx + i] = acc;
        }
    src = dst;
  }
  return src;
}

function lcg(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
/** 標準正規（Box-Muller）。 */
function gauss(rand: () => number) {
  return Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());
}
const std = (a: ArrayLike<number>, lo = 0, hi = a.length) => {
  let n = 0, m = 0, q = 0;
  for (let i = lo; i < hi; i++) { n++; m += a[i]; q += a[i] * a[i]; }
  m /= n;
  return Math.sqrt(q / n - m * m);
};

describe("sigmaVoxFromMm / isValidSigmaMm", () => {
  it("mm を軸ごとの voxel へ（異方性ボクセル）", () => {
    expect(sigmaVoxFromMm(1, [0.5, 0.5, 2])).toEqual([2, 2, 0.5]);
    expect(sigmaVoxFromMm(0, [1, 1, 1])).toEqual([0, 0, 0]);
    expect(sigmaVoxFromMm(1, [0, 1, 1])).toEqual([0, 1, 1]);
  });
  it("範囲外・非数は不可", () => {
    for (const v of [0, 0.5, 3, 1.25]) expect(isValidSigmaMm(v)).toBe(true);
    for (const v of [-0.1, 3.01, NaN, Infinity, "1", null, undefined]) expect(isValidSigmaMm(v)).toBe(false);
  });
});

describe("gaussianSmoothSteps", () => {
  const dims: [number, number, number] = [9, 7, 5];
  const rand = lcg(7);
  const data = Float32Array.from({ length: 9 * 7 * 5 }, () => Math.floor(rand() * 1000));
  it("独立の参照実装と一致する（異方性の σ）", () => {
    const sig: [number, number, number] = [1.3, 0.7, 2.1];
    const ref = reference(data, dims, sig);
    const out = gaussianSmooth(data, dims, sig);
    let maxd = 0;
    for (let i = 0; i < ref.length; i++) maxd = Math.max(maxd, Math.abs(ref[i] - out[i]));
    expect(maxd).toBeLessThan(0.05);
  });
  it("generator は進み具合を yield し、gaussianSmooth と全要素一致する", () => {
    const sig: [number, number, number] = [1, 1, 1];
    const it = gaussianSmoothSteps(data, dims, sig);
    const progress: number[] = [];
    let step = it.next();
    while (!step.done) {
      progress.push(step.value);
      step = it.next();
    }
    expect(Array.from(step.value)).toEqual(Array.from(gaussianSmooth(data, dims, sig)));
    for (let i = 1; i < progress.length; i++) expect(progress[i]).toBeGreaterThanOrEqual(progress[i - 1]);
    expect(progress.every((p) => p > 0 && p <= 1)).toBe(true);
  });
  it("整数型の入力も受け、入力は書き換えない", () => {
    const i16 = Int16Array.from(data);
    const before = Array.from(i16);
    const out = gaussianSmooth(i16 as unknown as Float32Array, dims, [1, 1, 1]);
    expect(Array.from(i16)).toEqual(before);
    expect(out).toBeInstanceOf(Float32Array);
  });
  it("σ=0 は入力のコピー（別の配列）", () => {
    const out = gaussianSmooth(data, dims, [0, 0, 0]);
    expect(out).not.toBe(data);
    expect(Array.from(out)).toEqual(Array.from(data));
  });
});

describe("平滑化の統計（理論値）", () => {
  it("白色ノイズの標準偏差は 1/(2√π σ)^(3/2) 倍（σ=1.5, 2 voxel・内部のみ）", () => {
    const n = 40;
    const rand = lcg(11);
    const noise = Float32Array.from({ length: n * n * n }, () => 100 * gauss(rand));
    for (const sigma of [1.5, 2]) {
      const out = gaussianSmooth(noise, [n, n, n], [sigma, sigma, sigma]);
      // 端の複製の影響を避けて内部だけ測る
      const m = Math.ceil(3 * sigma) + 1;
      const inner: number[] = [];
      const innerIn: number[] = [];
      for (let k = m; k < n - m; k++) for (let j = m; j < n - m; j++) for (let i = m; i < n - m; i++) {
        inner.push(out[(k * n + j) * n + i]);
        innerIn.push(noise[(k * n + j) * n + i]);
      }
      const ratio = std(inner) / std(innerIn);
      const theory = 1 / Math.pow(2 * Math.sqrt(Math.PI) * sigma, 1.5);
      expect(ratio / theory).toBeGreaterThan(0.9);
      expect(ratio / theory).toBeLessThan(1.1);
    }
  });
  it("一様な球の内部の平均は変わらず、境界は広がる", () => {
    const n = 48;
    const c = (n - 1) / 2;
    const vol = new Float32Array(n * n * n);
    for (let k = 0; k < n; k++) for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) vol[(k * n + j) * n + i] = Math.hypot(i - c, j - c, k - c) < 14 ? 1000 : 0;
    const out = gaussianSmooth(vol, [n, n, n], [1.5, 1.5, 1.5]);
    expect(Math.abs(out[(24 * n + 24) * n + 24] - 1000)).toBeLessThan(0.5);
    // 元の境界の外 1 voxel は正の値（にじみ）、境界の内 1 voxel は 1000 未満
    const ix = Math.round(c + 14.5);
    expect(out[(24 * n + 24) * n + ix]).toBeGreaterThan(5);
    expect(out[(24 * n + 24) * n + (ix - 2)]).toBeLessThan(999.5);
    // 総和は保存される（端から離れているので）
    let s0 = 0, s1 = 0;
    for (let i = 0; i < vol.length; i++) { s0 += vol[i]; s1 += out[i]; }
    expect(Math.abs(s1 / s0 - 1)).toBeLessThan(1e-3);
  });
});

describe("castLike", () => {
  it("整数型は四捨五入し、型の範囲に収める", () => {
    const r = Float32Array.from([1.4, 1.5, -1.5, 40000, -40000, 2.49]);
    const out = castLike(new Int16Array(6), r);
    expect(out).toBeInstanceOf(Int16Array);
    expect(Array.from(out)).toEqual([1, 2, -1, 32767, -32768, 2]);
    expect(Array.from(castLike(new Uint8Array(1), Float32Array.from([300])))).toEqual([255]);
  });
  it("Float32 はそのまま（コピーしない）", () => {
    const r = Float32Array.from([1.25]);
    expect(castLike(new Float32Array(1), r)).toBe(r);
  });
  it("bytesPerVoxelOf", () => {
    expect(bytesPerVoxelOf(new Int16Array(1))).toBe(2);
    expect(bytesPerVoxelOf(new Float32Array(1))).toBe(4);
    expect(bytesPerVoxelOf([1, 2])).toBe(4);
  });
});

describe("smoothingFits", () => {
  it("境界: 必要量がちょうどバジェットなら収まり、1 MB 足りなければ収まらない", () => {
    const voxels = 256 * 256 * 256;
    const need = smoothingFits(voxels, 2, 1e9).neededMb;
    expect(smoothingFits(voxels, 2, need).fits).toBe(true);
    expect(smoothingFits(voxels, 2, need - 1).fits).toBe(false);
  });
  it("既定 2048 MB: 512x512x600 の Float32（約 3 GB）は収まらず、512x512x300 の Int16・256³ は収まる", () => {
    expect(smoothingFits(512 * 512 * 600, 4, 2048).fits).toBe(false);
    expect(smoothingFits(512 * 512 * 300, 2, 2048).fits).toBe(true);
    expect(smoothingFits(256 * 256 * 256, 2, 2048).fits).toBe(true);
  });
});

describe("runSmoothing", () => {
  const dims: [number, number, number] = [16, 16, 16];
  const src = Int16Array.from({ length: 16 * 16 * 16 }, (_, i) => (i * 37) % 500);
  it("元と同じ型で返し、進捗が単調に増えて 1 で終わる", async () => {
    const prog: number[] = [];
    let yields = 0;
    const out = await runSmoothing(src, dims, [1, 1, 1], 1, {
      isStale: () => false,
      onProgress: (p) => prog.push(p),
      sliceMs: 0,
      yieldToUi: async () => { yields++; },
    });
    expect(out).toBeInstanceOf(Int16Array);
    expect(out!.length).toBe(src.length);
    expect(yields).toBeGreaterThan(0);
    expect(prog[prog.length - 1]).toBe(1);
    for (let i = 1; i < prog.length; i++) expect(prog[i]).toBeGreaterThanOrEqual(prog[i - 1]);
  });
  it("古くなったら null（結果を捨てる）。元は書き換えない", async () => {
    const before = Array.from(src);
    let calls = 0;
    const out = await runSmoothing(src, dims, [1, 1, 1], 1, {
      isStale: () => ++calls > 1,
      sliceMs: 0,
      yieldToUi: async () => undefined,
    });
    expect(out).toBeNull();
    expect(Array.from(src)).toEqual(before);
  });
  it("mm→voxel: 異方性の間隔で、スライス方向を弱く平滑化する", async () => {
    // z の間隔が 4 倍なら、同じ σ(mm) でも z 方向はほとんど平滑化されない
    const d: [number, number, number] = [12, 12, 12];
    const v = new Float32Array(12 * 12 * 12);
    v[(6 * 12 + 6) * 12 + 6] = 1000;
    const out = (await runSmoothing(v, d, [1, 1, 4], 1.5, { isStale: () => false })) as Float32Array;
    const peak = out[(6 * 12 + 6) * 12 + 6];
    const nbX = out[(6 * 12 + 6) * 12 + 7];
    const nbZ = out[(7 * 12 + 6) * 12 + 6];
    expect(nbX).toBeGreaterThan(nbZ * 5); // 面内は広がり、z は 1.5/4=0.375 voxel でほぼ広がらない
    expect(peak).toBeGreaterThan(nbX);
  });
});
