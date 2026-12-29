import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../http", async (original) => ({ ...(await original<typeof import("../http")>()), httpGet: vi.fn() }));
// Worker は node に無い。gamma.worker.ts と同じく、要約か理由の語だけを返す。
vi.mock("../viewer/gamma/runGamma", async () => {
  const { computeGamma, GammaInputError } = await import("../viewer/gamma/gammaCore");
  return {
    runGamma: vi.fn(async (spec: Parameters<typeof computeGamma>[0]) => {
      try {
        return computeGamma(structuredClone(spec)).summary;
      } catch (error) {
        throw new Error(error instanceof GammaInputError ? error.code : "gamma.failed");
      }
    }),
  };
});

import { HttpError, httpGet } from "../http";
import { computePluginGamma, loadPluginRtDose, type PluginDoseVolume, type PluginGammaSpec } from "./pluginRtDoseApi";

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
});
