import { beforeAll, describe, expect, it } from "vitest";
import {
  BitMask,
  LUMEN_FLOOR_HU,
  LUMEN_MIN_SAMPLES,
  checkLumen,
  softTissueNoise,
  collectLumen,
  dilateInBox,
  defaultLMaxMm,
  edgeWidth,
  estimateBoneRemovalBytes,
  fillCavities,
  findInteriorAlongRay,
  findSeedAbove,
  growAbove,
  normalCdf,
  normalQuantile,
  normalSf,
  planBoneRemoval,
  protectRegion,
  thresholdFromLumen,
  toRuns,
  truncatedVarianceRatio,
  withManualThreshold,
  type Box,
  type BoneRemovalResult,
  type BoneThreshold,
} from "./boneRemoval";
import { makePhantom, phiRef, type Phantom } from "./boneRemoval.phantom";

const drain = <T>(g: Generator<number, T>): T => {
  let r = g.next();
  while (!r.done) r = g.next();
  return r.value;
};
type Dims = [number, number, number];

// ── 実装とは独立な参照（数値積分と二分法） ──
const pdf = (x: number) => Math.exp((-x * x) / 2) / Math.sqrt(2 * Math.PI);
/** 上側確率 ∫_x^∞ φ を Simpson 則で（上端は x と 0 の大きい方 + 40）。 */
function sfIntegral(x: number): number {
  const a = x;
  const b = Math.max(x, 0) + 40;
  const n = 200000;
  const h = (b - a) / n;
  let s = pdf(a) + pdf(b);
  for (let i = 1; i < n; i++) s += pdf(a + i * h) * (i % 2 ? 4 : 2);
  return (s * h) / 3;
}
function quantileIntegral(p: number): number {
  let lo = -8;
  let hi = 8;
  for (let i = 0; i < 60; i++) {
    const m = (lo + hi) / 2;
    if (1 - sfIntegral(m) < p) lo = m;
    else hi = m;
  }
  return (lo + hi) / 2;
}
/** 縁の値 p = Φ(−d/σ) から d = −σ·Φ⁻¹(p)。phiRef の二分法。 */
const phiInvRef = (p: number) => {
  let lo = -10;
  let hi = 10;
  for (let i = 0; i < 200; i++) {
    const m = (lo + hi) / 2;
    if (phiRef(m) < p) lo = m;
    else hi = m;
  }
  return (lo + hi) / 2;
};

describe("正規分布の関数", () => {
  it("既知値", () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 12);
    expect(normalQuantile(0.975)).toBeCloseTo(1.959964, 6);
    expect(normalQuantile(0.5)).toBeCloseTo(0, 12);
    expect(normalQuantile(0.8413447460685429)).toBeCloseTo(1, 9);
    // N_v = 10⁶ のときの k（= −Φ⁻¹(10⁻⁶)）
    expect(-normalQuantile(1e-6)).toBeCloseTo(4.753424, 6);
    expect(normalSf(1.959964)).toBeCloseTo(0.025, 6);
  });
  it("独立な数値積分と一致する（裾も相対精度で）", () => {
    for (const x of [-3, -1, 0, 0.5, 1.96, 3, 4.75, 6]) {
      const ref = sfIntegral(x);
      expect(Math.abs(normalSf(x) - ref) / ref).toBeLessThan(1e-8);
    }
  });
  it("分位点は数値積分の逆と一致し、Φ と往復する", () => {
    for (const p of [1e-6, 1e-3, 0.01, 0.3, 0.975, 0.999999]) {
      expect(normalQuantile(p)).toBeCloseTo(quantileIntegral(p), 6);
      expect(normalCdf(normalQuantile(p))).toBeCloseTo(p, 12);
    }
    expect(normalQuantile(0)).toBe(-Infinity);
    expect(normalQuantile(1)).toBe(Infinity);
    expect(() => normalQuantile(1.5)).toThrow();
  });
  it("打ち切り正規分布の分散比 0.9733（3σ）", () => {
    expect(truncatedVarianceRatio(3)).toBeCloseTo(0.9733, 4);
    // 独立な数値積分: ∫_{-c}^{c} x²φ / ∫_{-c}^{c} φ
    const c = 3;
    const n = 100000;
    const h = (2 * c) / n;
    let num = 0;
    let den = 0;
    for (let i = 0; i <= n; i++) {
      const x = -c + i * h;
      const w = i === 0 || i === n ? 1 : i % 2 ? 4 : 2;
      num += w * x * x * pdf(x);
      den += w * pdf(x);
    }
    expect(truncatedVarianceRatio(3)).toBeCloseTo(num / den, 8);
  });
});

describe("内腔の標本としきい値", () => {
  let ph: Phantom;
  let aortaSeed: number;
  beforeAll(() => {
    ph = makePhantom();
    aortaSeed = ph.indexAt(11.5, 0, 40);
  });

  it("大動脈から 5000 個以上を集め、平均・SD が真値の標準誤差の範囲に入る", () => {
    const r = collectLumen(ph.data, ph.dims, aortaSeed);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.n).toBeGreaterThanOrEqual(LUMEN_MIN_SAMPLES);
    const t = thresholdFromLumen(r.values, ph.data);
    // 真値は設定値（平均 350 HU・雑音 SD 15 HU）。平均の標準誤差 σ/√n、SD の標準誤差 σ/√(2n)。
    expect(Math.abs(t.mean - 350)).toBeLessThan((3 * 15) / Math.sqrt(t.n));
    expect(Math.abs(t.sd - 15)).toBeLessThan((3 * 15) / Math.sqrt(2 * t.n));
  });

  it("打ち切りの補正: 雑音だけの大きな体積で SD が真値に 0.7% 以内（n = 40000）（補正なしだと 1.4% 低い）", () => {
    const dims: Dims = [80, 80, 40];
    const N = 80 * 80 * 40;
    const data = new Float32Array(N);
    let s = 7;
    const rnd = () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return (s + 0.5) / 4294967296;
    };
    for (let i = 0; i < N; i += 2) {
      const r = Math.sqrt(-2 * Math.log(rnd()));
      const a = 2 * Math.PI * rnd();
      data[i] = 350 + 15 * r * Math.cos(a);
      data[i + 1] = 350 + 15 * r * Math.sin(a);
    }
    const lum = collectLumen(data, dims, 20 * 80 * 80 + 40 * 80 + 40, 40000);
    expect(lum.ok).toBe(true);
    if (!lum.ok) return;
    const t = thresholdFromLumen(lum.values, data);
    expect(Math.abs(t.sd - 15) / 15).toBeLessThan(0.007);
  });

  // 直径 25 mm の縁の鋭い大動脈の、中心から外れた起点（半径に対する割合）。値の窓だけだと壁の中間の値が混ざる。
  for (const ratio of [0.5, 0.78, 0.8]) {
    it(`中心から半径の ${ratio * 100}% の起点でも、平均・SD が真値の標準誤差の範囲に入る`, () => {
      const r = collectLumen(ph.data, ph.dims, ph.indexAt(11.5, -12.5 * ratio, 40));
      if (!r.ok) throw new Error("lumen");
      const t = thresholdFromLumen(r.values, ph.data);
      expect(r.n).toBeGreaterThanOrEqual(LUMEN_MIN_SAMPLES);
      expect(Math.abs(t.mean - 350)).toBeLessThan((3 * 15) / Math.sqrt(t.n));
      expect(Math.abs(t.sd - 15)).toBeLessThan((3 * 15) / Math.sqrt(2 * t.n));
    });
  }

  it("T は独立計算の μ + Φ⁻¹(1−1/N_v)·σ と一致し、期待誤除去数は 1 以下", () => {
    const lum = collectLumen(ph.data, ph.dims, aortaSeed);
    if (!lum.ok) throw new Error("lumen");
    const t = thresholdFromLumen(lum.values, ph.data);
    let nv = 0;
    for (let i = 0; i < ph.data.length; i++) if (Math.abs(ph.data[i] - t.mean) <= 3 * t.sd) nv++;
    expect(t.nv).toBe(nv);
    const kRef = quantileIntegral(1 - 1 / nv);
    expect(t.k).toBeCloseTo(kRef, 3);
    expect(t.T).toBeCloseTo(t.mean + kRef * t.sd, 1);
    expect(t.expectedFalse).toBeLessThanOrEqual(1 + 1e-9);
    expect(t.expectedFalse).toBeGreaterThan(0.99);
    expect(t.manual).toBe(false);
    const m = withManualThreshold(t, t.mean + 3 * t.sd);
    expect(m.manual).toBe(true);
    expect(m.k).toBeCloseTo(3, 9);
    expect(m.expectedFalse).toBeCloseTo(t.nv * sfIntegral(3), 3);
  });

  it("標本が足りなければしきい値を作らない（小さな石灰化・分散 0・範囲外）", () => {
    const calc = ph.indexAt(-12, -24, 40);
    const r = collectLumen(ph.data, ph.dims, calc);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toBe("insufficient");
      expect(r.n).toBeLessThan(LUMEN_MIN_SAMPLES);
    }
    const flat = new Float32Array(20 * 20 * 20).fill(100);
    const z = collectLumen(flat, [20, 20, 20], 0, 100);
    expect(z.ok === false && z.reason).toBe("zero-variance");
    const b = collectLumen(flat, [20, 20, 20], -1);
    expect(b.ok === false && b.reason).toBe("bad-seed");
  });
});

describe("起点・領域成長", () => {
  it("findSeedAbove: 縁の近くでは最初の T 以上を返し、骨の無い所では null", () => {
    const ph = makePhantom();
    const T = 413;
    const i = ph.indexAt(-12, 12.5, 40); // 椎体の表面のすぐ外
    const s = findSeedAbove(ph.data, ph.dims, ph.spacing, i, T, 4);
    expect(s).not.toBeNull();
    expect(ph.data[s!]).toBeGreaterThanOrEqual(T);
    // 返した点は探索半径の中で最も近い（半径内の他の T 以上はより遠いか同じ）
    const [nx, ny] = ph.dims;
    const at = (n: number) => [n % nx, Math.floor(n / nx) % ny, Math.floor(n / (nx * ny))];
    const dist = (n: number) => {
      const a = at(n);
      const c = at(i);
      return Math.hypot((a[0] - c[0]) * 0.7, (a[1] - c[1]) * 0.7, a[2] - c[2]);
    };
    const best = dist(s!);
    for (let k = 0; k < 800; k++) {
      const n = ph.indexAt(-12 + (k % 20) * 0.5 - 5, 12.5 + (Math.floor(k / 20) % 20) * 0.3 - 3, 40);
      if (ph.data[n] >= T && dist(n) <= 4) expect(dist(n) + 1e-9).toBeGreaterThanOrEqual(best);
    }
    expect(findSeedAbove(ph.data, ph.dims, ph.spacing, ph.indexAt(20, -30, 40), T, 4)).toBeNull();
  });

  it("growAbove: 6 連結は辺でだけ触れる 2 ブロックをつなげず、26 連結はつなげる", () => {
    const dims: Dims = [6, 6, 4];
    const data = new Float32Array(6 * 6 * 4);
    const at = (i: number, j: number, k: number) => i + 6 * (j + 6 * k);
    for (let k = 0; k < 2; k++)
      for (let j = 0; j < 2; j++)
        for (let i = 0; i < 2; i++) {
          data[at(i, j, k)] = 1000;
          data[at(i + 2, j + 2, k)] = 1000; // A の (1,1,k) と B の (2,2,k) は xy で辺だけ接する
        }
    const six = drain(growAbove(data, dims, at(0, 0, 0), 500))!;
    expect(six.count).toBe(8);
    const tw = drain(growAbove(data, dims, at(0, 0, 0), 500, { connectivity: 26 }))!;
    expect(tw.count).toBe(16);
    expect(six.box).toEqual({ x0: 0, x1: 2, y0: 0, y1: 2, z0: 0, z1: 2 });
    expect(drain(growAbove(data, dims, at(5, 5, 3), 500))).toBeNull();
  });

  it("protectRegion: [lo, T) の 6 連結だけ。範囲外の起点は null", () => {
    const dims: Dims = [8, 4, 4];
    const data = new Float32Array(8 * 4 * 4).fill(0);
    const at = (i: number, j: number, k: number) => i + 8 * (j + 4 * k);
    for (let i = 0; i < 4; i++) data[at(i, 1, 1)] = 350;
    data[at(4, 1, 1)] = 900; // T 以上は含めない
    data[at(5, 1, 1)] = 350; // 900 で切れるので別
    const r = drain(protectRegion(data, dims, at(0, 1, 1), 300, 440))!;
    expect(r.count).toBe(4);
    expect(r.mask.get(at(3, 1, 1))).toBe(true);
    expect(r.mask.get(at(5, 1, 1))).toBe(false);
    expect(drain(protectRegion(data, dims, at(0, 0, 0), 300, 440))).toBeNull();
  });
});

describe("空洞の埋め", () => {
  const dims: Dims = [9, 9, 9];
  const at = (i: number, j: number, k: number) => i + 9 * (j + 9 * k);
  const shell = (lo: number, hi: number, cav: (i: number, j: number, k: number) => boolean) => {
    const m = new BitMask(729);
    let box: Box = { x0: 9, x1: 0, y0: 9, y1: 0, z0: 9, z1: 0 };
    for (let k = lo; k <= hi; k++)
      for (let j = lo; j <= hi; j++)
        for (let i = lo; i <= hi; i++) {
          if (cav(i, j, k)) continue;
          m.set(at(i, j, k));
          box = { x0: Math.min(box.x0, i), x1: Math.max(box.x1, i + 1), y0: Math.min(box.y0, j), y1: Math.max(box.y1, j + 1), z0: Math.min(box.z0, k), z1: Math.max(box.z1, k + 1) };
        }
    return { m, box };
  };
  const inner = (i: number, j: number, k: number) => i >= 3 && i <= 5 && j >= 3 && j <= 5 && k >= 3 && k <= 5;

  it("閉じた殻の中は埋まり、埋めた数を返す", () => {
    const { m, box } = shell(2, 6, inner);
    expect(drain(fillCavities(m, dims, box))).toBe(27);
    expect(m.get(at(4, 4, 4))).toBe(true);
    expect(m.count()).toBe(125);
  });
  it("穴の開いた殻（外周とつながる）は埋めない", () => {
    const { m, box } = shell(2, 6, (i, j, k) => inner(i, j, k) || (i === 4 && j === 4 && k === 2));
    expect(drain(fillCavities(m, dims, box))).toBe(0);
    expect(m.get(at(4, 4, 4))).toBe(false);
  });
  it("辺でだけ外周に触れる隙間は閉じている（面でつながる向きだけで外周とつなぐ）", () => {
    // 殻の辺のボクセル (2,2,3) を抜く。外周とは面でつながるが、内部 (3,3,3) とは辺でしか触れない
    const { m, box } = shell(2, 6, (i, j, k) => inner(i, j, k) || (i === 2 && j === 2 && k === 3));
    expect(drain(fillCavities(m, dims, box))).toBe(27);
    expect(m.get(at(4, 4, 4))).toBe(true);
    expect(m.get(at(2, 2, 3))).toBe(false);
  });
  it("保護領域を含む空洞は埋めない", () => {
    const { m, box } = shell(2, 6, inner);
    const p = new BitMask(729);
    p.set(at(4, 4, 4));
    expect(drain(fillCavities(m, dims, box, p))).toBe(0);
    expect(m.get(at(4, 4, 4))).toBe(false);
  });
  it("ボリュームの端で開いている腔は埋めない", () => {
    const m = new BitMask(729);
    let n = 0;
    for (let k = 0; k <= 4; k++)
      for (let j = 0; j <= 4; j++)
        for (let i = 0; i <= 4; i++) {
          // i=0 の面は殻の外側（ボリュームの外）に接する。中 (1..3) は i=0 の面に穴 (0,2,2) を開ける
          const cav = i >= 1 && i <= 3 && j >= 1 && j <= 3 && k >= 1 && k <= 3;
          const hole = i === 0 && j === 2 && k === 2;
          if (cav || hole) continue;
          m.set(at(i, j, k));
          n++;
        }
    expect(drain(fillCavities(m, dims, { x0: 0, x1: 5, y0: 0, y1: 5, z0: 0, z1: 5 }))).toBe(0);
  });
});

describe("縁の幅と膨張", () => {
  it("dilateInBox: 全体で距離変換したのと同じ（不等間隔・板の境界をまたぐ）", () => {
    const dims: Dims = [40, 36, 30];
    const spacing: [number, number, number] = [0.7, 0.7, 1.0];
    const m = new BitMask(40 * 36 * 30);
    const pts: number[][] = [
      [10, 10, 3],
      [30, 20, 15],
      [20, 30, 28],
    ];
    for (const [i, j, k] of pts) m.set(i + 40 * (j + 36 * k));
    const box: Box = { x0: 10, x1: 31, y0: 10, y1: 31, z0: 3, z1: 29 };
    const r = 3.1;
    const out = drain(dilateInBox(m, dims, spacing, box, r, 3000)); // 小さな作業域で多くの板に分ける
    // 参照: 全点について最寄りの種までの距離を直接測る
    for (let k = 0; k < 30; k++)
      for (let j = 0; j < 36; j++)
        for (let i = 0; i < 40; i++) {
          let inside = false;
          for (const [pi, pj, pk] of pts) if (Math.hypot((i - pi) * 0.7, (j - pj) * 0.7, k - pk) <= r + 1e-9) inside = true;
          expect(out.get(i + 40 * (j + 36 * k))).toBe(inside);
        }
    expect(m.count()).toBe(3);
  });

  it("toRuns は mask と往復し、1 区間は 1 行を超えない", () => {
    const dims: Dims = [10, 5, 4];
    const m = new BitMask(200);
    for (const n of [0, 1, 2, 9, 10, 11, 39, 40, 49, 150, 199]) m.set(n);
    const runs = drain(toRuns(m, dims, { x0: 0, x1: 10, y0: 0, y1: 5, z0: 0, z1: 4 }));
    const back = new BitMask(200);
    for (let r = 0; r < runs.length; r += 2) {
      expect(Math.floor(runs[r] / 10)).toBe(Math.floor((runs[r] + runs[r + 1] - 1) / 10));
      for (let n = runs[r]; n < runs[r] + runs[r + 1]; n++) back.set(n);
    }
    expect(Array.from(back.bits)).toEqual(Array.from(m.bits));
  });

  it("edgeWidth: 内腔に囲まれた塊は線が全部外れ、測れない（消さない）", () => {
    const dims: Dims = [40, 40, 40];
    const data = new Float32Array(40 ** 3).fill(350);
    const m = new BitMask(40 ** 3);
    for (let k = 15; k < 25; k++) for (let j = 15; j < 25; j++) for (let i = 15; i < 25; i++) {
      data[i + 40 * (j + 40 * k)] = 1000;
      m.set(i + 40 * (j + 40 * k));
    }
    // 角丸めに相当する値のなだらかさ: 縁を 1 ボクセルだけ 600 へ
    const box: Box = { x0: 15, x1: 25, y0: 15, y1: 25, z0: 15, z1: 25 };
    const r = drain(edgeWidth(data, dims, [1, 1, 1], m, box, { mean: 350, sd: 15, T: 440 }, { lMaxMm: 4 }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.valid).toBe(0);
  });

  describe("縁の幅 r はファントムの解析解に一致する", () => {
    const cases: Array<[number, number]> = [
      [1200, 0.64],
      [1200, 1.5],
      [700, 0.5],
      [700, 1.0],
      [700, 2.0],
    ];
    for (const [bone, sigma] of cases) {
      it(`皮質 ${bone} HU・PSF σ ${sigma} mm`, () => {
        const ph = makePhantom({ boneHu: bone, sigmaPsf: sigma });
        const lum = collectLumen(ph.data, ph.dims, ph.indexAt(11.5, 0, 40));
        if (!lum.ok) throw new Error("lumen");
        const th = thresholdFromLumen(lum.values, ph.data);
        const seed = findSeedAbove(ph.data, ph.dims, ph.spacing, ph.indexAt(-12, 8, 40), th.T, 4)!;
        const g = drain(growAbove(ph.data, ph.dims, seed, th.T))!;
        drain(fillCavities(g.mask, ph.dims, g.box));
        const e = drain(edgeWidth(ph.data, ph.dims, ph.spacing, g.mask, g.box, th, { lMaxMm: defaultLMaxMm(ph.spacing) }));
        expect(e.ok).toBe(true);
        if (!e.ok) return;
        // 解析解: 縁は p = Φ(−d/σ)。p_T = (T−bg)/(bone−bg)、p_L = (μ−3σ_v−bg)/(bone−bg) で r = σ(Φ⁻¹(p_T) − Φ⁻¹(p_L))
        const D = bone - 40;
        const rAn = sigma * (phiInvRef((th.T - 40) / D) - phiInvRef((th.mean - 3 * th.sd - 40) / D));
        expect(rAn).toBeGreaterThan(0.14);
        expect(Math.abs(e.rMm - rAn)).toBeLessThanOrEqual(0.175); // 刻み（最小間隔の 1/2）の半分
        // 大動脈と細い管に接する線は数えられない（外れた線がある）
        expect(e.excluded).toBeGreaterThan(100);
        expect(e.valid).toBeGreaterThan(5000);
      });
    }
  });
});

interface PlanCase {
  ph: Phantom;
  th: BoneThreshold;
  res: Extract<BoneRemovalResult, { ok: true }>;
  removed: Uint8Array;
}
const asMask = (runs: Int32Array, N: number) => {
  const m = new Uint8Array(N);
  for (let r = 0; r < runs.length; r += 2) for (let n = runs[r]; n < runs[r] + runs[r + 1]; n++) m[n] = 1;
  return m;
};
function planCase(opts: Parameters<typeof makePhantom>[0], protect?: BitMask | null): PlanCase {
  const ph = makePhantom(opts);
  const lum = collectLumen(ph.data, ph.dims, ph.indexAt(11.5, 0, 40));
  if (!lum.ok) throw new Error("lumen");
  const th = thresholdFromLumen(lum.values, ph.data);
  const pick = ph.indexAt(-12, 8, 40); // 髄質の中（T 未満）。起点は近くの皮質に移る
  const res = drain(planBoneRemoval(ph.data, ph.dims, ph.spacing, { pickIdx: pick, stats: th, protect }));
  if (!res.ok) throw new Error("plan: " + res.reason);
  return { ph, th, res, removed: asMask(res.runs, ph.data.length) };
}
const countWhere = (ph: Phantom, pred: (n: number) => boolean, over?: Uint8Array) => {
  let c = 0;
  for (let n = 0; n < ph.data.length; n++) if (pred(n) && (!over || over[n])) c++;
  return c;
};
/** 大動脈と骨の接する側で、T 以上の殻が骨の表面から内腔側へ伸びる距離（解析解）: d = −σ·Φ⁻¹((T−内腔)/(骨−内腔))。 */
const contactReach = (o: Phantom["opts"], T: number) => -o.sigmaPsf * phiInvRef((T - o.lumenHu) / (o.boneHu - o.lumenHu));

describe("骨の塊の決定（ファントム全体）", () => {
  let A: PlanCase; // 縁が鋭い（皮質 1200 HU・σ 0.64 mm）
  beforeAll(() => {
    A = planCase({});
  });

  it("椎体（皮質＋髄質）の 99.5% 以上が消え、髄質が埋まる", () => {
    const { ph, res, removed } = A;
    const bone = countWhere(ph, (n) => ph.sdf.vertebra[n] < 0);
    expect(countWhere(ph, (n) => ph.sdf.vertebra[n] < 0, removed) / bone).toBeGreaterThan(0.995);
    const marrow = countWhere(ph, (n) => ph.sdf.marrow[n] < -0.5);
    expect(marrow).toBeGreaterThan(5000);
    expect(countWhere(ph, (n) => ph.sdf.marrow[n] < -0.5, removed) / marrow).toBeGreaterThan(0.995);
    expect(res.filledVoxels).toBeGreaterThan(0.9 * marrow);
    expect(res.filledMl).toBeCloseTo((res.filledVoxels * 0.49) / 1000, 9);
  });

  it("骨から（T 以上の殻の伸び + r + 1 ボクセル）より遠い大動脈内腔・細い管は 1 つも変わらない", () => {
    const { ph, res, th, removed } = A;
    const far = contactReach(ph.opts, th.T) + res.dilationMm + 1.0; // 最大の画素間隔 1.0 mm
    expect(far).toBeLessThan(3);
    expect(countWhere(ph, (n) => ph.sdf.aorta[n] < -1.5 && ph.sdf.vertebra[n] > far, removed)).toBe(0);
    expect(countWhere(ph, (n) => ph.sdf.thinTouch[n] < -0.5 && ph.sdf.vertebra[n] > far, removed)).toBe(0);
    // 骨に接する内腔の殻は消える（検査が空振りでないことを見る）
    expect(countWhere(ph, (n) => ph.sdf.aorta[n] < -0.5 && ph.sdf.vertebra[n] > 0 && ph.sdf.vertebra[n] < 0.5, removed)).toBeGreaterThan(50);
  });

  it("骨に触れない石灰化・骨の輪・輪を通る血管は変わらない", () => {
    const { ph, removed } = A;
    expect(countWhere(ph, (n) => ph.sdf.calc[n] < 0, removed)).toBe(0);
    expect(countWhere(ph, (n) => ph.sdf.ring[n] < 0, removed)).toBe(0);
    expect(countWhere(ph, (n) => ph.sdf.ringVessel[n] < 0, removed)).toBe(0);
    expect(countWhere(ph, (n) => ph.sdf.calc[n] < 0)).toBeGreaterThan(20); // 石灰化が実在する
  });

  it("数値の整合: 体積・区間・縁の幅", () => {
    const { res, removed } = A;
    expect(res.voxels).toBe(removed.reduce((a, v) => a + v, 0));
    expect(res.volumeMl).toBeCloseTo((res.voxels * 0.49) / 1000, 9);
    expect(res.dilationMm).toBeGreaterThan(res.rMm);
    expect(res.dilationMm - res.rMm).toBeLessThan(1.0); // 差 = 表面ボクセルの中心から T を切る点まで（1 ボクセル未満）
    expect(res.validRays + res.excludedRays).toBeGreaterThan(5000);
    expect(res.protectedKept).toBe(0);
  });

  it("骨の無い点では no-seed、バジェット超は作業を始めず理由を返す", () => {
    const { ph, th } = A;
    const far = drain(planBoneRemoval(ph.data, ph.dims, ph.spacing, { pickIdx: ph.indexAt(20, -30, 40), stats: th }));
    expect(far).toEqual({ ok: false, reason: "no-seed" });
    const over = drain(planBoneRemoval(ph.data, ph.dims, ph.spacing, { pickIdx: ph.indexAt(-12, 8, 40), stats: th, budgetBytes: 1000 }));
    expect(over.ok).toBe(false);
    if (!over.ok && over.reason === "over-budget") expect(over.bytes).toBeGreaterThan(1000);
    else throw new Error("expected over-budget");
    expect(estimateBoneRemovalBytes(ph.dims, A.res.box)).toBeGreaterThan(Math.ceil((96 * 96 * 80) / 8));
  });

  it("内腔に囲まれた塊は縁が測れず消さない", () => {
    const dims: Dims = [40, 40, 40];
    const data = new Float32Array(40 ** 3).fill(350);
    for (let k = 15; k < 25; k++) for (let j = 15; j < 25; j++) for (let i = 15; i < 25; i++) data[i + 40 * (j + 40 * k)] = 1000;
    const r = drain(planBoneRemoval(data, dims, [1, 1, 1], { pickIdx: 20 + 40 * (20 + 40 * 20), stats: { mean: 350, sd: 15, T: 440 } }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("edge-insufficient");
  });
});

describe("膨張と保護（縁が広いファントム: 皮質 700 HU・σ 2 mm、広げる距離が画素間隔を超える）", () => {
  let P: PlanCase;
  let Q: PlanCase; // 保護あり
  let protect: BitMask;
  beforeAll(() => {
    P = planCase({ boneHu: 700, sigmaPsf: 2.0 });
    const ph = P.ph;
    const p = drain(protectRegion(ph.data, ph.dims, ph.indexAt(2, 0, 40), P.th.mean - 3 * P.th.sd, P.th.T));
    if (!p) throw new Error("protect");
    protect = p.mask;
    Q = planCase({ boneHu: 700, sigmaPsf: 2.0 }, protect);
  });

  it("広げる距離が最大の画素間隔以上で、塊に面で接する背景は全部消える（定義どおり）", () => {
    const { ph, res, th, removed } = P;
    expect(res.dilationMm).toBeGreaterThan(1.0);
    // 塊 = T 以上で骨の起点から 6 連結。独立に数え直す: 消えたボクセルの 6 近傍は、距離 ≤ 広げる距離のものが全て消えている
    const [nx, ny, nz] = ph.dims;
    let checked = 0;
    for (let n = 0; n < ph.data.length; n++) {
      if (!removed[n] || ph.data[n] < th.T) continue; // T 以上で消えたもの（塊の中）
      const i = n % nx;
      const j = Math.floor(n / nx) % ny;
      const k = Math.floor(n / (nx * ny));
      for (const [dx, dy, dz, d] of [[1, 0, 0, 0.7], [-1, 0, 0, 0.7], [0, 1, 0, 0.7], [0, -1, 0, 0.7], [0, 0, 1, 1.0], [0, 0, -1, 1.0]] as const) {
        const a = i + dx;
        const b = j + dy;
        const c = k + dz;
        if (a < 0 || b < 0 || c < 0 || a >= nx || b >= ny || c >= nz) continue;
        // 消えたのが T 以上の塊のボクセルと確定できる所だけ（塊の外の T 以上は他の物体＝石灰化・骨の輪。対象外）
        if (ph.sdf.vertebra[n] > 0.5) continue;
        const m = a + nx * (b + ny * c);
        if (d <= res.dilationMm) {
          expect(removed[m]).toBe(1);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(20000);
  });

  it("骨から（T 以上の殻の伸び + 広げる距離 + 1 ボクセル）より遠い大動脈内腔は変わらない", () => {
    const { ph, res, th, removed } = P;
    const far = contactReach(ph.opts, th.T) + res.dilationMm + 1.0;
    expect(countWhere(ph, (n) => ph.sdf.aorta[n] < -1.5 && ph.sdf.vertebra[n] > far, removed)).toBe(0);
    expect(countWhere(ph, (n) => ph.sdf.aorta[n] < -1.5 && ph.sdf.vertebra[n] > far - 1.0 - res.dilationMm * 0.5)).toBeGreaterThan(10000);
  });

  it("保護領域は 1 つも変わらず、保護しなかったときとの差がちょうど保護で残した数になる", () => {
    const { ph } = P;
    expect(countWhere(ph, (n) => protect.get(n), Q.removed)).toBe(0);
    const overlapBefore = countWhere(ph, (n) => protect.get(n), P.removed);
    expect(overlapBefore).toBeGreaterThan(1000); // 保護しないと内腔の殻が消える（保護が効いていることが見える）
    expect(Q.res.protectedKept).toBe(overlapBefore);
    expect(Q.res.voxels).toBe(P.res.voxels - overlapBefore);
    expect(Q.res.excludedRays).toBe(P.res.excludedRays);
  });
});

describe("拾った点を血管の内側へ寄せる", () => {
  let ph: Phantom;
  beforeAll(() => {
    ph = makePhantom();
  });
  // 大動脈（中心 (11.5, 0)・半径 12.5 mm）の右の縁の外寄りを拾い、中心の向き（-x）へ見ている。
  const start = (): [number, number, number] => [(24.1 - 0) / 0.7 + 47.5, 47.5, 40];
  const DIR: [number, number, number] = [-1, 0, 0];

  it("奥へ進んだ、内腔の一様な所になる（そこから取った標本は内腔の値）", () => {
    const at = findInteriorAlongRay(ph.data, ph.dims, ph.spacing, start(), DIR, 4)!;
    const i = at % ph.dims[0];
    expect(-ph.sdf.aorta[at]).toBeGreaterThan(1);
    expect(Math.round(start()[0]) - i).toBeGreaterThanOrEqual(2);
    const lum = collectLumen(ph.data, ph.dims, at);
    // 壁の近くから広げるので縁の部分容積が混ざり、平均は数 HU 低く出る（中心から取った場合より）。
    expect(lum.ok && Math.abs(thresholdFromLumen(lum.values, ph.data).mean - ph.opts.lumenHu) < 5).toBe(true);
  });

  it("負例: 寄せずに拾った点から取ると、内腔の値にならない", () => {
    const s = start();
    const raw = ph.index(Math.round(s[0]), Math.round(s[1]), s[2]);
    const lum = collectLumen(ph.data, ph.dims, raw);
    expect(lum.ok && Math.abs(thresholdFromLumen(lum.values, ph.data).mean - ph.opts.lumenHu) < 5).toBe(false);
  });

  it("値の条件を渡すと、その値の所だけから選ぶ。当てはまる所が無ければ null", () => {
    const inRange = (v: number) => v >= 305 && v < 420;
    const at = findInteriorAlongRay(ph.data, ph.dims, ph.spacing, start(), DIR, 4, inRange)!;
    expect(inRange(ph.data[at])).toBe(true);
    expect(findInteriorAlongRay(ph.data, ph.dims, ph.spacing, start(), DIR, 4, (v) => v > 5000)).toBeNull();
    expect(findInteriorAlongRay(ph.data, ph.dims, ph.spacing, start(), [0, 0, 0], 4)).toBeNull();
  });
});

describe("血管の指定の検査", () => {
  let ph: Phantom;
  beforeAll(() => {
    ph = makePhantom();
  });
  const judge = (p: Phantom, seed: number) => {
    const r = collectLumen(p.data, p.dims, seed);
    if (!r.ok) return r.reason;
    return checkLumen(thresholdFromLumen(r.values, p.data), softTissueNoise(p.data, p.dims)) ?? "ok";
  };

  it("雑音の推定は背景の設定値（SD 15 HU）に近い。軟部が無ければ null", () => {
    expect(Math.abs(softTissueNoise(ph.data, ph.dims)! - 15)).toBeLessThan(2);
    expect(softTissueNoise(new Float32Array(8000).fill(500), [20, 20, 20])).toBeNull();
  });

  it("標本の添字は値と対になる", () => {
    const r = collectLumen(ph.data, ph.dims, ph.indexAt(11.5, 0, 40));
    expect(r.ok && r.indices.length === r.n && r.indices.every((p, i) => ph.data[p] === r.values[i])).toBe(true);
  });

  it("正例: 内腔 350 HU（鋭い縁・広い縁）と、造影の弱い内腔 200・250 HU（雑音 30 HU）は通る", () => {
    expect(judge(ph, ph.indexAt(11.5, 0, 40))).toBe("ok");
    const wide = makePhantom({ sigmaPsf: 1.2 });
    expect(judge(wide, wide.indexAt(11.5, 0, 40))).toBe("ok");
    for (const lumenHu of [200, 250]) {
      const weak = makePhantom({ lumenHu, marrowHu: lumenHu, noiseSd: 30 });
      expect(judge(weak, weak.indexAt(11.5, 0, 40))).toBe("ok");
    }
  });

  it("負例: 背景の軟部は dim、皮質の中からは受け付けない", () => {
    expect(judge(ph, ph.indexAt(25, 28, 40))).toBe("dim");
    expect(judge(ph, ph.indexAt(-22.5, 0, 40))).not.toBe("ok");
  });

  // 公開の頭頸部 CTA で測った標本の（平均, SD）。画像の雑音の推定は 18 HU。
  it.each([
    ["大動脈弓", 445, 26, null],
    ["総頸動脈", 548, 31, null],
    ["内頸動脈", 542, 40, null],
    ["静脈（区別できない）", 204, 30, null],
    ["筋", 66, 21, "dim"],
    ["脂肪", -116, 24, "dim"],
    ["気道", -1061, 24, "dim"],
    ["椎体の海綿骨", 311, 87, "dim"],
    ["甲状腺", 153, 34, "dim"],
    ["皮質（ばらつきが大きい）", 1100, 515, "dim"],
    ["頭蓋の緻密骨", 901, 79, "uneven"],
    ["誤り: 値が混ざった標本", 257, 246, "dim"],
  ])("実測の値: %s（%i ± %i HU）→ %s", (_, mean, sd, expected) => {
    expect(checkLumen({ mean, sd }, 18)).toBe(expected);
  });

  it("下端がちょうど基準の値なら通さない", () => {
    expect(checkLumen({ mean: LUMEN_FLOOR_HU + 90, sd: 30 }, null)).toBe("dim");
    expect(checkLumen({ mean: LUMEN_FLOOR_HU + 91, sd: 30 }, null)).toBeNull();
  });
});

describe("すでに除いた所の先行判定", () => {
  it("起点が除いた所なら、塊を作る前に already を返す", () => {
    const ph = makePhantom();
    const input = { pickIdx: ph.indexAt(-22.5, 0, 40), stats: { mean: 350, sd: 15, T: 420 } };
    const first = drain(planBoneRemoval(ph.data, ph.dims, ph.spacing, input));
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const removed = (i: number) => {
      for (let r = 0; r < first.runs.length; r += 2) if (i >= first.runs[r] && i < first.runs[r] + first.runs[r + 1]) return true;
      return false;
    };
    const steps = planBoneRemoval(ph.data, ph.dims, ph.spacing, { ...input, removed });
    const again = steps.next(); // 1 回目の next で終わる（塊の成長に入らない）
    expect(again.done && again.value).toEqual({ ok: false, reason: "already" });
    expect(drain(planBoneRemoval(ph.data, ph.dims, ph.spacing, { ...input, removed: () => false })).ok).toBe(true);
  });
});
