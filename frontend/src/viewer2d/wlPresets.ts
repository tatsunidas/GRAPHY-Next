/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * W/L プリセット。値はモダリティ値（CT は HU）の WindowCenter/Width。
 *
 * プリセットはユーザーが編集/追加/リセットできる（GRAPHY の WwWlPresets 相当）。
 * 永続化は `wlPresetStore.ts`（backend 設定キー `viewer.wlPresets`）。組み込み既定は
 * i18n ラベル（`labelKey`）、ユーザー定義は自由入力名（`name`）で表示する。
 *
 * <p>各プリセットはモダリティ（空は「すべて」）と F キー（空は割り当てなし）を持てる。キーの重複は
 * モダリティごとに許さない。同じキーにモダリティ指定と「すべて」があるときは、モダリティ指定を使う。
 * 中心と幅が無いものは「未設定」の枠で、適用しない。
 */

export const WL_FKEYS = ["F2", "F3", "F4", "F5", "F6", "F7", "F8"] as const;
export type WlFKey = (typeof WL_FKEYS)[number];

export interface WlPreset {
  /** 安定 ID（React key / 選択用。既定は "brain" 等、ユーザー定義は生成 ID）。 */
  key: string;
  /** 組み込み既定のラベル i18n キー。 */
  labelKey?: string;
  /** ユーザー定義プリセットの表示名（自由入力）。 */
  name?: string;
  /** 中心・幅。両方あるか、両方無い（未設定）。 */
  center?: number;
  width?: number;
  /** DICOM の Modality（"CT" 等）。空は「すべて」。 */
  modality: string;
  /** 割り当てたキー。空はなし。 */
  fkey: WlFKey | "";
}

/** 値が入っているプリセット。 */
export type SetWlPreset = WlPreset & { center: number; width: number };

export function isSetPreset(p: WlPreset): p is SetWlPreset {
  return p.center !== undefined && p.width !== undefined;
}

export function parseFKey(v: unknown): WlFKey | "" {
  return (WL_FKEYS as readonly unknown[]).includes(v) ? (v as WlFKey) : "";
}

export function normalizeModality(v: unknown): string {
  return typeof v === "string" ? v.trim().toUpperCase() : "";
}

const builtin = (key: string, center: number, width: number, fkey: WlFKey): WlPreset =>
  ({ key, labelKey: `viewer2d.wl.${key}`, center, width, modality: "CT", fkey });

/** F8 の空き枠（値は利用者が入れる）。 */
export const TUMOR_SLOT: WlPreset = { key: "tumor", labelKey: "viewer2d.wl.tumor", modality: "CT", fkey: "F8" };

/** 組み込み既定プリセット（リセット時に戻す先）。 */
export const DEFAULT_PRESETS: WlPreset[] = [
  builtin("brain", 40, 80, "F2"),
  builtin("soft", 40, 400, "F3"),
  builtin("lung", -600, 1500, "F4"),
  builtin("bone", 300, 1500, "F5"),
  builtin("abdomen", 40, 350, "F6"),
  builtin("liver", 60, 160, "F7"),
  TUMOR_SLOT,
];

const BUILTIN_CT_KEYS = new Set(DEFAULT_PRESETS.map((p) => p.key));

/** 表示ラベルを解決（ユーザー定義名 → i18n ラベル → key の順）。 */
export function presetLabel(p: WlPreset, t: (k: string) => string): string {
  if (p.name && p.name.trim()) return p.name;
  if (p.labelKey) return t(p.labelKey);
  return p.key;
}

/** 一覧に出す名前（未設定の枠はその旨を添える）。 */
export function presetListLabel(p: WlPreset, t: (k: string, v?: Record<string, string | number>) => string): string {
  const name = presetLabel(p, t);
  return isSetPreset(p) ? name : t("viewer2d.wl.unsetName", { name });
}

/**
 * モダリティ `modality` のタイルに出すプリセット（そのモダリティ指定と「すべて」）。並びは変えない。
 * `modality` が undefined（対象のタイルが無い）なら全部。
 */
export function wlPresetsForModality<P extends { modality: string }>(presets: readonly P[], modality: string | undefined): P[] {
  if (modality === undefined) return [...presets];
  const m = normalizeModality(modality);
  return presets.filter((p) => p.modality === "" || p.modality === m);
}

export type FKeyResolution =
  | { kind: "apply"; preset: SetWlPreset }
  | { kind: "unset"; preset: WlPreset }
  | { kind: "none" };

/** キーを押したとき、そのモダリティのタイルに当てるプリセット。モダリティ指定が「すべて」より先。 */
export function resolveFKey(presets: readonly WlPreset[], fkey: WlFKey, modality: string): FKeyResolution {
  const m = normalizeModality(modality);
  const hit =
    (m ? presets.find((p) => p.fkey === fkey && p.modality === m) : undefined) ??
    presets.find((p) => p.fkey === fkey && p.modality === "");
  if (!hit) return { kind: "none" };
  return isSetPreset(hit) ? { kind: "apply", preset: hit } : { kind: "unset", preset: hit };
}

/** 同じモダリティ指定で同じキーを持つ、`selfKey` 以外のプリセット。 */
export function fkeyHolder(presets: readonly WlPreset[], fkey: WlFKey | "", modality: string, selfKey?: string): WlPreset | undefined {
  if (!fkey) return undefined;
  return presets.find((p) => p.key !== selfKey && p.fkey === fkey && p.modality === modality);
}

/** `selfKey` にキーを渡すため、同じモダリティの持ち主からキーを外す。 */
export function releaseFKey(presets: readonly WlPreset[], fkey: WlFKey | "", modality: string, selfKey: string): WlPreset[] {
  return presets.map((p) => (fkey && p.key !== selfKey && p.fkey === fkey && p.modality === modality ? { ...p, fkey: "" } : p));
}

/** 同じモダリティで重複するキーは、先にあるものを残して外す。 */
export function dedupeFKeys(presets: readonly WlPreset[]): WlPreset[] {
  const seen = new Set<string>();
  return presets.map((p) => {
    if (!p.fkey) return p;
    const id = `${p.modality}\n${p.fkey}`;
    if (seen.has(id)) return { ...p, fkey: "" };
    seen.add(id);
    return p;
  });
}

function parseOne(v: unknown): WlPreset | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const num = (x: unknown) => (x === null || x === undefined || x === "" ? Number.NaN : Number(x));
  const center = num(o.center);
  const width = num(o.width);
  const set = Number.isFinite(center) && Number.isFinite(width) && width > 0;
  const name = typeof o.name === "string" ? o.name : undefined;
  const labelKey = typeof o.labelKey === "string" ? o.labelKey : undefined;
  const key = typeof o.key === "string" && o.key ? o.key : set ? `p-${center}-${width}` : "";
  if (!key) return null;
  return {
    key,
    ...(name !== undefined ? { name } : {}),
    ...(labelKey !== undefined ? { labelKey } : {}),
    ...(set ? { center, width } : {}),
    modality: normalizeModality(o.modality),
    fkey: parseFKey(o.fkey),
  };
}

/** モダリティとキーの欄を持たない保存データ（以前の版の形式）に、既定の割り当てを足す。 */
function migrate(list: readonly WlPreset[]): WlPreset[] {
  const out = list.map((p, i): WlPreset => ({
    ...p,
    modality: BUILTIN_CT_KEYS.has(p.key) ? "CT" : "",
    fkey: i < 6 ? WL_FKEYS[i] : "",
  }));
  const tumor = out.find((p) => p.key === TUMOR_SLOT.key);
  if (!tumor) return [...out, TUMOR_SLOT];
  if (!tumor.fkey) tumor.fkey = "F8";
  return out;
}

/** 保存文字列 → プリセット。未設定・空・壊れは組み込み既定。 */
export function parseStoredPresets(raw: string | null | undefined): WlPreset[] {
  if (!raw || !raw.trim()) return DEFAULT_PRESETS;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return DEFAULT_PRESETS;
  }
  if (!Array.isArray(parsed)) return DEFAULT_PRESETS;
  const list = parsed.map(parseOne).filter((p): p is WlPreset => p !== null);
  if (list.length === 0) return DEFAULT_PRESETS;
  const current = parsed.some((o) => !!o && typeof o === "object" && ("fkey" in o || "modality" in o));
  return dedupeFKeys(current ? list : migrate(list));
}

/**
 * プリセットの値を、描画の窓（モダリティ値）の単位へ直す係数で割る。
 * PT を指定したプリセットの値は、SUV 校正済みの画像では SUV（画面の W/L と同じ単位）。
 */
export function presetWindow(p: { center: number; width: number; modality: string }, suvScale: number | undefined): { center: number; width: number } {
  const s = p.modality === "PT" && suvScale && Number.isFinite(suvScale) && suvScale > 0 ? suvScale : 1;
  return { center: p.center / s, width: p.width / s };
}
