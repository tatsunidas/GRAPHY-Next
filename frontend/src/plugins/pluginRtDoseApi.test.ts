import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../http", async (original) => ({ ...(await original<typeof import("../http")>()), httpGet: vi.fn() }));
import { HttpError, httpGet } from "../http";
import { computeGamma, type GammaSpec } from "../viewer/gamma/gammaCore";
import { computePluginGamma, loadPluginRtDose, type PluginDoseVolume, type PluginGammaSpec } from "./pluginRtDoseApi";

// Worker は node に無い。本物の gammaVolume.worker.ts の処理を、同じ通信の形で呼ぶ偽物に差し替える。
const workerScope = vi.hoisted(() => {
  const scope = { onmessage: null as ((e: { data: unknown }) => void) | null, postMessage: (() => {}) as (m: unknown) => void };
  vi.stubGlobal("self", scope);
  return scope;
});
await import("../viewer/gamma/gammaVolume.worker");

const workers: FakeWorker[] = [];
class FakeWorker {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  terminated = false;
  constructor() {
    workers.push(this);
  }
  postMessage(spec: unknown) {
    const data = structuredClone(spec);
    queueMicrotask(() => {
      if (this.terminated) return;
      workerScope.postMessage = (m) => {
        if (!this.terminated) this.onmessage?.({ data: m });
      };
      workerScope.onmessage!({ data });
    });
  }
  terminate() {
    this.terminated = true;
  }
}
vi.stubGlobal("Worker", FakeWorker);

/** 変えていない計算（gammaCore）を直接呼んだ結果。 */
function direct(spec: PluginGammaSpec) {
  const input = (d: PluginGammaSpec["reference"]) => ({
    volume: { data: d.data, dims: d.dims, spacing: d.spacing, indexToWorld: Float64Array.from(d.indexToWorld), worldToIndex: Float64Array.from(d.worldToIndex) },
    unit: d.unit,
    frameOfReferenceUid: d.frameOfReferenceUid,
  });
  return computeGamma({ ...spec, reference: input(spec.reference), evaluated: input(spec.evaluated) } as GammaSpec);
}

const scaled = (d: PluginDoseVolume, factor: number) => ({ ...d, data: d.data.map((v) => v * factor) });

/** x 方向に線量が変わる 8x4x2 の格子（backend の応答の形）。 */
function grid(frameOfReferenceUid = "for-1") {
  const values = new Float32Array(64).map((_, n) => 10 + (n % 8));
  return {
    summary: { sopInstanceUid: "sop", doseUnits: "GY", doseType: null, summationType: null, doseComment: null, referencedRtPlanSopInstanceUid: null },
    frameOfReferenceUid,
    rows: 4, columns: 8, frames: 2,
    imageOrientationPatient: [1, 0, 0, 0, 1, 0],
    imagePositionPatient: [0, 0, 0],
    pixelSpacing: [2, 2],
    frameOffsets: [0, 2],
    maxDose: 17,
    values: btoa(String.fromCharCode(...new Uint8Array(values.buffer))),
  };
}

async function dose(frame?: string): Promise<PluginDoseVolume> {
  vi.mocked(httpGet).mockResolvedValueOnce(grid(frame));
  const r = await loadPluginRtDose({ studyUid: "st", seriesUid: "se" });
  if (!r.ok) throw new Error(r.reason);
  return r.dose;
}

describe("線量の読み出しとガンマ解析の host API", () => {
  let spec: PluginGammaSpec;
  beforeEach(async () => {
    spec = {
      reference: await dose(),
      evaluated: await dose(),
      doseDifferencePercent: 3,
      distanceToAgreementMm: 3,
      normalization: { kind: "global", referenceDose: 17 },
      maxGamma: 2,
      stepMm: 0.3,
    };
  });

  it("読んだ線量は患者座標の格子になり、同じ分布どうしは全点合格", async () => {
    expect(spec.reference).toMatchObject({ dims: [8, 4, 2], spacing: [2, 2, 2], unit: "Gy", maxDose: 17, frameOfReferenceUid: "for-1" });
    const r = await computePluginGamma(spec);
    expect(r).toMatchObject({ ok: true, summary: { evaluated: 64, passed: 64, passRate: 1, gammaMax: 0 } });
    // 渡した配列は使い続けられる
    expect(spec.reference.data.length).toBe(64);
  });

  it("座標系が違えば理由つきで失敗", async () => {
    expect(await computePluginGamma({ ...spec, evaluated: await dose("for-2") })).toEqual({ ok: false, reason: "gamma.frameOfReference" });
  });

  it("許容値・正規化・探索の条件が欠ければ失敗（既定値で計算しない）", async () => {
    for (const key of ["doseDifferencePercent", "distanceToAgreementMm", "normalization", "maxGamma", "stepMm"] as const) {
      const partial = { ...spec, [key]: undefined } as unknown as PluginGammaSpec;
      expect(await computePluginGamma(partial), key).toEqual({ ok: false, reason: "gamma.parameter" });
    }
  });

  it("格子が欠けていれば失敗", async () => {
    const broken = { ...spec, evaluated: { ...spec.evaluated, indexToWorld: undefined } } as unknown as PluginGammaSpec;
    expect(await computePluginGamma(broken)).toEqual({ ok: false, reason: "gamma.grid" });
  });

  it("読めない線量は理由の語、それ以外の失敗は例外", async () => {
    vi.mocked(httpGet).mockRejectedValueOnce(new HttpError("rtdose.scaling: no DoseGridScaling", 400));
    expect(await loadPluginRtDose({ studyUid: "st", seriesUid: "se" })).toEqual({ ok: false, reason: "rtdose.scaling" });
    vi.mocked(httpGet).mockRejectedValueOnce(new HttpError("boom", 500));
    await expect(loadPluginRtDose({ studyUid: "st", seriesUid: "se" })).rejects.toThrow();
  });

  it("ボクセルごとの値と要約は、計算を直接呼んだ結果と同じ。格子は参照のもの", async () => {
    // 下限で外れる点（NaN）と、合格・不合格の両方が出る条件
    const mixed = { ...spec, evaluated: scaled(await dose(), 1.12), cutoffPercentOfReference: 65 };
    const expected = direct(mixed);
    const r = await computePluginGamma(mixed);
    if (!r.ok) throw new Error(r.reason);
    expect(r.summary).toEqual(expected.summary);
    expect([...r.gamma.data]).toEqual([...expected.gamma]);
    expect(r.gamma).toMatchObject({ dims: [8, 4, 2], spacing: [2, 2, 2], indexToWorld: mixed.reference.indexToWorld, frameOfReferenceUid: "for-1" });
    const values = [...r.gamma.data];
    expect(values.filter(Number.isNaN)).toHaveLength(r.summary.belowCutoff + r.summary.outOfCoverage);
    expect(values.filter((g) => g <= 1)).toHaveLength(r.summary.passed);
    expect(values.filter((g) => g > 1)).toHaveLength(r.summary.failed);
    expect(r.summary.belowCutoff).toBeGreaterThan(0);
    expect(r.summary.passed).toBeGreaterThan(0);
    expect(r.summary.failed).toBeGreaterThan(0);
  });

  it("大きくずれた線量は合格率が下がる", async () => {
    const small = await computePluginGamma({ ...spec, evaluated: scaled(await dose(), 1.01) });
    const large = await computePluginGamma({ ...spec, evaluated: scaled(await dose(), 2) });
    if (!small.ok || !large.ok) throw new Error("failed");
    expect(small.summary.passRate).toBe(1);
    expect(large.summary.passRate).toBe(0);
    expect(Math.min(...large.gamma.data)).toBeGreaterThan(1);
  });

  it("参照のスライスごとに進捗が出る", async () => {
    const progress: number[] = [];
    expect((await computePluginGamma(spec, (p) => progress.push(p))).ok).toBe(true);
    expect(progress).toEqual([0.5, 1]);
    expect(workers.at(-1)!.terminated).toBe(true);
  });

  it("中止すると Worker を止め、その後の進捗も結果も返さない", async () => {
    const controller = new AbortController();
    const progress: number[] = [];
    const r = await computePluginGamma(
      spec,
      (p) => {
        progress.push(p);
        controller.abort();
      },
      controller.signal,
    );
    expect(r).toEqual({ ok: false, reason: "gamma.aborted" });
    expect(progress).toEqual([0.5]);
    expect(workers.at(-1)!.terminated).toBe(true);

    const started = workers.length;
    expect(await computePluginGamma(spec, undefined, controller.signal)).toEqual({ ok: false, reason: "gamma.aborted" });
    expect(workers).toHaveLength(started);
  });

  it("進捗の受け手の例外は、結果にせず呼び出し元へ返す", async () => {
    await expect(
      computePluginGamma(spec, () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(workers.at(-1)!.terminated).toBe(true);
  });
});
