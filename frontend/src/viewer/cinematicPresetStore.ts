/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * Cinematic（陰影）プリセットの保存。置き場所は backend の設定ストア（`/api/settings`）に `cine.preset.<id>` の
 * 1 キー 1 件（`userLutStore.ts` と同じ形。値の列が 4000 文字までなので 1 件ずつ分ける。削除は空文字で上書きし、
 * 読む側は空を「無い」として扱う）。変更は BroadcastChannel＋localStorage で他ウィンドウへ通知する。
 */
import type { CinematicLook } from "./cinematicLook";
import { useEffect, useState } from "react";
import type { VtkCinematicParams } from "./vtkVolumeView";
import { fetchSettings, saveSettings } from "../settings/settingsApi";
import {
  CINE_PRESET_MAX_COUNT,
  parseCinematicPreset,
  serializeCinematicPreset,
  type CinematicPreset,
} from "./cinematicPreset";

export const CINE_PRESET_PREFIX = "cine.preset.";
/** 3D を開いたときに自動で使うプリセットの id（`cine.preset.` の外に置く。中だと一覧が「壊れた値」と数える）。空文字＝なし。 */
export const CINE_DEFAULT_KEY = "cine.defaultPreset";
const ID_RE = /^[a-z0-9]{4,24}$/;
const CHANNEL = "graphy-cine-presets";
const LS_KEY = "graphy-cine-presets-changed";

export interface BrokenCinematicPreset {
  key: string;
  reason: "unreadable" | "id-mismatch";
}

const byName = (a: CinematicPreset, b: CinematicPreset) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** 設定の全キーから保存済みのプリセットを取り出す。読めないものは黙って捨てず、理由つきで返す（空文字は削除済み）。 */
export function extractCinematicPresets(settings: Record<string, string>): {
  items: CinematicPreset[];
  broken: BrokenCinematicPreset[];
} {
  const items: CinematicPreset[] = [];
  const broken: BrokenCinematicPreset[] = [];
  for (const [key, value] of Object.entries(settings)) {
    if (!key.startsWith(CINE_PRESET_PREFIX) || value === "") continue;
    const p = parseCinematicPreset(value);
    if (!p) broken.push({ key, reason: "unreadable" });
    else if (CINE_PRESET_PREFIX + p.id !== key) broken.push({ key, reason: "id-mismatch" });
    else items.push(p);
  }
  return { items: items.sort(byName), broken };
}

/** 設定の全キーから既定のプリセットの id を取り出す（形式が違えば空）。 */
export function extractDefaultPresetId(settings: Record<string, string>): string {
  const v = (settings[CINE_DEFAULT_KEY] ?? "").trim();
  return ID_RE.test(v) ? v : "";
}

export const toStoreUpdate = (p: CinematicPreset): Record<string, string> => ({
  [CINE_PRESET_PREFIX + p.id]: serializeCinematicPreset(p),
});
export const toDeleteUpdate = (id: string): Record<string, string> => ({ [CINE_PRESET_PREFIX + id]: "" });

export async function loadCinematicPresets(): Promise<{ items: CinematicPreset[]; broken: BrokenCinematicPreset[]; defaultId: string }> {
  const s = await fetchSettings();
  return { ...extractCinematicPresets(s), defaultId: extractDefaultPresetId(s) };
}

/** 既定のプリセットを決める（空文字で外す）。 */
export async function setDefaultCinematicPreset(id: string): Promise<void> {
  await saveSettings({ [CINE_DEFAULT_KEY]: id });
  emitCinematicPresetsChanged();
}

/** 保存。新規（id が未保存）で上限を超えるときは例外。 */
export async function saveCinematicPreset(p: CinematicPreset): Promise<void> {
  const cur = await fetchSettings();
  const exists = cur[CINE_PRESET_PREFIX + p.id] !== undefined && cur[CINE_PRESET_PREFIX + p.id] !== "";
  if (!exists && extractCinematicPresets(cur).items.length >= CINE_PRESET_MAX_COUNT) throw new Error("cinematic preset limit");
  await saveSettings(toStoreUpdate(p));
  emitCinematicPresetsChanged();
}

/** 削除。既定のプリセットだったら、既定も外す（同じ保存で）。 */
export async function deleteCinematicPreset(id: string): Promise<void> {
  const wasDefault = extractDefaultPresetId(await fetchSettings()) === id;
  await saveSettings({ ...toDeleteUpdate(id), ...(wasDefault ? { [CINE_DEFAULT_KEY]: "" } : {}) });
  emitCinematicPresetsChanged();
}

export function emitCinematicPresetsChanged(): void {
  const payload = JSON.stringify({ ts: Date.now() });
  try {
    const bc = new BroadcastChannel(CHANNEL);
    bc.postMessage(payload);
    bc.close();
  } catch {
    /* 非対応環境は localStorage のみ */
  }
  try {
    localStorage.setItem(LS_KEY, payload);
  } catch {
    /* ストレージ不可は無視 */
  }
}

export function subscribeCinematicPresetsChanged(cb: () => void): () => void {
  let bc: BroadcastChannel | null = null;
  try {
    bc = new BroadcastChannel(CHANNEL);
    bc.onmessage = () => cb();
  } catch {
    bc = null;
  }
  const onStorage = (e: StorageEvent) => {
    if (e.key === LS_KEY && e.newValue) cb();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    bc?.close();
    window.removeEventListener("storage", onStorage);
  };
}

/** 外部（MCP）からプリセットが適用された通知（同じウィンドウ内だけ）。開いているダイアログの表示を追従させる。 */
export interface ShadingApplied {
  id: string;
  params: VtkCinematicParams;
  look: CinematicLook;
  clamped: boolean;
}
const appliedListeners = new Set<(a: ShadingApplied) => void>();
export function emitShadingApplied(a: ShadingApplied): void {
  for (const f of [...appliedListeners]) f(a);
}
export function subscribeShadingApplied(cb: (a: ShadingApplied) => void): () => void {
  appliedListeners.add(cb);
  return () => {
    appliedListeners.delete(cb);
  };
}

/** 保存済みプリセットを購読する React フック（変更通知で自動再読込）。 */
export function useCinematicPresets(): {
  items: CinematicPreset[];
  broken: BrokenCinematicPreset[];
  defaultId: string;
  /** 最初の読み込みが済んだ。 */
  loaded: boolean;
  error: boolean;
  reload: () => void;
} {
  const [state, setState] = useState<{ items: CinematicPreset[]; broken: BrokenCinematicPreset[]; defaultId: string; loaded: boolean; error: boolean }>({
    items: [],
    broken: [],
    defaultId: "",
    loaded: false,
    error: false,
  });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    const reload = () =>
      loadCinematicPresets()
        .then((r) => {
          if (alive) setState({ ...r, loaded: true, error: false });
        })
        .catch(() => {
          if (alive) setState((s) => ({ ...s, error: true }));
        });
    reload();
    const unsub = subscribeCinematicPresetsChanged(reload);
    return () => {
      alive = false;
      unsub();
    };
  }, [tick]);
  return { ...state, reload: () => setTick((n) => n + 1) };
}
