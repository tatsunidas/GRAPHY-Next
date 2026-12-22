/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 3D シーンオブジェクト（メッシュ / 3D ROI）の**メタデータ store**（`fw/3d-viewer-design.md` §8.6）。
 *
 * 旧 GRAPHY `SceneObjectTableModel` に対応。ここには UI 再描画に必要な軽量メタ（名前・色・透明度・可視・計測サマリ）
 * のみを保持する。重い vtk データ（`vtkPolyData` / `LabelVolume` / `vtkActor`）は `scene3d.ts`（コントローラ）が
 * 非リアクティブな Map で管理し、レンダラのライフサイクルに紐付ける（React 再描画で巨大配列をコピーしない）。
 */
import { useSyncExternalStore } from "react";

/** "lines" はプラグインが渡した線の束（面を持たない。表面だけの機能の対象外）。 */
export type SceneObjKind = "mesh" | "roi" | "centerline" | "lines";

/**
 * 表示モード（旧 GRAPHY `OrthoRoiMode` の Float/Embedded に対応）。
 * - `float`: ソース（ボリューム）がクリップされても**自分はカットされない**（浮き立たせ）。
 * - `embedded`: ボリュームのクリップ箱と**一緒にカットされる**（埋め込み）。
 */
export type SceneDisplayMode = "float" | "embedded";
/** 物体の描き方（見た目だけの属性。座標・計測・ピッキングは変えない）。 */
export type SceneRepresentation = "surface" | "wireframe" | "points";

/** 取り込み元（2D ビューアの ROI / サーバの SEG・RTSTRUCT）への参照。重複取り込みの判定に使う。 */
export interface SceneObjectSource {
  seriesUid?: string;
  c?: number | "all";
  t?: number | "all";
  segmentationId?: string;
  segmentIndex?: number;
  sphereId?: string;
  /** 形の ROI（annotation）から取り込んだとき。 */
  annotationUid?: string;
  origin: "2d" | "server" | "threshold" | "quality";
  /** origin が "threshold"（しきい値で作った面）のときの作成条件。 */
  threshold?: { value: number; unit: string; smoothIterations: number; largestOnly: boolean; resolution?: number };
}

/** 同じ元かを比べるキー。`maskBridgeCore.announceKey` と同じ規則（2D 由来のみ。server は null）。 */
export function sceneSourceKey(s: SceneObjectSource | undefined): string | null {
  if (!s || s.origin !== "2d") return null;
  if (s.sphereId) return `sphere:${s.sphereId}`;
  if (s.annotationUid) return `shape:${s.annotationUid}`;
  if (s.segmentationId != null && s.segmentIndex != null) return `painted:${s.segmentationId}#${s.segmentIndex}`;
  return null;
}

/** 表面の値の色分けの状態。範囲の下端が赤・上端が青（`vesselColorMap`）。 */
export interface SurfaceValuesState {
  /** 値の単位（凡例に出す。校正済みなら SUV など）。 */
  unit: string;
  range: [number, number];
  /** true なら範囲は標本の有限値の最小〜最大（再標本化のたびに取り直す）。 */
  auto: boolean;
  /** 頂点数と、そのうち値が取れた（有限の）数。差は「値なし」（グレー）。 */
  count: number;
  finiteCount: number;
  /** 値の出どころ。省略は "image"（表示中の画像）。"plugin" は物体が持つ頂点ごとの値（`SceneObject.pluginValues`）。 */
  source?: "image" | "plugin";
}

/** プラグインが頂点ごとの値を渡した物体の付帯情報（出自と注記はプラグインのものを、本体は書き換えずに出す）。 */
export interface PluginValuesInfo {
  label: string;
  unit: string;
  producer: { id: string; name: string; version: string };
  disclaimer?: string;
  /** プラグインが指定した範囲（無ければ自動）。 */
  range?: [number, number];
  /** 呼び出しの key（同じ key は置き換え）。 */
  key: string;
}

/** プラグインが渡した線の束の付帯情報（出自と注記はプラグインのものを、本体は書き換えずに出す）。 */
export interface PluginLinesInfo {
  label: string;
  producer: { id: string; name: string; version: string };
  disclaimer?: string;
  /** 呼び出しの key（同じ key は置き換え）。 */
  key: string;
  lineCount: number;
  pointCount: number;
  /** 色の決め方（"direction" は本体が線の向きから計算した）。 */
  colorSource: "direction" | "plugin";
}

/** シーンオブジェクトのメタデータ（描画データは持たない）。 */
export interface SceneObject {
  id: string;
  kind: SceneObjKind;
  name: string;
  /** RGB 0..1。 */
  color: [number, number, number];
  /** 0..1。 */
  opacity: number;
  visible: boolean;
  selected?: boolean;
  /** ボリュームのクリップ箱と一緒にカットされるか（埋め込み）/されないか（浮き立たせ）。既定 float。 */
  displayMode: SceneDisplayMode;
  /** 面・線（辺だけ）・点。既定 surface。 */
  representation: SceneRepresentation;
  /** 取り込み元（2D の ROI 等）。メッシュ単体などは持たない。 */
  source?: SceneObjectSource;
  /** 表面に画像の値を色で貼っているとき（無ければ単色）。値の配列は持たない（表示用の色は scene3d 側）。 */
  surfaceValues?: SurfaceValuesState;
  /** プラグインが頂点ごとの値を渡した物体のとき。 */
  pluginValues?: PluginValuesInfo;
  /** プラグインが渡した線の束のとき（kind: "lines"）。 */
  pluginLines?: PluginLinesInfo;
  // ── 計測サマリ（患者 LPS mm）──
  volumeMm3?: number;
  /** 表示をなめらかにするか（ROI のみ。体積は平滑化前の形で求める）。既定 false（階段状）。 */
  smooth?: boolean;
  volumeMl?: number;
  surfaceAreaMm2?: number;
  /** 主径 [long, mid, short] mm。 */
  diameters?: [number, number, number];
  /** ROI: 前景ボクセル数。 */
  voxels?: number;
  /** ROI: 体積の奥行きの出どころ。"thickness" は推定。 */
  volumeDepthSource?: "ipp" | "sbs" | "thickness" | "unknown";
  numTriangles?: number;
  /** 中心線: 全長 mm。 */
  lengthMm?: number;
  /** 予備（未使用）。 */
  lengthMl?: number;
}

let objects: SceneObject[] = [];
const listeners = new Set<() => void>();
let seq = 0;

function notify(): void {
  // useSyncExternalStore 用に配列参照を差し替える。
  objects = objects.slice();
  for (const l of [...listeners]) {
    try {
      l();
    } catch {
      /* ignore */
    }
  }
}

export function nextSceneId(prefix: string): string {
  return `${prefix}-${++seq}`;
}

export function getSceneObjects(): SceneObject[] {
  return objects;
}

export function getSceneObject(id: string): SceneObject | undefined {
  return objects.find((o) => o.id === id);
}

export function addSceneObject(obj: SceneObject): void {
  objects = [...objects, obj];
  notify();
}

export function updateSceneObject(id: string, patch: Partial<SceneObject>): void {
  let changed = false;
  objects = objects.map((o) => {
    if (o.id !== id) return o;
    changed = true;
    return { ...o, ...patch };
  });
  if (changed) notify();
}

export function removeSceneObject(id: string): void {
  const next = objects.filter((o) => o.id !== id);
  if (next.length !== objects.length) {
    objects = next;
    notify();
  }
}

/** 単一選択（selected を排他更新）。 */
export function selectSceneObject(id: string | null): void {
  objects = objects.map((o) => ({ ...o, selected: o.id === id }));
  notify();
}

export function clearSceneObjects(): void {
  if (!objects.length) return;
  objects = [];
  notify();
}

/** シーンオブジェクトの変化を購読する（React の外から使う）。戻り値で解除。 */
export function subscribeSceneObjects(l: () => void): () => void {
  return subscribe(l);
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

/** React フック: シーンオブジェクト一覧を購読。 */
export function useSceneObjects(): SceneObject[] {
  return useSyncExternalStore(subscribe, getSceneObjects, getSceneObjects);
}

// ── ROI の色で体積を塗る（シネマティックモード）────────────────────────────
/** どの ROI でもない所の扱い。keep=元の色と不透明度のまま、hide=消す。 */
export type LabelOutside = "keep" | "hide";
export interface LabelColoring {
  enabled: boolean;
  outside: LabelOutside;
}

let labelColoring: LabelColoring = { enabled: false, outside: "keep" };
const labelColoringListeners = new Set<() => void>();

export function getLabelColoring(): LabelColoring {
  return labelColoring;
}

/** 表示だけの切替（保存しない・undo に積まない）。 */
export function setLabelColoring(patch: Partial<LabelColoring>): void {
  const next = { ...labelColoring, ...patch };
  if (next.enabled === labelColoring.enabled && next.outside === labelColoring.outside) return;
  labelColoring = next;
  for (const l of [...labelColoringListeners]) l();
}

export function subscribeLabelColoring(l: () => void): () => void {
  labelColoringListeners.add(l);
  return () => {
    labelColoringListeners.delete(l);
  };
}

export function useLabelColoring(): LabelColoring {
  return useSyncExternalStore(subscribeLabelColoring, getLabelColoring, getLabelColoring);
}

/** シネマティックの側から見た、ROI の色で塗る状態（画面の案内に出す）。idle=シネマティックが動いていない。 */
export type LabelColoringStatus =
  | { state: "idle" | "off" | "empty" }
  /** scan=ROI の前景を数え中、compose=ROI の番号を合成中（done / total 件）、upload=GPU へ転送中。 */
  | { state: "preparing"; phase?: "scan" | "compose" | "upload"; done?: number; total?: number }
  | { state: "ok"; count: number; bytes: number }
  | { state: "oom"; bytes: number }
  | { state: "too-many"; count: number };

let labelStatus: LabelColoringStatus = { state: "idle" };
const labelStatusListeners = new Set<() => void>();

export function getLabelColoringStatus(): LabelColoringStatus {
  return labelStatus;
}

export function setLabelColoringStatus(next: LabelColoringStatus): void {
  if (JSON.stringify(next) === JSON.stringify(labelStatus)) return;
  labelStatus = next;
  for (const l of [...labelStatusListeners]) l();
}

export function subscribeLabelColoringStatus(l: () => void): () => void {
  labelStatusListeners.add(l);
  return () => {
    labelStatusListeners.delete(l);
  };
}

export function useLabelColoringStatus(): LabelColoringStatus {
  return useSyncExternalStore(subscribeLabelColoringStatus, getLabelColoringStatus, getLabelColoringStatus);
}

