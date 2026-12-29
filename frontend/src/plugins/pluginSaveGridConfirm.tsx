/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 画面に依らない host API の保存確認。中身は `PluginSaveConfirmDialog`（抑止できない）。
 * 置き方は `pluginCallConfirm.tsx` と同じ（ストア＋ `App.tsx` に Host を 1 つ）。
 */
import { useSyncExternalStore, type ReactNode } from "react";
import { PluginSaveConfirmDialog, type PluginSaveRequest } from "../viewer2d/PluginSaveConfirmDialog";

interface Pending {
  request: PluginSaveRequest;
  resolve: (accepted: boolean) => void;
}

let current: Pending | null = null;
const waiting: Pending[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
const peek = () => current;

export function confirmPluginSaveInApp(request: PluginSaveRequest): Promise<boolean> {
  return new Promise((resolve) => {
    const p = { request, resolve };
    if (current) waiting.push(p);
    else {
      current = p;
      emit();
    }
  });
}

function settle(accepted: boolean): void {
  const done = current;
  current = waiting.shift() ?? null;
  emit();
  done?.resolve(accepted);
}

export function PluginSaveConfirmHost(): ReactNode {
  const p = useSyncExternalStore(subscribe, peek, peek);
  if (!p) return null;
  return <PluginSaveConfirmDialog request={p.request} onConfirm={() => settle(true)} onCancel={() => settle(false)} />;
}
