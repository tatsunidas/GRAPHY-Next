/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * シネマティックモード（パストレース）の光と質感。利用者が調整する 9 個の値と、描画エンジンの値への写し。
 *
 * 陰影の設定（`VtkCinematicParams`。通常の VR 用）とは別物で、互いに写さない（計算の方式が違い、同じ名前でも意味が違う）。
 * 光の向きは患者座標（LPS）に固定で、角度で持つ: 方位 0°＝正面（前）から、＋は患者の左側／仰角 ＋は頭側から。
 * 既定は、調整できなかった頃の固定値と同じ画になる値。
 */
import type { PathTraceParams } from "./cinematicPathTracer";

type V3 = [number, number, number];

export interface CinematicLook {
  exposure: number;
  lightIntensity: number;
  ambient: number;
  lightAzimuthDeg: number;
  lightElevationDeg: number;
  shadowSoftness: number;
  roughness: number;
  specular: number;
  clearcoat: number;
}

export const CINE_LOOK_KEYS = [
  "exposure",
  "lightIntensity",
  "ambient",
  "lightAzimuthDeg",
  "lightElevationDeg",
  "shadowSoftness",
  "roughness",
  "specular",
  "clearcoat",
] as const satisfies readonly (keyof CinematicLook)[];

/** 各値の範囲と、画面の刻み。 */
export const CINE_LOOK_RANGES: Record<keyof CinematicLook, { min: number; max: number; step: number }> = {
  exposure: { min: 0.2, max: 4, step: 0.05 },
  lightIntensity: { min: 0, max: 5, step: 0.05 },
  ambient: { min: 0, max: 1, step: 0.01 },
  lightAzimuthDeg: { min: -180, max: 180, step: 1 },
  lightElevationDeg: { min: -90, max: 90, step: 1 },
  shadowSoftness: { min: 0, max: 0.5, step: 0.01 },
  roughness: { min: 0.05, max: 1, step: 0.01 },
  specular: { min: 0, max: 2, step: 0.01 },
  clearcoat: { min: 0, max: 1, step: 0.01 },
};

const DEG = Math.PI / 180;

/** 角度（度）→ 光源の方向（LPS・シーンから光源へ・単位ベクトル）。 */
export function lightDirFromAngles(azimuthDeg: number, elevationDeg: number): V3 {
  const a = azimuthDeg * DEG;
  const e = elevationDeg * DEG;
  return [Math.sin(a) * Math.cos(e), -Math.cos(a) * Math.cos(e), Math.sin(e)];
}

/** 光源の方向（正規化前でも可）→ 角度（度）。真上・真下は方位 0。 */
export function anglesFromLightDir(d: readonly [number, number, number]): { azimuthDeg: number; elevationDeg: number } {
  const h = Math.hypot(d[0], d[1]);
  return {
    azimuthDeg: h < 1e-12 ? 0 : Math.atan2(d[0], -d[1]) / DEG,
    elevationDeg: Math.atan2(d[2], h) / DEG,
  };
}

/** 調整できなかった頃の固定の光源の方向。 */
const LEGACY_LIGHT_DIR: V3 = [0.3, -0.5, 0.8];

export function defaultCinematicLook(): CinematicLook {
  const a = anglesFromLightDir(LEGACY_LIGHT_DIR);
  return {
    exposure: 1.5,
    lightIntensity: 1.5,
    ambient: 0.25,
    lightAzimuthDeg: a.azimuthDeg,
    lightElevationDeg: a.elevationDeg,
    shadowSoftness: 0.08,
    roughness: 0.5,
    specular: 1,
    clearcoat: 0,
  };
}

/**
 * 保存値を読む。undefined は既定（古い保存値）。欠けた項目は既定で補い、知らない項目は無視する。
 * 数値でない・範囲外が 1 つでもあれば null。
 */
export function parseCinematicLook(src: unknown): CinematicLook | null {
  const out = defaultCinematicLook();
  if (src === undefined) return out;
  if (typeof src !== "object" || src === null) return null;
  const s = src as Record<string, unknown>;
  for (const k of CINE_LOOK_KEYS) {
    const v = s[k];
    if (v === undefined) continue;
    const r = CINE_LOOK_RANGES[k];
    if (typeof v !== "number" || !Number.isFinite(v) || v < r.min || v > r.max) return null;
    out[k] = v;
  }
  return out;
}

export function sameCinematicLook(a: CinematicLook, b: CinematicLook): boolean {
  return CINE_LOOK_KEYS.every((k) => a[k] === b[k]);
}

/** 描画エンジンの値へ写す。調整しない項目は base のまま。 */
export function lookToPathTraceParams(look: CinematicLook, base: PathTraceParams): PathTraceParams {
  return {
    ...base,
    exposure: look.exposure,
    lightIntensity: look.lightIntensity,
    ambientIntensity: look.ambient,
    lightDirWorld: lightDirFromAngles(look.lightAzimuthDeg, look.lightElevationDeg),
    lightAngularRadius: look.shadowSoftness,
    roughness: look.roughness,
    specular: look.specular,
    clearcoat: look.clearcoat,
  };
}

// ── このウィンドウの現在値（3D ビューアは 1 ウィンドウに 1 つ）──
let current: CinematicLook = defaultCinematicLook();
const listeners = new Set<(l: CinematicLook) => void>();

export function getCinematicLook(): CinematicLook {
  return { ...current };
}

export function setCinematicLook(next: CinematicLook): void {
  if (sameCinematicLook(current, next)) return;
  current = { ...next };
  for (const f of [...listeners]) f({ ...current });
}

export function subscribeCinematicLook(cb: (l: CinematicLook) => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}
