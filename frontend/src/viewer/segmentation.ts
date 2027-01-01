/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * セグメンテーション（Mask=labelmap）基盤。
 *
 * ROI ブラシ/ワンド等の編集対象となる stack labelmap を、各 base ビューポートの現在 Z スタックに
 * 対応して生成・登録する。ランタイムは Cornerstone labelmap（Uint8, segment index）。保存/管理は
 * GRAPHY 同様バイナリ（DICOM SEG BINARY と対称、別途実装）。
 *
 * D2（モードレス化）: どのマスク/segment に塗るかは **アクティブ編集対象**（`roiMaskStore` の SegEditTarget）で決まる。
 * D3（多セグメント）: 1 マスク（labelmap）に複数 segment index を持てる。
 * D1（軽量ルート）: 3D ツールはライブラリが on-demand で volume 化して動く（VolumeViewport 不要）。
 *
 * 設計: `fw/roi-mask-model.md` / `fw/segmentation-tools-design.md`。
 */
import { dropEdits } from "./editHistory";
import { prepareMaskDelete } from "./deleteUndo";
import { cache, imageLoader } from "@cornerstonejs/core";
import { segmentation as csSeg, Enums as csToolsEnums } from "@cornerstonejs/tools";
import { scopeBaseOf } from "./phaseRoi";
import { notifyPhaseView, sameStack } from "./phaseStacks";
import { adoptPhaseMask, getNewPaintPhaseMode, phaseInfo, phasePlaneSets, showPhaseMasks } from "./maskPhases";
import { getViewerContext } from "./viewerContext";
import {
  setRoiMaskMeta,
  getSegEditTarget,
  setActiveSegmentationId,
  isEditOff,
  setEditOff,
  setActiveSegmentIndexStore,
  getMaskSegments,
  getRoiMaskMeta,
  deleteRoiMaskMeta,
} from "./roiMaskStore";
import { hasPlaneMetadata } from "./segMetadata";
import { nextDefaultRoiNumber } from "./roiRows";
import { tOutsideReact } from "../i18n/i18n";
import { isEditAllowedOnViewport } from "./editTargetGate";
import { getRoiDefaultName } from "./roiDefaultName";

const LABELMAP = csToolsEnums.SegmentationRepresentations.Labelmap;

interface StackEntry {
  stackKey: string;
  segIds: string[]; // この viewport+stack に登録済みのマスク（作成順）
}

const byViewport = new Map<string, StackEntry>();
let seq = 0;

/** 直近でセグメンテーション操作/フォーカスしたビューポート（パネルの「＋新規 ROI（塗り）」用）。 */
let lastSegViewport: { viewportId: string; imageIds: string[] } | null = null;
export function getLastSegViewport(): { viewportId: string; imageIds: string[] } | null {
  return lastSegViewport;
}
/** フォーカス中タイルを記録（base ビューポートの pointerdown で呼ぶ）。新規マスクの対象になる。 */
export function noteSegViewport(viewportId: string, imageIds: string[]): void {
  if (imageIds.length) lastSegViewport = { viewportId, imageIds };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const segState = csSeg.state as any;

function segExists(segmentationId: string): boolean {
  try {
    return !!segState.getSegmentation?.(segmentationId);
  } catch {
    return false;
  }
}

function viewportIdsOf(segmentationId: string): string[] {
  try {
    return (segState.getViewportIdsWithSegmentation?.(segmentationId) as string[] | undefined) ?? [];
  } catch {
    return [];
  }
}

/**
 * ○（編集対象）のマスクを載せているタイル。○が無い・マスクが消えている場合は null。
 * 作りたてで `getViewportIdsWithSegmentation` がまだ空でも、`byViewport`（作成時に登録）で拾う。
 */
function editTargetViewportIds(): string[] | null {
  const target = getSegEditTarget();
  if (!target.segmentationId || !segExists(target.segmentationId)) return null;
  const ids = new Set(viewportIdsOf(target.segmentationId));
  for (const [vp, entry] of byViewport) if (entry.segIds.includes(target.segmentationId)) ids.add(vp);
  return [...ids];
}

/** マスクを載せているタイル（最後に触ったタイルがあれば先頭）。 */
export function viewportIdsOfMask(segmentationId: string): string[] {
  const ids = new Set(viewportIdsOf(segmentationId));
  for (const [vp, entry] of byViewport) if (entry.segIds.includes(segmentationId)) ids.add(vp);
  const last = lastSegViewport?.viewportId;
  return [...ids].sort((a, b) => (a === last ? -1 : b === last ? 1 : 0));
}

/** このタイルで塗り系ツールを使ってよいか（○がこのタイルにある・または○が無い）。 */
export function isEditTargetOnViewport(viewportId: string): boolean {
  return isEditAllowedOnViewport(editTargetViewportIds(), viewportId);
}

/** アクティブ segment index を Cornerstone とストア双方へ設定。 */
function applyActiveSegmentIndex(segmentationId: string, index: number): void {
  try {
    csSeg.segmentIndex.setActiveSegmentIndex(segmentationId, index);
  } catch {
    /* ignore */
  }
  setActiveSegmentIndexStore(index);
}

/**
 * 指定マスクをアクティブ（編集対象）にする。CS の active segmentation ＋ストアを同期。
 * `viewportId` を渡すと、作りたてで `getViewportIdsWithSegmentation` がまだ空を返す場合でも
 * その既知ビューポートに確実に active segmentation を設定する（＋新規 ROI 直後の塗り先ズレ防止）。
 */
export function activateMask(segmentationId: string, segmentIndex?: number, viewportId?: string): void {
  const vps = new Set(viewportIdsOf(segmentationId));
  if (viewportId) vps.add(viewportId);
  for (const vp of vps) {
    try {
      csSeg.activeSegmentation.setActiveSegmentation(vp, segmentationId);
    } catch {
      /* ignore */
    }
  }
  setActiveSegmentationId(segmentationId);
  const idx = segmentIndex ?? getMaskSegments(segmentationId)[0] ?? 1;
  applyActiveSegmentIndex(segmentationId, idx);
}

/**
 * 現在 Z スタックに対応する新規 labelmap マスクを生成・登録し、segmentationId を返す（画素プリロード不要）。
 * 呼ぶ前に {@link loadMissingPlanes} で幾何を揃えておく。
 */
function createStackSeg(viewportId: string, sourceImageIds: string[], stackKey: string): string {
  const segmentationId = `graphy-seg-${viewportId}-${stackKey.length}-${seq++}`;
  const labelmaps = imageLoader.createAndCacheDerivedLabelmapImages(sourceImageIds);
  const labelmapImageIds = labelmaps.map((i) => i.imageId);
  csSeg.addSegmentations([
    { segmentationId, representation: { type: LABELMAP, data: { imageIds: labelmapImageIds } } },
  ]);
  csSeg.addLabelmapRepresentationToViewport(viewportId, [{ segmentationId, type: LABELMAP }]);
  // 患者・シリーズ・C/T を紐付け（z="all"＝3D ボリュームマスク）。segment #1 を既定。
  const ctx = getViewerContext(viewportId);
  // 内部 ID ではなく読みやすい既定名（"ROI 1" …）を付ける。
  const existing = (
    ((csSeg.state as unknown as { getSegmentations?: () => { segmentationId: string }[] }).getSegmentations?.() ?? [])
  ).map((s) => getRoiMaskMeta(s.segmentationId)?.label);
  // 設定の既定名があればそれ（連番なし＝複数のスライスに描いた輪郭が同名になる）。空なら従来どおり「ROI n」。
  const defaultName = getRoiDefaultName() || tOutsideReact("roi.defaultName", { n: nextDefaultRoiNumber(existing) });
  const meta: Parameters<typeof setRoiMaskMeta>[1] = { segments: [1], label: defaultName, segmentLabels: { "1": defaultName } };
  if (ctx) {
    const sc = { ...scopeBaseOf(ctx), z: "all" as const, c: ctx.c };
    Object.assign(meta, { patientKey: ctx.patientKey, seriesLabel: ctx.seriesLabel, scope: sc, origin: sc });
  }
  setRoiMaskMeta(segmentationId, meta);
  const stacks = ctx?.phaseStacks;
  if (stacks && sameStack(stacks[ctx.t] ?? [], sourceImageIds)) {
    adoptPhaseMask(segmentationId, stacks, ctx.t, getNewPaintPhaseMode());
    notifyPhaseView();
  }
  const entry = byViewport.get(viewportId);
  if (entry && entry.stackKey === stackKey) entry.segIds.push(segmentationId);
  else byViewport.set(viewportId, { stackKey, segIds: [segmentationId] });
  return segmentationId;
}

/** 表示中のスタックが変わっていたら、前のスタックの representation を外す。 */
function syncStack(viewportId: string, sourceImageIds: string[]): string {
  const stackKey = sourceImageIds.join("|");
  lastSegViewport = { viewportId, imageIds: sourceImageIds };
  const existing = byViewport.get(viewportId);
  if (existing && existing.stackKey !== stackKey) {
    // スタックが変わった: 旧 representation を外す。segIds はリセット（別スタックの labelmap は非対応）。
    try {
      csSeg.removeSegmentationRepresentations(viewportId, {});
    } catch {
      /* ignore */
    }
    byViewport.delete(viewportId);
  }
  return stackKey;
}

/**
 * いまの編集対象がこの viewport に属するか（representation を持つ or byViewport 登録済み）。
 * byViewport 管理下に限定しない（Split/ブール演算/ROI→Mask の結果マスクは createResultSeg 経由で
 * byViewport 未登録だが、パネルの筆で対象にされる）。
 */
function targetOnViewport(viewportId: string): string | null {
  const id = getSegEditTarget().segmentationId;
  if (!id || !segExists(id)) return null;
  return viewportIdsOf(id).includes(viewportId) || byViewport.get(viewportId)?.segIds.includes(id) ? id : null;
}

/** このスタックで塗り始められる状態にする。塗り先があればアクティブ化して返し、無ければ null（作らない）。 */
export function activatePaintTarget(viewportId: string, sourceImageIds: string[]): string | null {
  if (!sourceImageIds.length) return null;
  syncStack(viewportId, sourceImageIds);
  if (isEditOff()) return null;
  const target = targetOnViewport(viewportId);
  if (target) {
    activateMask(target, getSegEditTarget().segmentIndex, viewportId);
    return target;
  }
  const reuse = byViewport.get(viewportId)?.segIds.find((id) => segExists(id));
  if (reuse) activateMask(reuse, undefined, viewportId);
  return reuse ?? null;
}

/**
 * 塗る直前に呼ぶ。塗り先があればそれを、無い（編集モードを切っている・まだ 1 つも無い）なら
 * 新しい塗り ROI を作ってアクティブ化する。同期（描き始めの mousedown の中で使う）。
 */
export function ensurePaintTarget(viewportId: string, sourceImageIds: string[]): { id: string; created: boolean } | null {
  const found = activatePaintTarget(viewportId, sourceImageIds);
  if (found) return { id: found, created: false };
  if (!sourceImageIds.length) return null;
  try {
    const created = createStackSeg(viewportId, sourceImageIds, sourceImageIds.join("|"));
    setEditOff(false);
    activateMask(created, 1, viewportId);
    return { id: created, created: true };
  } catch (e) {
    console.warn("[segmentation] ensurePaintTarget failed", e);
    return null;
  }
}

/**
 * 派生 labelmap は各スライスの `imagePlaneModule`（rows/cols）だけを要し、**source 画素は不要**。
 * 幾何が未登録の imageId（レイアウト未取得の非空間シリーズ等）だけを遅延ロードして補う。
 */
export async function loadMissingPlanes(sourceImageIds: string[]): Promise<void> {
  const missing = sourceImageIds.filter((id) => !hasPlaneMetadata(id));
  if (missing.length) await Promise.all(missing.map((id) => imageLoader.loadAndCacheImage(id).catch(() => null)));
}

/**
 * 塗りツールを選んだときに呼ぶ（ROI は作らない）。
 * `keepTarget`: 編集対象が別のタイルに有効にあるときは、このタイルのマスクを表示上アクティブにするだけで、
 * 全体の編集対象は動かさない。
 */
export async function prepareStackSegmentation(
  viewportId: string,
  sourceImageIds: string[],
  opts: { keepTarget?: boolean } = {},
): Promise<void> {
  if (!sourceImageIds.length) return;
  await loadMissingPlanes(sourceImageIds);
  syncStack(viewportId, sourceImageIds);
  const elsewhere = editTargetViewportIds();
  if (opts.keepTarget && elsewhere && elsewhere.length > 0 && !elsewhere.includes(viewportId)) {
    const own = byViewport.get(viewportId)?.segIds.find((id) => segExists(id));
    if (own) {
      try {
        csSeg.activeSegmentation.setActiveSegmentation(viewportId, own);
      } catch {
        /* ignore */
      }
    }
    return;
  }
  activatePaintTarget(viewportId, sourceImageIds);
}

/**
 * スタックを差し替えた後に、そのスタックの画像を元にした塗りを付け直す（差し替えで全部外れるため）。
 */
export function reattachStackSegmentations(viewportId: string, sourceImageIds: string[]): void {
  if (!sourceImageIds.length) return;
  const stackKey = syncStack(viewportId, sourceImageIds);
  showPhaseMasks(sourceImageIds);
  const stack = new Set(sourceImageIds);
  const all = ((segState.getSegmentations?.() ?? []) as { segmentationId: string }[]).map((s) => s.segmentationId);
  for (const segmentationId of all) {
    let labelmaps: string[] = [];
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      labelmaps = ((csSeg as any).getLabelmapImageIds(segmentationId) as string[] | undefined) ?? [];
    } catch {
      continue;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if (!labelmaps.length || !labelmaps.every((id) => stack.has((cache.getImage(id) as any)?.referencedImageId))) continue;
    try {
      csSeg.addLabelmapRepresentationToViewport(viewportId, [{ segmentationId, type: LABELMAP }]);
    } catch {
      continue;
    }
    restoreHidden(viewportId, segmentationId);
    // ブラシで作ったものは、このタイルの塗り先の候補に戻す。
    if (!segmentationId.startsWith("graphy-seg-")) continue;
    const entry = byViewport.get(viewportId);
    if (entry) entry.segIds.push(segmentationId);
    else byViewport.set(viewportId, { stackKey, segIds: [segmentationId] });
  }
  activatePaintTarget(viewportId, sourceImageIds);
}

/** 時相を切り替える前に消していた番号（表示を付け直すと全部が表示に戻るため、控えて戻す）。 */
const hidden = new Map<string, number[]>();

function restoreHidden(viewportId: string, segmentationId: string): void {
  const key = `${viewportId}|${segmentationId}`;
  for (const index of hidden.get(key) ?? []) setSegmentVisible(segmentationId, index, false);
  hidden.delete(key);
}

/** 塗り 1 件を、表示中の並びに出せるなら出す（取り込み・復元で、別の時相の並びに書いた直後に使う）。 */
export function presentPhaseMask(viewportId: string, sourceImageIds: string[]): void {
  if (sourceImageIds.length) reattachStackSegmentations(viewportId, sourceImageIds);
}

const csVisibility = csSeg.config.visibility as any; // eslint-disable-line @typescript-eslint/no-explicit-any
const csSegIndex = csSeg.segmentIndex as any; // eslint-disable-line @typescript-eslint/no-explicit-any

/** segment の表示状態（先頭ビューポート基準。ビューポート未取得は表示扱い）。 */
export function getSegmentVisible(segmentationId: string, segmentIndex: number): boolean {
  try {
    const vp = viewportIdsOf(segmentationId)[0];
    if (!vp) return true;
    const spec = { segmentationId, type: LABELMAP };
    if (csVisibility.getSegmentationRepresentationVisibility(vp, spec) === false) return false;
    return csVisibility.getSegmentIndexVisibility(vp, spec, segmentIndex) !== false;
  } catch {
    return true;
  }
}

/**
 * segment 1 件の表示 On/Off（表示中の全ビューポート）。
 * Cornerstone は representation に**登録済みの segment index** の visible しか書き換えない
 * （未登録は黙って無視）。SEG 取り込み・SPLIT 由来で segment 1 以外が未登録のままのマスクで
 * 効かなくなるので、setActiveSegmentIndex（未登録なら自動登録する）で登録してから切り替える。
 * アクティブ segment は元に戻す（表示切替で塗り先を変えない）。
 */
export function setSegmentVisible(segmentationId: string, segmentIndex: number, visible: boolean): void {
  try {
    const prevActive = csSegIndex.getActiveSegmentIndex(segmentationId) as number | undefined;
    try { csSegIndex.setActiveSegmentIndex(segmentationId, segmentIndex); } catch { /* ignore */ }
    if (prevActive != null) {
      try { csSegIndex.setActiveSegmentIndex(segmentationId, prevActive); } catch { /* ignore */ }
    }
    const spec = { segmentationId, type: LABELMAP };
    for (const vp of viewportIdsOf(segmentationId)) {
      // マスク全体が非表示のまま segment だけ点けても見えないので、点けるときは全体も戻す。
      if (visible) {
        try { csVisibility.setSegmentationRepresentationVisibility(vp, spec, true); } catch { /* ignore */ }
      }
      try { csVisibility.setSegmentIndexVisibility(vp, spec, segmentIndex, visible); } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
}

/**
 * ROI（塗り）1 件 = segment 1 つを削除する。ボクセルは 0 に戻り、ストアの segments/segmentLabels からも外す。
 * 最後の 1 つだった場合はマスク（segmentation）ごと消す。戻り値は実際に消えた単位。
 */
export function removeMaskSegment(
  segmentationId: string,
  segmentIndex: number,
  /** false: 道具が一時的に作った塗りの後片付け（取り消しの対象にしない）。 */
  opts: { record?: boolean } = {},
): "segment" | "mask" {
  // ロックした塗り ROI は、どの経路からも消さない。
  if (getRoiMaskMeta(segmentationId)?.lockedSegments?.includes(segmentIndex)) return "segment";
  const remaining = getMaskSegments(segmentationId).filter((i) => i !== segmentIndex);
  const recordDelete =
    opts.record === false
      ? null
      : prepareMaskDelete(segmentationId, segmentIndex, remaining.length === 0, () => void removeMaskSegment(segmentationId, segmentIndex));
  // 編集対象を消したら編集モードを切る（別の ROI が黙って塗り先にならないように）。
  const t = getSegEditTarget();
  const wasTarget = t.segmentationId === segmentationId && (remaining.length === 0 || t.segmentIndex === segmentIndex);
  if (wasTarget) setEditOff(true);
  // 取り消しに載せない後片付けで塗りごと消えるときは、その塗りの古い履歴も戻し先が無いので捨てる。
  if (!recordDelete && remaining.length === 0) dropEdits((e) => e.targetId === segmentationId);
  if (remaining.length === 0) {
    try { csSeg.removeSegmentation(segmentationId); } catch { /* ignore */ }
    deleteRoiMaskMeta(segmentationId);
    recordDelete?.();
    return "mask";
  }
  try { csSeg.removeSegment(segmentationId, segmentIndex, { setNextSegmentAsActive: false }); } catch { /* ignore */ }
  // 時相ごとの塗りは、表示していない時相の画素も 0 にする
  for (const set of phasePlaneSets(segmentationId) ?? []) {
    for (const id of set.labelmapIds) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const vm = (cache.getImage(id) as any)?.voxelManager;
      if (!vm) continue;
      const n = vm.getScalarDataLength() as number;
      for (let i = 0; i < n; i++) if (vm.getAtIndex(i) === segmentIndex) vm.setAtIndex(i, 0);
    }
  }
  const labels = { ...(getRoiMaskMeta(segmentationId)?.segmentLabels ?? {}) };
  delete labels[String(segmentIndex)];
  setRoiMaskMeta(segmentationId, { segments: remaining, segmentLabels: labels });
  if (wasTarget) activateMask(segmentationId, remaining[0]);
  recordDelete?.();
  return "segment";
}

/** ビューポート破棄時のクリーンアップ。 */
export function disposeViewportSegmentation(viewportId: string): void {
  for (const { segmentationId } of (segState.getSegmentations?.() ?? []) as { segmentationId: string }[]) {
    if (!phaseInfo(segmentationId) || !viewportIdsOf(segmentationId).includes(viewportId)) continue;
    hidden.set(`${viewportId}|${segmentationId}`, getMaskSegments(segmentationId).filter((i) => !getSegmentVisible(segmentationId, i)));
  }
  byViewport.delete(viewportId);
  if (lastSegViewport?.viewportId === viewportId) lastSegViewport = null;
  try {
    csSeg.removeSegmentationRepresentations(viewportId, {});
  } catch {
    /* ignore */
  }
}
