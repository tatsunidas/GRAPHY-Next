/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 時相のあるシリーズの塗り ROI の範囲（全時相で共有／時相ごと）。
 *
 * <p>塗りのラベルマップの並び（`representationData.Labelmap.imageIds`）は、**常に表示中の時相の分**にする。
 * 塗り・統計・書き出しなど、並びを読む側はそのままで「表示中の時相の塗り」を扱える。
 * <ul>
 *   <li>共有: ラベルマップは 1 組。時相を切り替えるたびに、参照先の画像を表示中の時相へ付け替える。</li>
 *   <li>時相ごと: 時相ごとに 1 組（開いた時相だけ作る）。時相を切り替えると並びを差し替える。</li>
 * </ul>
 * 範囲の記録が無い塗り（以前の保存・計算で作った塗り）はここで扱わず、作った時相の画像に付いたまま。
 */
import { cache, imageLoader } from "@cornerstonejs/core";
import { segmentation as csSeg } from "@cornerstonejs/tools";
import { dropEdits } from "./editHistory";
import { notifyPhaseView, phaseOfImage, sameStack } from "./phaseStacks";
import { getRoiMaskMeta, setRoiMaskMeta, type MaskPhaseMode } from "./roiMaskStore";
import { hasPlaneMetadata } from "./segMetadata";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyObj = Record<string, any>;

interface State {
  stacks: ReadonlyArray<ReadonlyArray<string>>;
  /** 時相ごとのラベルマップ。共有では全時相で同じ 1 組を指すので、`planes[current]` だけを持つ。 */
  planes: (string[] | undefined)[];
  current: number;
}

const states = new Map<string, State>();

let newPaintMode: MaskPhaseMode = "shared";
/** これから塗りで作る塗り ROI の範囲。 */
export const getNewPaintPhaseMode = (): MaskPhaseMode => newPaintMode;
export function setNewPaintPhaseMode(mode: MaskPhaseMode): void {
  newPaintMode = mode;
  notifyPhaseView();
}

const modeOf = (segId: string): MaskPhaseMode => getRoiMaskMeta(segId)?.phase ?? "shared";

const segmentationOf = (segId: string): AnyObj | undefined =>
  (csSeg.state as AnyObj).getSegmentation?.(segId) as AnyObj | undefined;

const currentPlanes = (segId: string): string[] | undefined =>
  segmentationOf(segId)?.representationData?.Labelmap?.imageIds as string[] | undefined;

/** 時相のある塗りか。表示中の時相（0 始まり）と時相の数。 */
export function phaseInfo(segId: string): { mode: MaskPhaseMode; current: number; count: number } | null {
  const s = states.get(segId);
  return s ? { mode: modeOf(segId), current: s.current, count: s.stacks.length } : null;
}

/** 塗りの時相の範囲（番号は 1 始まり）。時相のないシリーズの塗りは undefined。`sourceId` は塗りの参照元の 1 枚。 */
export function phaseTimeOf(segId: string, sourceId: string | undefined): { scope: "shared" | "each" | "single"; count: number; at: number } | undefined {
  const info = phaseInfo(segId);
  if (info) return { scope: info.mode, count: info.count, at: info.current + 1 };
  const own = phaseOfImage(sourceId);
  return own && { scope: "single", count: own.stacks.length, at: own.t + 1 };
}

export const phaseStacksOfMask = (segId: string): ReadonlyArray<ReadonlyArray<string>> | undefined => states.get(segId)?.stacks;

/** 時相 `t` の並びのラベルマップを持つ塗り（いまの並び）を、時相の範囲を持つ塗りにする。 */
export function adoptPhaseMask(segId: string, stacks: ReadonlyArray<ReadonlyArray<string>>, t: number, mode: MaskPhaseMode): void {
  const ids = currentPlanes(segId);
  if (!ids || stacks.length < 2) return;
  const planes: (string[] | undefined)[] = new Array(stacks.length).fill(undefined);
  planes[t] = ids;
  states.set(segId, { stacks, planes, current: t });
  const meta = getRoiMaskMeta(segId);
  setRoiMaskMeta(segId, {
    phase: mode,
    ...(meta?.scope ? { scope: { ...meta.scope, t: "all" } } : {}),
    ...(meta?.origin ? { origin: { ...meta.origin, t: "all" } } : {}),
  });
}

function createPlanes(sourceIds: ReadonlyArray<string>): string[] {
  return imageLoader.createAndCacheDerivedLabelmapImages([...sourceIds]).map((i) => i.imageId);
}

/** 共有のラベルマップの参照先を、`sourceIds`（いずれかの時相の並び）へ付け替える。 */
function retarget(labelmapIds: ReadonlyArray<string>, sourceIds: ReadonlyArray<string>): void {
  labelmapIds.forEach((id, z) => {
    const img = cache.getImage(id) as AnyObj | undefined;
    if (img) img.referencedImageId = sourceIds[z];
  });
}

/** 時相 `t` のラベルマップ（時相ごとなら、無ければ作る）。 */
export function phasePlanes(segId: string, t: number): string[] | undefined {
  const s = states.get(segId);
  if (!s) return undefined;
  if (modeOf(segId) === "shared") return s.planes[s.current];
  return (s.planes[t] ??= createPlanes(s.stacks[t]));
}

/** 表示を時相 `t` にする。 */
export function setMaskPhase(segId: string, t: number): void {
  const s = states.get(segId);
  const labelmap = segmentationOf(segId)?.representationData?.Labelmap;
  if (!s || !labelmap) return;
  const ids = phasePlanes(segId, t);
  if (!ids) return;
  if (modeOf(segId) === "shared") {
    retarget(ids, s.stacks[t]);
    s.planes = new Array(s.stacks.length).fill(undefined);
    s.planes[t] = ids;
  }
  s.current = t;
  labelmap.imageIds = ids;
}

export async function preparePlaneMetadata(ids: ReadonlyArray<string>): Promise<void> {
  const missing = ids.filter((id) => !hasPlaneMetadata(id));
  await Promise.all(missing.map((id) => imageLoader.loadAndCacheImage(id).catch(() => null)));
}

/** 表示の並びがこれから `imageIds` になる。ラベルマップを作るのに要る幾何を先に読む。 */
export async function preparePhaseMasks(imageIds: ReadonlyArray<string>): Promise<void> {
  for (const s of states.values()) {
    if (s.stacks.some((ids) => sameStack(ids, imageIds))) return preparePlaneMetadata(imageIds);
  }
}

/** 表示の並びが `imageIds` になった。その時相を持つ塗りの並びをそろえる。 */
export function showPhaseMasks(imageIds: ReadonlyArray<string>): void {
  let changed = false;
  for (const [segId, s] of states) {
    if (!segmentationOf(segId)) continue;
    const t = s.stacks.findIndex((ids) => sameStack(ids, imageIds));
    if (t < 0) continue;
    changed ||= t !== s.current;
    setMaskPhase(segId, t);
  }
  if (changed) notifyPhaseView();
}

export interface PhasePlanes {
  t: number;
  labelmapIds: string[];
  sourceIds: ReadonlyArray<string>;
}

/**
 * 塗りが実際に持っているラベルマップ（保存・番号の削除用）。共有は 1 組で、参照先は時相 1 の画像にする
 * （表示中の時相で保存の中身が変わらないように）。時相の範囲を持たない塗りは null。
 */
export function phasePlaneSets(segId: string): PhasePlanes[] | null {
  const s = states.get(segId);
  if (!s) return null;
  if (modeOf(segId) === "shared") return [{ t: 0, labelmapIds: s.planes[s.current]!, sourceIds: s.stacks[0] }];
  return s.planes.flatMap((ids, t) => (ids ? [{ t, labelmapIds: ids, sourceIds: s.stacks[t] }] : []));
}

/**
 * ライブラリが持つ「参照元の画像 → ラベルマップ」の対応を捨てて、出しているタイルの分を作り直す。
 * この対応は足されるだけで消えないため、共有のときに各時相の画像に付いた 1 組が残ると、分けたあとの塗りがそこへ書かれる。
 */
function resetPlaneMapping(segId: string): void {
  const manager = (csSeg as AnyObj).defaultSegmentationStateManager as AnyObj | undefined;
  if (!manager) return;
  manager._stackLabelmapImageIdReferenceMap.delete(segId);
  const byImage = manager._labelmapImageIdReferenceMap as Map<string, string[]>;
  for (const key of [...byImage.keys()]) if (key.startsWith(`${segId}-`)) byImage.delete(key);
  for (const viewportId of ((csSeg.state as AnyObj).getViewportIdsWithSegmentation?.(segId) ?? []) as string[]) {
    manager.updateLabelmapSegmentationImageReferences(viewportId, segId);
  }
}

/**
 * 共有の塗りを時相ごとに分ける（いまの形を全時相へ写す）。メモリに載らなければ何も変えずに "tooLarge"。
 */
export async function splitPhaseMask(segId: string): Promise<"ok" | "tooLarge" | "noop"> {
  const s = states.get(segId);
  if (!s || modeOf(segId) !== "shared") return "noop";
  for (const ids of s.stacks) await preparePlaneMetadata(ids);
  const base = s.planes[s.current];
  if (!base) return "noop";
  const bytes = base.reduce((n, id) => n + ((cache.getImage(id) as AnyObj | undefined)?.sizeInBytes ?? 0), 0) * (s.stacks.length - 1);
  if (!cache.isCacheable(bytes)) return "tooLarge";
  const planes = s.stacks.map((sourceIds, t) => {
    if (t === s.current) return base;
    const ids = createPlanes(sourceIds);
    ids.forEach((id, z) => {
      const from = (cache.getImage(base[z]) as AnyObj).voxelManager;
      const to = (cache.getImage(id) as AnyObj).voxelManager;
      const data = from.getScalarData() as ArrayLike<number>;
      for (let i = 0; i < data.length; i++) if (data[i]) to.setAtIndex(i, data[i]);
    });
    return ids;
  });
  s.planes = planes;
  resetPlaneMapping(segId);
  // 分ける前の塗りの取り消しは、分けた後の 1 つの時相だけを戻すことになるので捨てる
  dropEdits((e) => e.targetId === segId);
  setRoiMaskMeta(segId, { phase: "each" });
  notifyPhaseView();
  return "ok";
}

/** テスト用: 状態を捨てる。 */
export function resetMaskPhases(): void {
  states.clear();
  newPaintMode = "shared";
}
