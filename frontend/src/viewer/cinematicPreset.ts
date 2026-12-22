/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 3D ビューアの Cinematic（陰影）設定の名前付きプリセット。純関数だけ（保存は `cinematicPresetStore.ts`）。
 *
 * 保存の形は `{ v:1, id, name, params, pathTrace? }`（`pathTrace` はシネマティックモードの光と質感＝`cinematicLook.ts`）。`params` は {@link VtkCinematicParams} の全項目で、勾配不透明度の
 * 最小・最大は**絶対値**で持つ（同じモダリティで同じ値を再現するため）。適用先の値域の外なら
 * {@link clampPresetToRange} で値域内へ丸め、丸めたことを呼び出し側が利用者へ知らせる。
 */
import type { VtkCinematicParams } from "./vtkVolumeView";
import { defaultCinematicLook, parseCinematicLook, type CinematicLook } from "./cinematicLook";

export const CINE_PRESET_NAME_MAX = 60;
/** 設定ストアの値の列の上限（`userLutStore.ts` と同じ）。 */
export const CINE_PRESET_MAX_CHARS = 4000;
/** 保存できる件数の上限。 */
export const CINE_PRESET_MAX_COUNT = 100;

export interface CinematicPreset {
  id: string;
  name: string;
  params: VtkCinematicParams;
  /** シネマティックモード（パストレース）の光と質感。無い保存値（古い形）は既定。 */
  pathTrace?: CinematicLook;
}

/** プリセットの光と質感（無ければ既定）。 */
export const presetLook = (p: CinematicPreset): CinematicLook => p.pathTrace ?? defaultCinematicLook();

/**
 * 項目が欠けた保存値（将来の版で足した項目など）を補う既定。ビューア側の初期値と同じで、勾配不透明度の最大だけは
 * 値域に依存するため仮の値（適用時に {@link clampPresetToRange} が値域内へ丸める）。
 */
export const CINE_PARAM_FALLBACK: VtkCinematicParams = {
  enabled: false,
  ambient: 0.2,
  diffuse: 0.7,
  specular: 0.3,
  specularPower: 8,
  gradientOpacity: false,
  gradientOpacityMin: 0,
  gradientOpacityMax: 500,
  computeNormalFromOpacity: true,
  scattering: 0.6,
  giReach: 0.4,
  anisotropy: 0.3,
  ambientOcclusion: true,
};

const NUM_RANGES: Record<string, [number, number]> = {
  ambient: [0, 1],
  diffuse: [0, 1],
  specular: [0, 1],
  specularPower: [1, 50],
  scattering: [0, 1],
  giReach: [0, 1],
  anisotropy: [-1, 1],
};
const BOOL_KEYS = ["enabled", "gradientOpacity", "computeNormalFromOpacity", "ambientOcclusion"] as const;

const ID_RE = /^[a-z0-9]{4,24}$/;

export function newPresetId(): string {
  const r = Math.random().toString(36).slice(2, 10);
  return (Date.now().toString(36) + r).slice(-14).padStart(4, "0");
}

/** 名前として妥当か（前後の空白を除いて 1〜60 文字）。 */
export function normalizePresetName(name: string): string | null {
  const n = name.trim();
  return n.length >= 1 && n.length <= CINE_PRESET_NAME_MAX ? n : null;
}

export function serializeCinematicPreset(p: CinematicPreset): string {
  const text = JSON.stringify({ v: 1, id: p.id, name: p.name, params: p.params, ...(p.pathTrace ? { pathTrace: p.pathTrace } : {}) });
  if (text.length > CINE_PRESET_MAX_CHARS) throw new Error("cinematic preset too large");
  return text;
}

const isFiniteNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

/**
 * 保存値を読む。読めない・範囲外なら null（呼び出し側が理由つきで表示する）。欠けた項目は既定で補い、
 * 知らない項目は無視する。
 */
export function parseCinematicPreset(text: string): CinematicPreset | null {
  let o: unknown;
  try {
    o = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof o !== "object" || o === null) return null;
  const j = o as Record<string, unknown>;
  if (j.v !== 1) return null;
  if (typeof j.id !== "string" || !ID_RE.test(j.id)) return null;
  if (typeof j.name !== "string" || normalizePresetName(j.name) === null) return null;
  const src = j.params;
  if (typeof src !== "object" || src === null) return null;
  const s = src as Record<string, unknown>;
  const out: Record<string, number | boolean> = { ...CINE_PARAM_FALLBACK };
  for (const [k, [lo, hi]] of Object.entries(NUM_RANGES)) {
    if (s[k] === undefined) continue;
    if (!isFiniteNum(s[k]) || (s[k] as number) < lo || (s[k] as number) > hi) return null;
    out[k] = s[k] as number;
  }
  for (const k of ["gradientOpacityMin", "gradientOpacityMax"]) {
    if (s[k] === undefined) continue;
    if (!isFiniteNum(s[k])) return null;
    out[k] = s[k] as number;
  }
  for (const k of BOOL_KEYS) {
    if (s[k] === undefined) continue;
    if (typeof s[k] !== "boolean") return null;
    out[k] = s[k] as boolean;
  }
  if ((out.gradientOpacityMin as number) > (out.gradientOpacityMax as number)) return null;
  const pathTrace = parseCinematicLook(j.pathTrace);
  if (!pathTrace) return null;
  return { id: j.id, name: j.name.trim(), params: out as unknown as VtkCinematicParams, pathTrace };
}

/**
 * 勾配不透明度の最小・最大を適用先の値域 [min,max] へ丸める。丸めたら changed=true。
 * 最小 ≤ 最大は保つ（丸めて逆転したときは最大を最小以上へ上げる）。
 */
export function clampPresetToRange(
  params: VtkCinematicParams,
  range: readonly [number, number],
): { params: VtkCinematicParams; changed: boolean } {
  const lo = Math.min(range[0], range[1]);
  const hi = Math.max(range[0], range[1]);
  const clamp = (v: number) => Math.min(hi, Math.max(lo, v));
  const gMin = clamp(params.gradientOpacityMin);
  const gMax = Math.max(gMin, clamp(params.gradientOpacityMax));
  const changed = gMin !== params.gradientOpacityMin || gMax !== params.gradientOpacityMax;
  return { params: changed ? { ...params, gradientOpacityMin: gMin, gradientOpacityMax: gMax } : params, changed };
}

/** 2 つのパラメータが同じか（「変更あり」の判定）。 */
export function sameCinematicParams(a: VtkCinematicParams, b: VtkCinematicParams): boolean {
  return (Object.keys(CINE_PARAM_FALLBACK) as (keyof VtkCinematicParams)[]).every((k) => a[k] === b[k]);
}
