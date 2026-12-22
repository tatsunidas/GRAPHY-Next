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
  /** 開いたときに、経路として足す点列（3D ビューアの中心線から開いたとき）。読んだ窓が消す。 */
  importPath?: VirtualEndoImportPath;
  ts: number;
}
export interface VirtualEndoImportPath {
  name: string;
  /** 制御点（患者座標 LPS・mm）。 */
  points: [number, number, number][];
}
/** 1 本の経路として受け取る点の数の上限（手で直せる点数を大きく超えるものは受け取らない）。 */
export const IMPORT_PATH_MAX_POINTS = 2000;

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

/**
 * 起動コンテキストに付いてきた経路を 1 回だけ取り出す（取り出したら消す。窓の読み直しで同じ経路が 2 回足されないように）。
 * 表示中のシリーズ宛てでないもの・形が壊れているものは取り出さない（壊れているものは消す）。
 */
export function takeImportPath(seriesUid: string): VirtualEndoImportPath | null {
  const ctx = readVirtualEndoCtx();
  const ip = ctx?.importPath;
  if (!ctx || !ip) return null;
  if (ctx.series?.seriesInstanceUid !== seriesUid) return null;
  const { importPath: _drop, ...rest } = ctx;
  localStorage.setItem(VIRTUAL_ENDO_CTX_KEY, JSON.stringify(rest));
  const ok =
    typeof ip.name === "string" &&
    Array.isArray(ip.points) &&
    ip.points.length >= 2 &&
    ip.points.length <= IMPORT_PATH_MAX_POINTS &&
    ip.points.every((p) => Array.isArray(p) && p.length === 3 && p.every((v) => Number.isFinite(v)));
  return ok ? { name: ip.name.slice(0, 80), points: ip.points.map((p) => [p[0], p[1], p[2]]) } : null;
}
