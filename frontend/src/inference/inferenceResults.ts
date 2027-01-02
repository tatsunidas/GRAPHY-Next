/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 推論サーバーの結果のうち、プラグインがサーバーの応答から組み立てるもの（点・箱・数値・分類・文章）の検査。
// 外れたら丸めず・切り詰めず、まるごと断る（fw/inference-server-design.md）。
import { neutralizeFormula } from "../viewer/roiStatsCsv";
import type {
  PluginAnnotationItem,
  PluginExportGrid,
  PluginInferenceReport,
  PluginInferenceShapes,
} from "../plugins/pluginTypes";

export const MAX_SHAPES = 1000;
export const MAX_VALUES = 500;
export const MAX_TEXTS = 20;
export const MAX_TEXT_CHARS = 8000;
export const MAX_NAME_CHARS = 128;

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string };
const fail = (error: string) => ({ ok: false as const, error });

const isName = (s: unknown): s is string => typeof s === "string" && s.trim() !== "" && s.length <= MAX_NAME_CHARS;
const isVec3 = (v: unknown): v is [number, number, number] =>
  Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x));
const arrayOf = (v: unknown, max: number): unknown[] | null =>
  v === undefined ? [] : Array.isArray(v) && v.length <= max ? v : null;

/** 患者座標 → 画素座標 [列, 行]（左上隅が 0,0）とスライス番号。画像の外は null。 */
export function toPixel(grid: PluginExportGrid, lps: [number, number, number]): { k: number; at: [number, number] } | null {
  const r = grid.iop.slice(0, 3);
  const c = grid.iop.slice(3, 6);
  const n = [r[1] * c[2] - r[2] * c[1], r[2] * c[0] - r[0] * c[2], r[0] * c[1] - r[1] * c[0]];
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const d = [0, 1, 2].map((q) => lps[q] - grid.ipp[q]);
  const step = dot(grid.sliceStep, n);
  // 1 枚だけの画像は sliceStep が法線を向くとは限らないので、0 なら面内の点だけを受ける
  const k = step !== 0 ? Math.round(dot(d, n) / step) : 0;
  if (step === 0 && Math.abs(dot(d, n)) > grid.spacing[2] / 2) return null;
  if (k < 0 || k >= grid.dims[2]) return null;
  if (step !== 0 && Math.abs(dot(d, n) / step - k) > 0.5) return null;
  const p = [0, 1, 2].map((q) => d[q] - k * grid.sliceStep[q]);
  const col = dot(p, r) / grid.spacing[0] + 0.5;
  const row = dot(p, c) / grid.spacing[1] + 0.5;
  if (col < 0 || row < 0 || col > grid.dims[0] || row > grid.dims[1]) return null;
  return { k, at: [col, row] };
}

/** 点・箱を、送ったシリーズの元の画像の上の図形（`saveAnnotationState` の items）にする。 */
export function shapesToAnnotations(
  grid: PluginExportGrid,
  sops: Array<string | null>,
  shapes: PluginInferenceShapes,
): Checked<PluginAnnotationItem[]> {
  const points = arrayOf(shapes?.points, MAX_SHAPES);
  const boxes = arrayOf(shapes?.boxes, MAX_SHAPES);
  if (!points || !boxes) return fail("bad-result");
  if (points.length + boxes.length === 0) return fail("empty-result");
  const out: PluginAnnotationItem[] = [];
  const name = (label: unknown) => label === undefined || isName(label);
  for (const raw of points) {
    const p = raw as { lps?: unknown; label?: unknown };
    if (!p || !isVec3(p.lps) || !name(p.label)) return fail("bad-result");
    const q = toPixel(grid, p.lps);
    const sop = q && sops[q.k];
    if (!q) return fail("point-outside");
    if (!sop) return fail("no-source-image");
    out.push({ sopInstanceUid: sop, type: "point", at: q.at });
    if (p.label) out.push({ sopInstanceUid: sop, type: "text", at: q.at, text: p.label as string });
  }
  for (const raw of boxes) {
    const b = raw as { fromLps?: unknown; toLps?: unknown; label?: unknown };
    if (!b || !isVec3(b.fromLps) || !isVec3(b.toLps) || !name(b.label)) return fail("bad-result");
    const from = toPixel(grid, b.fromLps);
    const to = toPixel(grid, b.toLps);
    if (!from || !to) return fail("point-outside");
    if (from.k !== to.k) return fail("box-not-planar");
    // 始点 < 終点（列・行とも）。向きが逆の箱は直さない
    if (!(from.at[0] < to.at[0] && from.at[1] < to.at[1])) return fail("bad-box");
    const sop = sops[from.k];
    if (!sop) return fail("no-source-image");
    out.push({ sopInstanceUid: sop, type: "box", from: from.at, to: to.at });
    if (b.label) out.push({ sopInstanceUid: sop, type: "text", at: from.at, text: b.label as string });
  }
  return { ok: true, value: out };
}

export interface CheckedReport {
  title: string;
  values: Array<{ name: string; value: number; unit: string }>;
  classes: Array<{ name: string; probability: number | null }>;
  texts: string[];
}

export function checkReport(r: PluginInferenceReport): Checked<CheckedReport> {
  const values = arrayOf(r?.values, MAX_VALUES);
  const classes = arrayOf(r?.classes, MAX_VALUES);
  const texts = arrayOf(r?.texts, MAX_TEXTS);
  const allowed = arrayOf(r?.allowedClasses, MAX_VALUES);
  if (!values || !classes || !texts || !allowed) return fail("bad-result");
  if (values.length + classes.length + texts.length === 0) return fail("empty-result");
  if (r.title !== undefined && !isName(r.title)) return fail("bad-result");
  const out: CheckedReport = { title: r.title ?? "", values: [], classes: [], texts: [] };
  for (const raw of values) {
    const v = raw as { name?: unknown; value?: unknown; unit?: unknown; min?: unknown; max?: unknown };
    if (!v || !isName(v.name) || typeof v.unit !== "string" || v.unit.length > MAX_NAME_CHARS) return fail("bad-result");
    if (typeof v.value !== "number" || !Number.isFinite(v.value)) return fail("value-out-of-range");
    for (const bound of [v.min, v.max]) if (bound !== undefined && !Number.isFinite(bound)) return fail("bad-result");
    if ((v.min !== undefined && v.value < (v.min as number)) || (v.max !== undefined && v.value > (v.max as number))) {
      return fail("value-out-of-range");
    }
    out.values.push({ name: v.name, value: v.value, unit: v.unit });
  }
  for (const raw of classes) {
    const c = raw as { name?: unknown; probability?: unknown };
    if (!c || !isName(c.name) || !allowed.includes(c.name)) return fail("label-out-of-range");
    const p = c.probability;
    if (p !== undefined && !(typeof p === "number" && p >= 0 && p <= 1)) return fail("value-out-of-range");
    out.classes.push({ name: c.name, probability: (p as number | undefined) ?? null });
  }
  for (const t of texts) {
    if (typeof t !== "string" || t.length > MAX_TEXT_CHARS) return fail("bad-result");
    out.texts.push(t);
  }
  return { ok: true, value: out };
}

/** CSV。表計算ソフトが式として読む先頭の文字には ' を付ける。 */
export function reportCsv(r: CheckedReport, model: string): string {
  const cell = (s: string) => {
    const safe = neutralizeFormula(s);
    return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const rows = [["kind", "name", "value", "unit", "model"]];
  for (const v of r.values) rows.push(["value", v.name, String(v.value), v.unit, model]);
  for (const c of r.classes) rows.push(["class", c.name, c.probability === null ? "" : String(c.probability), "", model]);
  r.texts.forEach((t, i) => rows.push(["text", String(i + 1), t, "", model]));
  return rows.map((row) => row.map(cell).join(",")).join("\r\n") + "\r\n";
}
