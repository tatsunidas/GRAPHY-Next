/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 利用者が作った LUT（`lutProfile.ts` の UserLut）の保存。2D・3D・別ウィンドウで共有する。
 *
 * 置き場所は backend の設定ストア（`/api/settings`）に `lut.user.<id>` の 1 キー 1 件（`hanging.protocol.<id>` と同じ形）。
 * 値の列が 4000 文字までなので 1 件ずつ分ける。設定ストアに削除 API が無いので、削除は空文字で上書きし、読む側は空を
 * 「無い」として扱う。変更は BroadcastChannel＋localStorage で他ウィンドウへ通知する（`wlPresetStore.ts` と同じ二重経路）。
 */
import { useEffect, useState } from "react";
import { fetchSettings, saveSettings } from "../settings/settingsApi";
import { parseUserLut, serializeUserLut, type UserLut } from "./lutProfile";

export const USER_LUT_PREFIX = "lut.user.";
export const USER_LUT_NAME_MAX = 60;
const CHANNEL = "graphy-user-luts";
const LS_KEY = "graphy-user-luts-changed";

export interface BrokenUserLut {
  key: string;
  reason: string;
}

const byName = (a: UserLut, b: UserLut) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** 設定の全キーから保存済みの LUT を取り出す。読めないものは黙って捨てず、理由つきで返す（空文字は削除済み）。 */
export function extractUserLuts(settings: Record<string, string>): { items: UserLut[]; broken: BrokenUserLut[] } {
  const items: UserLut[] = [];
  const broken: BrokenUserLut[] = [];
  for (const [key, value] of Object.entries(settings)) {
    if (!key.startsWith(USER_LUT_PREFIX) || value === "") continue;
    const lut = parseUserLut(value);
    if (!lut) broken.push({ key, reason: "unreadable" });
    else if (USER_LUT_PREFIX + lut.id !== key) broken.push({ key, reason: "id-mismatch" });
    else items.push(lut);
  }
  return { items: items.sort(byName), broken };
}

/** 保存の更新分（直列化が上限を超えるときは例外）。 */
export const toStoreUpdate = (lut: UserLut): Record<string, string> => ({ [USER_LUT_PREFIX + lut.id]: serializeUserLut(lut) });
/** 削除の更新分（空文字で上書き）。 */
export const toDeleteUpdate = (id: string): Record<string, string> => ({ [USER_LUT_PREFIX + id]: "" });

export async function loadUserLuts(): Promise<UserLut[]> {
  return extractUserLuts(await fetchSettings()).items;
}

export async function saveUserLut(lut: UserLut): Promise<void> {
  await saveSettings(toStoreUpdate(lut));
  emitUserLutsChanged();
}

export async function deleteUserLut(id: string): Promise<void> {
  await saveSettings(toDeleteUpdate(id));
  emitUserLutsChanged();
}

export function emitUserLutsChanged(): void {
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

export function subscribeUserLutsChanged(cb: () => void): () => void {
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

/** 保存済みの利用者 LUT を購読する React フック（変更通知で自動再読込）。読み込み失敗は空のまま。 */
export function useUserLuts(enabled = true): UserLut[] {
  const [luts, setLuts] = useState<UserLut[]>([]);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const reload = () =>
      loadUserLuts()
        .then((l) => {
          if (alive) setLuts(l);
        })
        .catch(() => {
          /* 空のまま */
        });
    reload();
    const unsub = subscribeUserLutsChanged(reload);
    return () => {
      alive = false;
      unsub();
    };
  }, [enabled]);
  return luts;
}
