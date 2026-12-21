/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * host.showLines: プラグインが、線の束（線維の追跡結果など）を 3D 窓へ出す。
 *
 * <p>検証（理由つきで拒否・黙って捨てない）→ 3D 窓を開く → 窓間ストアへ登録、までを受け持つ。
 * 出自（プラグイン id・名前・版）は host が入れる（spec に何が書かれていても使わない）。
 */
import type { PluginLinesEntry } from "../viewer3d/pluginLinesStore";
import { nextPluginLinesSeq, putPluginLines } from "../viewer3d/pluginLinesStore";
import type { PluginSeriesRef } from "./pluginTypes";
import type { PluginViewer3dResult, PluginViewer3dSpec } from "./pluginViewer3dApi";

/** {@link Viewer2DPluginHost.showLines} の引数。患者座標は LPS・mm。 */
export interface PluginLinesSpec {
  /** 3D 窓のボリュームになるシリーズ（開いているタイルのもの。c・t で 1 本を指す）。 */
  source: PluginSeriesRef;
  /** 同じ key は置き換える。 */
  key: string;
  /** 3D 窓の物体の名前。 */
  label: string;
  /** 結果の注記（研究用・参考値など）。本体は要約も書き換えもせず、そのまま物体の詳細に出す。 */
  disclaimer?: string;
  lines: {
    /** 全部の線の点を続けて並べた x,y,z（LPS mm）。点数は長さ÷3。 */
    points: ArrayLike<number>;
    /** 線 l の点は [offsets[l], offsets[l+1])。長さは本数 + 1、先頭は 0、末尾は点数。各線は 2 点以上。 */
    offsets: ArrayLike<number>;
  };
  /** "direction" は線の向きで色を付ける（左右＝赤・前後＝緑・頭足＝青。本体が計算）。配列は点ごとの RGB（0〜255 の整数、長さ = 点数 × 3）。 */
  colors: "direction" | ArrayLike<number>;
  /** 線を初めて足したときに 3D 窓を切り替える表示。"ortho"（3 断面と重ねる。既定）か "objects"（物体だけ）。置き換えでは変えない。 */
  view?: "ortho" | "objects";
}

export interface PluginLinesResult {
  ok: boolean;
  error?: string;
  /** 受理したときの key（検証と起動要求まで。窓の描画は非同期）。 */
  objectKey?: string;
  /** 受理した線の本数と点数。 */
  lineCount?: number;
  pointCount?: number;
}

export const MAX_LINE_POINTS = 2_000_000;
export const MAX_LINES = 200_000;
const MAX_TEXT = 200;
const MAX_DISCLAIMER = 2000;

type Numeric = ArrayLike<number>;

export type ValidatedLines =
  | { ok: true; points: Float32Array; offsets: Uint32Array; colors: Uint8Array; colorSource: "direction" | "plugin"; view: "ortho" | "objects" }
  | { ok: false; error: string };

function isNumeric(a: unknown): a is Numeric {
  return Array.isArray(a) || ArrayBuffer.isView(a);
}

/**
 * 線の向きの色。点ごとに、前後の点を結ぶ向き（端は片側）の成分の絶対値を RGB にする（x＝左右＝赤、y＝前後＝緑、z＝頭足＝青）。
 * 向きの符号は色に効かない（線をどちらからたどっても同じ色）。前後の点が同じ位置なら灰色。
 */
export function directionColors(points: Float32Array, offsets: Uint32Array): Uint8Array {
  const out = new Uint8Array(points.length);
  for (let l = 0; l + 1 < offsets.length; l++) {
    const a = offsets[l];
    const b = offsets[l + 1];
    for (let i = a; i < b; i++) {
      const p = Math.max(a, i - 1) * 3;
      const n = Math.min(b - 1, i + 1) * 3;
      const dx = Math.abs(points[n] - points[p]);
      const dy = Math.abs(points[n + 1] - points[p + 1]);
      const dz = Math.abs(points[n + 2] - points[p + 2]);
      const len = Math.hypot(dx, dy, dz);
      const o = i * 3;
      if (len > 0) {
        out[o] = Math.round((dx / len) * 255);
        out[o + 1] = Math.round((dy / len) * 255);
        out[o + 2] = Math.round((dz / len) * 255);
      } else {
        out[o] = out[o + 1] = out[o + 2] = 128;
      }
    }
  }
  return out;
}

/** 起動の前に弾けるものを弾く（何も書かない）。純関数。入力は内部で型付き配列へ写して持つ（呼び出し元の配列は参照しない）。 */
export function validateLinesSpec(spec: PluginLinesSpec): ValidatedLines {
  if (!spec || typeof spec !== "object") return { ok: false, error: "spec が必要です" };
  if (typeof spec.key !== "string" || !spec.key || spec.key.length > MAX_TEXT) return { ok: false, error: `key は 1〜${MAX_TEXT} 文字の文字列です` };
  if (typeof spec.label !== "string" || !spec.label.trim() || spec.label.length > MAX_TEXT) return { ok: false, error: `label は 1〜${MAX_TEXT} 文字の文字列です` };
  if (spec.disclaimer !== undefined && (typeof spec.disclaimer !== "string" || spec.disclaimer.length > MAX_DISCLAIMER)) {
    return { ok: false, error: `disclaimer は ${MAX_DISCLAIMER} 文字以内の文字列です` };
  }
  if (spec.view !== undefined && spec.view !== "ortho" && spec.view !== "objects") return { ok: false, error: 'view は "ortho" か "objects" です' };
  const lines = spec.lines;
  if (!lines || !isNumeric(lines.points) || !isNumeric(lines.offsets)) return { ok: false, error: "lines.points と lines.offsets が必要です（配列か型付き配列）" };
  const pl = lines.points.length;
  if (pl === 0 || pl % 3 !== 0) return { ok: false, error: "lines.points は x,y,z の並び（長さが 3 の倍数・空でない）です" };
  const np = pl / 3;
  if (np > MAX_LINE_POINTS) return { ok: false, error: `点が多すぎます（${np}。上限 ${MAX_LINE_POINTS}）` };
  const ol = lines.offsets.length;
  if (ol < 2) return { ok: false, error: "lines.offsets は本数 + 1 個（2 個以上）です" };
  if (ol - 1 > MAX_LINES) return { ok: false, error: `線が多すぎます（${ol - 1}。上限 ${MAX_LINES}）` };

  const offsets = new Uint32Array(ol);
  for (let i = 0; i < ol; i++) {
    const v = Number(lines.offsets[i]);
    if (!Number.isInteger(v) || v < 0 || v > np) return { ok: false, error: `lines.offsets[${i}] が点の番号の範囲（0〜${np}）の整数ではありません` };
    offsets[i] = v;
  }
  if (offsets[0] !== 0) return { ok: false, error: "lines.offsets の先頭は 0 です" };
  if (offsets[ol - 1] !== np) return { ok: false, error: `lines.offsets の末尾（${offsets[ol - 1]}）が点数（${np}）と一致しません` };
  for (let l = 0; l + 1 < ol; l++) {
    if (offsets[l + 1] < offsets[l] + 2) return { ok: false, error: `線 ${l} の点が 2 点未満です（offsets は増える順で、各線は 2 点以上）` };
  }

  const points = new Float32Array(pl);
  for (let i = 0; i < pl; i++) {
    const v = Number(lines.points[i]);
    if (!Number.isFinite(v)) return { ok: false, error: `lines.points[${i}] が有限の数ではありません` };
    points[i] = v;
  }

  const view = spec.view ?? "ortho";
  if (spec.colors === "direction") {
    return { ok: true, points, offsets, colors: directionColors(points, offsets), colorSource: "direction", view };
  }
  if (!isNumeric(spec.colors)) return { ok: false, error: 'colors は "direction"、または点ごとの RGB（0〜255）の並びです' };
  if (spec.colors.length !== pl) return { ok: false, error: `colors の数（${spec.colors.length}）が点数 × 3（${pl}）と一致しません` };
  const colors = new Uint8Array(pl);
  for (let i = 0; i < pl; i++) {
    const v = spec.colors[i];
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 255) return { ok: false, error: `colors[${i}] が 0〜255 の整数ではありません` };
    colors[i] = v;
  }
  return { ok: true, points, offsets, colors, colorSource: "plugin", view };
}

export type PluginLinesProducer = { id: string; name: string; version: string };

/**
 * 検証 → 3D 窓を開く → 窓間ストアへ登録。`openViewer3d` は同じ host の `openViewer3d`（シリーズの解決・一時／連結の拒否はそちらが行う）。
 * 戻りは検証と起動要求まで（窓の描画は非同期）。
 */
export async function showLinesFromPlugin(
  spec: PluginLinesSpec,
  producer: PluginLinesProducer,
  openViewer3d: (spec: PluginViewer3dSpec) => Promise<PluginViewer3dResult>,
): Promise<PluginLinesResult> {
  const v = validateLinesSpec(spec);
  if (!v.ok) return { ok: false, error: v.error };
  // 先に 3D 窓の起動要求（シリーズが開いていない・一時・連結ならここで拒否され、ストアには何も入らない）。
  const opened = await openViewer3d({ source: spec.source });
  if (!opened.ok) return { ok: false, error: opened.error ?? "3D 窓を開けませんでした" };
  const entry: PluginLinesEntry = {
    key: spec.key,
    seriesUid: spec.source.seriesUid,
    points: v.points,
    offsets: v.offsets,
    colors: v.colors,
    colorSource: v.colorSource,
    view: v.view,
    label: spec.label.trim(),
    ...(spec.disclaimer ? { disclaimer: spec.disclaimer } : {}),
    producer: { id: producer.id, name: producer.name, version: producer.version },
    seq: nextPluginLinesSeq(),
  };
  putPluginLines(entry);
  return { ok: true, objectKey: spec.key, lineCount: v.offsets.length - 1, pointCount: v.points.length / 3 };
}
