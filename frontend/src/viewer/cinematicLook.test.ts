/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it, vi } from "vitest";
import {
  anglesFromLightDir,
  CINE_LOOK_KEYS,
  CINE_LOOK_RANGES,
  defaultCinematicLook,
  getCinematicLook,
  lightDirFromAngles,
  lookToPathTraceParams,
  parseCinematicLook,
  setCinematicLook,
  subscribeCinematicLook,
} from "./cinematicLook";
import { defaultPathTraceParams } from "./cinematicPathTracer";
import { parseCinematicPreset, presetLook, serializeCinematicPreset } from "./cinematicPreset";

const unit = (v: number[]) => {
  const n = Math.hypot(v[0], v[1], v[2]);
  return v.map((x) => x / n);
};

describe("cinematicLook", () => {
  it("角度の向き: 0°・0° は正面（前＝−y）、方位＋は患者の左（＋x）、仰角＋は頭側（＋z）", () => {
    expect(lightDirFromAngles(0, 0)).toEqual([0, -1, 0]);
    const left = lightDirFromAngles(90, 0);
    expect(left[0]).toBeCloseTo(1, 12);
    expect(left[1]).toBeCloseTo(0, 12);
    const up = lightDirFromAngles(0, 90);
    expect(up[2]).toBeCloseTo(1, 12);
  });

  it("角度 ⇔ 方向の往復", () => {
    for (const [a, e] of [[31, 54], [-120, -30], [179, 10], [0, 0], [-90, 89]]) {
      const r = anglesFromLightDir(lightDirFromAngles(a, e));
      expect(r.azimuthDeg).toBeCloseTo(a, 9);
      expect(r.elevationDeg).toBeCloseTo(e, 9);
    }
  });

  it("既定は、調整できなかった頃の固定値と同じ描画の値になる", () => {
    const base = defaultPathTraceParams();
    const p = lookToPathTraceParams(defaultCinematicLook(), base);
    const want = unit(base.lightDirWorld);
    p.lightDirWorld.forEach((v, i) => expect(v).toBeCloseTo(want[i], 12));
    expect({ ...p, lightDirWorld: null }).toEqual({ ...base, lightDirWorld: null });
  });

  it("既定は全項目が範囲内", () => {
    const d = defaultCinematicLook();
    for (const k of CINE_LOOK_KEYS) {
      expect(d[k]).toBeGreaterThanOrEqual(CINE_LOOK_RANGES[k].min);
      expect(d[k]).toBeLessThanOrEqual(CINE_LOOK_RANGES[k].max);
    }
  });

  it("parse: 無ければ既定、欠けは補う、範囲外・数値でないものは null", () => {
    expect(parseCinematicLook(undefined)).toEqual(defaultCinematicLook());
    expect(parseCinematicLook({ exposure: 0.8, unknown: 1 })).toEqual({ ...defaultCinematicLook(), exposure: 0.8 });
    expect(parseCinematicLook({ exposure: 9 })).toBeNull();
    expect(parseCinematicLook({ roughness: 0 })).toBeNull();
    expect(parseCinematicLook({ clearcoat: "1" })).toBeNull();
    expect(parseCinematicLook({ specular: Number.NaN })).toBeNull();
    expect(parseCinematicLook(null)).toBeNull();
    expect(parseCinematicLook("x")).toBeNull();
  });

  it("現在値: 変えたときだけ通知する。解除後は届かない", () => {
    const cb = vi.fn();
    const off = subscribeCinematicLook(cb);
    const next = { ...getCinematicLook(), exposure: 0.7 };
    setCinematicLook(next);
    setCinematicLook(next);
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb.mock.calls[0][0].exposure).toBe(0.7);
    expect(getCinematicLook().exposure).toBe(0.7);
    off();
    setCinematicLook(defaultCinematicLook());
    expect(cb).toHaveBeenCalledTimes(1);
  });
});

describe("プリセットの pathTrace", () => {
  const params = {
    enabled: true, ambient: 0.2, diffuse: 0.7, specular: 0.3, specularPower: 8,
    gradientOpacity: false, gradientOpacityMin: 0, gradientOpacityMax: 500,
    computeNormalFromOpacity: true, scattering: 0.6, giReach: 0.4, anisotropy: 0.3, ambientOcclusion: true,
  };
  it("古い形（pathTrace 無し）は既定で補う", () => {
    const p = parseCinematicPreset(JSON.stringify({ v: 1, id: "abcd1234", name: "old", params }));
    expect(p).not.toBeNull();
    expect(presetLook(p!)).toEqual(defaultCinematicLook());
  });
  it("書いて読み戻すと一致する", () => {
    const look = { ...defaultCinematicLook(), exposure: 0.9, lightAzimuthDeg: -45, clearcoat: 0.6 };
    const back = parseCinematicPreset(serializeCinematicPreset({ id: "abcd1234", name: "n", params, pathTrace: look }));
    expect(back?.pathTrace).toEqual(look);
    expect(back?.params).toEqual(params);
  });
  it("範囲外の pathTrace は読めない保存値", () => {
    expect(parseCinematicPreset(JSON.stringify({ v: 1, id: "abcd1234", name: "n", params, pathTrace: { exposure: 100 } }))).toBeNull();
    expect(parseCinematicPreset(JSON.stringify({ v: 1, id: "abcd1234", name: "n", params, pathTrace: 3 }))).toBeNull();
  });
});
