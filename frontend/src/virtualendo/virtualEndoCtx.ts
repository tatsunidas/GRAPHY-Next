/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 仮想内視鏡ウィンドウの起動コンテキスト（開く側が localStorage に書き、ウィンドウが読む。MPR・3D と同じ方式）。 */
import type { Series, Study } from "../api";
import { desktop } from "../desktopBridge";

export const VIRTUAL_ENDO_SCREEN = "virtualendo";
export const VIRTUAL_ENDO_CTX_KEY = "graphy-virtualendo-ctx";

export interface VirtualEndoCtx {
  study: Study;
  series?: Series;
  /** 表示中の c・t（複数チャンネル・時相のシリーズ）。 */
  c?: number;
  t?: number;
  ts: number;
}

export function readVirtualEndoCtx(): VirtualEndoCtx | null {
  try {
    const raw = localStorage.getItem(VIRTUAL_ENDO_CTX_KEY);
    const ctx = raw ? (JSON.parse(raw) as VirtualEndoCtx) : null;
    return ctx?.study ? ctx : null;
  } catch {
    return null;
  }
}

/** コンテキストを書いて、ウィンドウを開く（desktop は別ウィンドウ、web は名前つきのタブ）。 */
export function openVirtualEndo(ctx: Omit<VirtualEndoCtx, "ts">): void {
  localStorage.setItem(VIRTUAL_ENDO_CTX_KEY, JSON.stringify({ ...ctx, ts: Date.now() }));
  const d = desktop();
  if (d?.openViewer) void d.openViewer(VIRTUAL_ENDO_SCREEN);
  else window.open(`${window.location.pathname}#${VIRTUAL_ENDO_SCREEN}`, `graphy-${VIRTUAL_ENDO_SCREEN}`);
}
