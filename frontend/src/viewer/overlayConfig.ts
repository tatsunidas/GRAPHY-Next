/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { useSyncExternalStore } from "react";

/** 画像上テキストの 1 項目。tag は 8 桁hex（例 "00100010"）か特殊トークン "AGE"。 */
export interface OverlayField {
  tag: string;
  /** タグ名（自動補完・表示用）。 */
  keyword?: string;
  /** VR（書式整形用: PN/DA/TM 等）。 */
  vr?: string;
  /** 値の前に付ける見出し（「kV: 120」の kV）。空なら値だけ。 */
  label?: string;
}

export type OverlayCorner = "topLeft" | "topRight" | "bottomLeft" | "bottomRight";

export type OverlayConfig = Record<OverlayCorner, OverlayField[]>;

/** 1 隅あたり最大項目数。 */
export const MAX_FIELDS_PER_CORNER = 5;
/** 1 項目あたり最大文字数（可読性確保）。 */
export const MAX_VALUE_CHARS = 20;
/** 見出しの最大文字数。 */
export const MAX_LABEL_CHARS = 12;

/**
 * 4 隅の設定一式。`default` は全モダリティ共通。`byModality[MOD]` はそのモダリティ専用で、
 * `enabled[MOD]` が真のときだけ使う（オフにしても内容は残す）。専用は 4 隅を丸ごと置き換える。
 */
export interface OverlayConfigSet {
  default: OverlayConfig;
  byModality: Record<string, OverlayConfig>;
  enabled: Record<string, boolean>;
  /** 4 隅の文字サイズ（px）。無ければ既定（{@link OVERLAY_FONT_SIZE}.default）。全モダリティ共通。 */
  fontSize?: number;
}

/** 4 隅の文字サイズ（px）の範囲と既定。既定は従来の固定値 12。 */
export const OVERLAY_FONT_SIZE = { min: 8, max: 32, default: 12 } as const;

/** 範囲内の整数だけを受け付ける（範囲外・非数・未設定は undefined＝既定）。純関数。 */
export function normalizeOverlayFontSize(v: unknown): number | undefined {
  const n = typeof v === "string" ? (v.trim() === "" ? NaN : Number(v)) : v;
  if (typeof n !== "number" || !Number.isFinite(n)) return undefined;
  if (n < OVERLAY_FONT_SIZE.min || n > OVERLAY_FONT_SIZE.max) return undefined;
  return Math.round(n);
}

/** 表示に使う文字サイズ（px）。 */
export function overlayFontSizeOf(set: OverlayConfigSet): number {
  return set.fontSize ?? OVERLAY_FONT_SIZE.default;
}

/** 既定: 左上=患者情報、右上=シリーズ情報。下段は空。 */
export const DEFAULT_OVERLAY_CONFIG: OverlayConfig = {
  topLeft: [
    { tag: "00100010", keyword: "PatientName", vr: "PN" },
    { tag: "00100020", keyword: "PatientID", vr: "LO" },
    { tag: "00100040", keyword: "PatientSex", vr: "CS" },
    { tag: "00100030", keyword: "PatientBirthDate", vr: "DA" },
    { tag: "AGE", keyword: "Age" },
  ],
  topRight: [
    { tag: "0008103E", keyword: "SeriesDescription", vr: "LO" },
    { tag: "00181030", keyword: "ProtocolName", vr: "LO" },
    { tag: "00185100", keyword: "PatientPosition", vr: "CS" },
    { tag: "00200011", keyword: "SeriesNumber", vr: "IS" },
    { tag: "00200013", keyword: "InstanceNumber", vr: "IS" },
  ],
  bottomLeft: [],
  bottomRight: [],
};

const STORAGE_KEY_V2 = "graphy.overlayConfig.v2";
/** 旧の保存（共通 1 設定）。読むだけで、書き換えない（旧版へ戻しても設定が壊れない）。 */
const LEGACY_KEY = "graphy.overlayConfig";
const EVENT = "graphy:overlayConfig";
const CORNERS: OverlayCorner[] = ["topLeft", "topRight", "bottomLeft", "bottomRight"];

function clone<T>(c: T): T {
  return JSON.parse(JSON.stringify(c));
}

export function defaultOverlayConfigSet(): OverlayConfigSet {
  return { default: clone(DEFAULT_OVERLAY_CONFIG), byModality: {}, enabled: {} };
}

function normalizeConfig(v: unknown): OverlayConfig {
  const o = (v ?? {}) as Partial<Record<OverlayCorner, unknown>>;
  const out = { topLeft: [], topRight: [], bottomLeft: [], bottomRight: [] } as OverlayConfig;
  for (const c of CORNERS) out[c] = Array.isArray(o[c]) ? (o[c] as OverlayField[]) : [];
  return out;
}

/** モダリティの表記ゆれ（空白・小文字）をそろえる。無ければ null。 */
export function normalizeModality(m: string | null | undefined): string | null {
  const t = (m ?? "").trim().toUpperCase();
  return t === "" ? null : t;
}

/** 設定一式を読む。v2 があればそれ、無ければ旧の保存を共通として取り込む。壊れていれば既定。 */
export function loadOverlayConfigSet(): OverlayConfigSet {
  try {
    const v2 = localStorage.getItem(STORAGE_KEY_V2);
    if (v2) {
      const p = JSON.parse(v2) as Partial<OverlayConfigSet>;
      const byModality: Record<string, OverlayConfig> = {};
      for (const [k, v] of Object.entries(p.byModality ?? {})) {
        const mod = normalizeModality(k);
        if (mod) byModality[mod] = normalizeConfig(v);
      }
      const enabled: Record<string, boolean> = {};
      for (const [k, v] of Object.entries(p.enabled ?? {})) {
        const mod = normalizeModality(k);
        if (mod) enabled[mod] = v === true;
      }
      return { default: normalizeConfig(p.default), byModality, enabled, fontSize: normalizeOverlayFontSize(p.fontSize) };
    }
    const legacy = localStorage.getItem(LEGACY_KEY);
    if (legacy) return { default: normalizeConfig(JSON.parse(legacy)), byModality: {}, enabled: {} };
  } catch {
    /* 壊れた保存は既定に戻す */
  }
  return defaultOverlayConfigSet();
}

export function saveOverlayConfigSet(set: OverlayConfigSet): void {
  localStorage.setItem(STORAGE_KEY_V2, JSON.stringify({ version: 2, ...set }));
  window.dispatchEvent(new Event(EVENT));
}

/** 共通・専用ともに初期状態へ戻す（新旧の保存を両方消す）。 */
export function resetOverlayConfigSet(): void {
  localStorage.removeItem(STORAGE_KEY_V2);
  localStorage.removeItem(LEGACY_KEY);
  window.dispatchEvent(new Event(EVENT));
}

/** 表示するモダリティの設定を選ぶ。専用が有効ならそれ、無ければ（Modality が読めないときも）共通。 */
export function pickOverlayConfig(set: OverlayConfigSet, modality: string | null | undefined): OverlayConfig {
  const mod = normalizeModality(modality);
  if (mod && set.enabled[mod] === true && set.byModality[mod]) return set.byModality[mod];
  return set.default;
}

// --- React 連携（設定変更で再描画）---

let cached: OverlayConfigSet | null = null;
let cachedRaw: string | null = null;

function getSnapshot(): OverlayConfigSet {
  const raw = `${localStorage.getItem(STORAGE_KEY_V2) ?? ""}\u0000${localStorage.getItem(LEGACY_KEY) ?? ""}`;
  if (raw !== cachedRaw || cached === null) {
    cachedRaw = raw;
    cached = loadOverlayConfigSet();
  }
  return cached;
}

function subscribe(cb: () => void): () => void {
  const handler = () => cb();
  window.addEventListener(EVENT, handler);
  window.addEventListener("storage", handler); // 別タブ/別ウィンドウ変更も拾う
  return () => {
    window.removeEventListener(EVENT, handler);
    window.removeEventListener("storage", handler);
  };
}

/** 現在のオーバーレイ設定一式を購読する（設定保存で自動再描画）。 */
export function useOverlayConfigSet(): OverlayConfigSet {
  return useSyncExternalStore(subscribe, getSnapshot);
}
