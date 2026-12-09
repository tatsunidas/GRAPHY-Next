/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 3D プリセットの保存。backend の設定ストアに `viewer3d.preset.<id>` の 1 キー 1 件（`cinematicPresetStore.ts` と同じ形。
 * 削除は空文字）。変更は BroadcastChannel＋localStorage で他の窓・他の部品へ知らせる。
 */
import { useCallback, useEffect, useState } from "react";
import { fetchSettings, saveSettings } from "../settings/settingsApi";
import { PRESET3D_MAX_COUNT, parsePreset3d, serializePreset3d, type Preset3d } from "./preset3d";

export const PRESET3D_PREFIX = "viewer3d.preset.";
const CHANNEL = "graphy-3d-presets";
const LS_KEY = "graphy-3d-presets-changed";

export function extractPresets3d(settings: Record<string, string>): { items: Preset3d[]; broken: string[] } {
  const items: Preset3d[] = [];
  const broken: string[] = [];
  for (const [key, value] of Object.entries(settings)) {
    if (!key.startsWith(PRESET3D_PREFIX) || value === "") continue;
    const p = parsePreset3d(value);
    if (p && PRESET3D_PREFIX + p.id === key) items.push(p);
    else broken.push(key);
  }
  items.sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1));
  return { items, broken };
}

/** まとめて保存（読み込みでも 1 回の書き込み）。新しく増える分が上限を超えるなら例外。 */
export async function savePresets3d(list: Preset3d[]): Promise<void> {
  const cur = await fetchSettings();
  const added = list.filter((p) => !cur[PRESET3D_PREFIX + p.id]).length;
  if (added > 0 && extractPresets3d(cur).items.length + added > PRESET3D_MAX_COUNT) throw new Error("3d preset limit");
  await saveSettings(Object.fromEntries(list.map((p) => [PRESET3D_PREFIX + p.id, serializePreset3d(p)])));
  emit();
}

export async function deletePreset3d(id: string): Promise<void> {
  await saveSettings({ [PRESET3D_PREFIX + id]: "" });
  emit();
}

function emit(): void {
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

function subscribe(cb: () => void): () => void {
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

export function usePresets3d(): { items: Preset3d[]; broken: string[]; error: boolean; reload: () => void } {
  const [state, setState] = useState<{ items: Preset3d[]; broken: string[]; error: boolean }>({ items: [], broken: [], error: false });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    const load = () =>
      fetchSettings()
        .then((r) => {
          if (alive) setState({ ...extractPresets3d(r), error: false });
        })
        .catch(() => {
          if (alive) setState((s) => ({ ...s, error: true }));
        });
    void load();
    const unsub = subscribe(() => void load());
    return () => {
      alive = false;
      unsub();
    };
  }, [tick]);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  return { ...state, reload };
}
