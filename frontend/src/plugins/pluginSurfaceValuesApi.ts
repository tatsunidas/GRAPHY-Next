/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * host.showSurfaceValues: プラグインが、頂点ごとの値つきのメッシュを 3D 窓へ出す。
 *
 * <p>検証（理由つきで拒否・黙って捨てない）→ 窓間ストアへ登録 → 3D 窓を開く、までを受け持つ。
 * 出自（プラグイン id・名前・版）は host が入れる（spec に何が書かれていても使わない）。
 */
import type { PluginSurfaceEntry } from "../viewer3d/pluginSurfaceStore";
import { listPluginSurfaces, nextPluginSurfaceSeq, putPluginSurface } from "../viewer3d/pluginSurfaceStore";
import { isUsableRange } from "../viewer3d/surfaceValues";
import type { PluginSeriesRef } from "./pluginTypes";
import type { PluginViewer3dResult, PluginViewer3dSpec } from "./pluginViewer3dApi";

/** {@link Viewer2DPluginHost.showSurfaceValues} の引数。患者座標は LPS・mm。 */
export interface PluginSurfaceValuesSpec {
  /** 3D 窓のボリュームになるシリーズ（開いているタイルのもの）。 */
  source: PluginSeriesRef;
  /** 同じ key は置き換える（解析し直したら前の物体を外して差し替え）。 */
  key: string;
  /** 3D 窓の物体の名前。 */
  label: string;
  /** 値の単位（凡例に出す）。省略は空。 */
  unit?: string;
  /** 結果の注記（研究用・参考値など）。本体は要約も書き換えもせず、そのまま凡例の脇に出す。 */
  disclaimer?: string;
  mesh: {
    /** x,y,z の並び（LPS mm）。頂点数は長さ÷3。 */
    points: ArrayLike<number>;
    /** 3 つ組の頂点番号。 */
    triangles: ArrayLike<number>;
  };
  /** 頂点ごとの値（NaN＝値なし）。"image" は表示中の画像の値を頂点で読む。省略は単色の面。 */
  values?: ArrayLike<number> | "image";
  /** 単色の面の色（各 0〜1）。`values` を渡したときは使わない。 */
  color?: [number, number, number];
  /** 不透明度（0〜1）。 */
  opacity?: number;
  /** 色の範囲 [下端＝赤, 上端＝青]。省略は有限値の最小〜最大。 */
  range?: [number, number];
}

export interface PluginSurfaceValuesResult {
  ok: boolean;
  error?: string;
  /** 受理したときの key（検証と起動要求まで。窓の描画は非同期）。 */
  objectKey?: string;
}

export const MAX_SURFACE_VERTICES = 1_000_000;
export const MAX_SURFACE_TRIANGLES = 2_000_000;
const MAX_TEXT = 200;
const MAX_DISCLAIMER = 2000;

type Numeric = ArrayLike<number>;

export type ValidatedSurface =
  | { ok: true; points: Float32Array; triangles: Uint32Array; values: Float32Array | "image" | "none"; range?: [number, number]; color?: [number, number, number]; opacity?: number }
  | { ok: false; error: string };

function isNumeric(a: unknown): a is Numeric {
  return Array.isArray(a) || ArrayBuffer.isView(a);
}

/** 起動の前に弾けるものを弾く（何も書かない）。純関数。入力は配列・型付き配列を受け、内部では型付き配列へ写して持つ（呼び出し元の配列は参照しない）。 */
export function validateSurfaceValuesSpec(spec: PluginSurfaceValuesSpec): ValidatedSurface {
  if (!spec || typeof spec !== "object") return { ok: false, error: "spec が必要です" };
  if (typeof spec.key !== "string" || !spec.key || spec.key.length > MAX_TEXT) return { ok: false, error: `key は 1〜${MAX_TEXT} 文字の文字列です` };
  if (typeof spec.label !== "string" || !spec.label.trim() || spec.label.length > MAX_TEXT) return { ok: false, error: `label は 1〜${MAX_TEXT} 文字の文字列です` };
  if (spec.unit !== undefined && (typeof spec.unit !== "string" || spec.unit.length > 40)) return { ok: false, error: "unit は 40 文字以内の文字列です" };
  if (spec.disclaimer !== undefined && (typeof spec.disclaimer !== "string" || spec.disclaimer.length > MAX_DISCLAIMER)) {
    return { ok: false, error: `disclaimer は ${MAX_DISCLAIMER} 文字以内の文字列です` };
  }
  const mesh = spec.mesh;
  if (!mesh || !isNumeric(mesh.points) || !isNumeric(mesh.triangles)) return { ok: false, error: "mesh.points と mesh.triangles が必要です（配列か型付き配列）" };
  const pl = mesh.points.length;
  if (pl === 0 || pl % 3 !== 0) return { ok: false, error: "mesh.points は x,y,z の並び（長さが 3 の倍数・空でない）です" };
  const nv = pl / 3;
  if (nv > MAX_SURFACE_VERTICES) return { ok: false, error: `頂点が多すぎます（上限 ${MAX_SURFACE_VERTICES}）` };
  const tl = mesh.triangles.length;
  if (tl === 0 || tl % 3 !== 0) return { ok: false, error: "mesh.triangles は 3 つ組の頂点番号の並び（長さが 3 の倍数・空でない）です" };
  if (tl / 3 > MAX_SURFACE_TRIANGLES) return { ok: false, error: `三角形が多すぎます（上限 ${MAX_SURFACE_TRIANGLES}）` };

  const points = new Float32Array(pl);
  for (let i = 0; i < pl; i++) {
    const v = Number(mesh.points[i]);
    if (!Number.isFinite(v)) return { ok: false, error: `mesh.points[${i}] が有限の数ではありません` };
    points[i] = v;
  }
  const triangles = new Uint32Array(tl);
  for (let i = 0; i < tl; i++) {
    const v = Number(mesh.triangles[i]);
    if (!Number.isInteger(v) || v < 0 || v >= nv) return { ok: false, error: `mesh.triangles[${i}] が頂点番号の範囲（0〜${nv - 1}）の整数ではありません` };
    triangles[i] = v;
  }

  const inUnit = (x: unknown) => typeof x === "number" && x >= 0 && x <= 1;
  if (spec.color !== undefined && !(Array.isArray(spec.color) && spec.color.length === 3 && spec.color.every(inUnit))) {
    return { ok: false, error: "color は 0〜1 の [r, g, b] です" };
  }
  if (spec.opacity !== undefined && !inUnit(spec.opacity)) return { ok: false, error: "opacity は 0〜1 の数です" };
  const look = { ...(spec.color ? { color: [spec.color[0], spec.color[1], spec.color[2]] as [number, number, number] } : {}), ...(spec.opacity !== undefined ? { opacity: spec.opacity } : {}) };

  let values: Float32Array | "image" | "none";
  if (spec.values === undefined) {
    values = "none";
  } else if (spec.values === "image") {
    values = "image";
  } else if (isNumeric(spec.values)) {
    if (spec.values.length !== nv) return { ok: false, error: `values の数（${spec.values.length}）が頂点数（${nv}）と一致しません` };
    values = new Float32Array(nv);
    let finite = 0;
    for (let i = 0; i < nv; i++) {
      const raw = spec.values[i];
      // NaN は「値なし」。null・undefined・文字列などを黙って NaN にしない（型の取り違えを隠さない）。
      const v = typeof raw === "number" ? raw : Number.NaN;
      if (typeof raw !== "number") return { ok: false, error: `values[${i}] が数ではありません（値なしは NaN）` };
      if (v === Infinity || v === -Infinity) return { ok: false, error: `values[${i}] が無限大です（値なしは NaN）` };
      values[i] = v;
      if (!Number.isNaN(v)) finite++;
    }
    if (finite === 0) return { ok: false, error: "values に有限の値が 1 つもありません" };
  } else {
    return { ok: false, error: 'values は頂点ごとの数の並び、または "image" です' };
  }

  let range: [number, number] | undefined;
  if (spec.range !== undefined) {
    if (!Array.isArray(spec.range) || spec.range.length !== 2 || !isUsableRange([Number(spec.range[0]), Number(spec.range[1])])) {
      return { ok: false, error: "range は有限で min < max の [min, max] です" };
    }
    range = [Number(spec.range[0]), Number(spec.range[1])];
  } else if (values instanceof Float32Array) {
    // 自動の範囲が退化する（有限値がすべて同じ）なら、色の帯を割り当てられない。
    let lo = Infinity;
    let hi = -Infinity;
    for (const v of values) if (!Number.isNaN(v)) { if (v < lo) lo = v; if (v > hi) hi = v; }
    if (!(lo < hi)) return { ok: false, error: "有限の値がすべて同じです。range を指定してください" };
  }
  return { ok: true, points, triangles, values, ...(range ? { range } : {}), ...look };
}

export type PluginSurfaceProducer = { id: string; name: string; version: string };

/**
 * 検証 → 窓間ストアへ登録 → 3D 窓を開く。`openViewer3d` は同じ host の `openViewer3d`（シリーズの解決・一時／連結の拒否はそちらが行う）。
 * 戻りは検証と起動要求まで（窓の描画は非同期）。
 */
export async function showSurfaceValuesFromPlugin(
  spec: PluginSurfaceValuesSpec,
  producer: PluginSurfaceProducer,
  openViewer3d: (spec: PluginViewer3dSpec) => Promise<PluginViewer3dResult>,
): Promise<PluginSurfaceValuesResult> {
  const v = validateSurfaceValuesSpec(spec);
  if (!v.ok) return { ok: false, error: v.error };
  // 先に 3D 窓の起動要求（シリーズが開いていない・一時・連結ならここで拒否され、ストアには何も入らない）。
  const opened = await openViewer3d({ source: spec.source });
  if (!opened.ok) return { ok: false, error: opened.error ?? "3D 窓を開けませんでした" };
  const entry: PluginSurfaceEntry = {
    key: spec.key,
    seriesUid: spec.source.seriesUid,
    points: v.points,
    triangles: v.triangles,
    values: v.values,
    ...(v.range ? { range: v.range } : {}),
    ...(v.color ? { color: v.color } : {}),
    ...(v.opacity !== undefined ? { opacity: v.opacity } : {}),
    label: spec.label.trim(),
    unit: spec.unit ?? "",
    ...(spec.disclaimer ? { disclaimer: spec.disclaimer } : {}),
    producer: { id: producer.id, name: producer.name, version: producer.version },
    seq: nextPluginSurfaceSeq(),
  };
  putPluginSurface(entry);
  return { ok: true, objectKey: spec.key };
}

/**
 * 自分が出した面を外す（同じ key を出した他のプラグインの面には触れない）。外したら true。
 */
export function removeSurfaceFromPlugin(key: string, producerId: string): boolean {
  const mine = listPluginSurfaces().filter((e) => e.key === key && e.producer.id === producerId && !e.removed);
  for (const e of mine) putPluginSurface({ ...e, removed: true, points: new Float32Array(), triangles: new Uint32Array(), values: "none", seq: nextPluginSurfaceSeq() });
  return mine.length > 0;
}
