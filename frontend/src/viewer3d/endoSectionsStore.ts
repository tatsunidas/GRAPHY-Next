/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 内視鏡の断面の欄を出すかどうか（この窓の中だけ。既定はオン）。 */
import { useSyncExternalStore } from "react";

let on = true;
const listeners = new Set<() => void>();

export function getEndoSections(): boolean {
  return on;
}

export function setEndoSections(v: boolean): void {
  if (v === on) return;
  on = v;
  for (const l of [...listeners]) l();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function useEndoSections(): boolean {
  return useSyncExternalStore(subscribe, getEndoSections);
}

/** 断面の欄の左端（画面の px）。欄が出ていなければ null。操作欄を欄に重ねないために使う。 */
let left: number | null = null;

export function setEndoSectionsLeft(v: number | null): void {
  if (v === left) return;
  left = v;
  for (const l of [...listeners]) l();
}

export function useEndoSectionsLeft(): number | null {
  return useSyncExternalStore(subscribe, () => left);
}
