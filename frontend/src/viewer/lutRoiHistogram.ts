/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * LUT 詳細設定の「ROI 内のみ」: 2D の ROI（形・塗り・球）の収集と購読。
 * 画素値は `pixelCalibration` 経由（校正の単一入口）。
 */
import { cache, eventTarget, Enums as csEnums } from "@cornerstonejs/core";
import { annotation as csAnnotation, segmentation as csSeg, Enums as csToolsEnums } from "@cornerstonejs/tools";
import { readModalitySlice, resolveValueUnit, type ModalitySlice } from "./pixelCalibration";
import { collectLutRoiHistogram, pickLutRoiMembers, type LutRoiMember } from "./lutRoiHistogramCore";
import type { LutRoiChoice, LutRoiSource } from "./lutRoiSource";
import { roiInsidePixelIndices } from "./roiStatsStore";
import { pickSampleKind } from "./roiStats";
import { getRoiMaskMeta, getMaskSegments, subscribeRoiMaskStore } from "./roiMaskStore";
import { readMask } from "./roiBooleanOps";
import { isSegmentForeground } from "./maskStatsCore";
import { getSegmentVisible } from "./segmentation";
import { paintedRowKey } from "./roiRows";
import { listRoi3d, subscribeRoi3d } from "./roiLedger";
import { solidSliceVoxels, type Roi3dBox } from "./roi3dBox";
import { solidPlaneOf } from "./roi3d";
import { getRoiRowSelection, subscribeRoiRowSelection } from "./roiRowSelection";
import { matchScope, type ConcatPhases } from "./phaseRoi";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 対象のタイルの、いまの表示。 */
export interface LutRoi2dContext {
  imageIds: string[];
  currentImageId: string;
  patientKey: string;
  view: { seriesUid: string; c: number; t: number; phases?: ConcatPhases };
}

const sliceListeners = new Set<() => void>();

/** タイルの表示スライス・スタックが変わった。 */
export function emitLutRoiSliceChange(): void {
  for (const l of [...sliceListeners]) l();
}

const annotations = (): Any[] => (csAnnotation.state.getAllAnnotations() as Any[]) ?? [];

const segmentations = (): string[] =>
  ((csSeg.state.getSegmentations() as Any[]) ?? []).map((s) => s.segmentationId as string);

function otherPatient(patientKey: string | undefined, ctx: LutRoi2dContext): boolean {
  return !!patientKey && !!ctx.patientKey && patientKey !== ctx.patientKey;
}

function inScope(scope: { seriesUid?: string; c?: number | "all"; t?: number | "all" }, ctx: LutRoi2dContext): boolean {
  return !!matchScope({ seriesUid: scope.seriesUid, c: scope.c ?? "all", t: scope.t ?? "all" }, ctx.view);
}

/** グループの選択肢を作るときに、そのスライスに出ているかも聞けるようにした形。 */
type SliceMember = LutRoiMember & { onSlice(imageId: string): boolean };

function shapeMember(ann: Any, ctx: LutRoi2dContext, read: (id: string) => Promise<ModalitySlice | null>): SliceMember {
  const uid = ann.annotationUID as string;
  const meta = getRoiMaskMeta(uid);
  const tool = (ann.metadata?.toolName as string) ?? "";
  const ref = ann.metadata?.referencedImageId as string | undefined;
  const here = !!ref && ctx.imageIds.includes(ref);
  // 全スライス指定は、参照画像がいまのスタックに無くても、シリーズ・C/T が合えば全部のスライスに出る。
  const all = meta?.scope?.z === "all" && (here || !!meta.scope.seriesUid);
  // シリーズ・C/T は ROI の scope で決める。scope にシリーズが無いものは、参照画像がスタックにあるかで決める。
  const elsewhere =
    otherPatient(meta?.patientKey, ctx) || (meta?.scope?.seriesUid ? !inScope(meta.scope, ctx) : !here);
  const slices = () => (all ? ctx.imageIds : here && ref ? [ref] : []);
  return {
    key: uid,
    kind: "shape",
    hidden: csAnnotation.visibility.isAnnotationVisible(uid) === false,
    groupId: meta?.groupId,
    groupName: meta?.groupName,
    flat: pickSampleKind(tool, ann.data?.contour?.closed as boolean | undefined) !== "area",
    elsewhere,
    slices,
    onSlice: (imageId) => slices().includes(imageId),
    indices: async (imageId) => {
      const slice = await read(imageId);
      return slice ? roiInsidePixelIndices(uid, imageId, slice) : null;
    },
  };
}

function paintedMembers(maskId: string, ctx: LutRoi2dContext): SliceMember[] {
  const meta = getRoiMaskMeta(maskId);
  const segments = getMaskSegments(maskId);
  const inStack = new Set(ctx.imageIds);
  return segments.map((segIndex): SliceMember => {
    // segment が 1 つなら行＝マスク全体（ROI マネージャの統計と同じ）。
    const filter = segments.length === 1 ? undefined : segIndex;
    const labelmapOf = (imageId: string): Any => {
      const mask = readMask(maskId);
      const j = mask ? mask.sourceIds.indexOf(imageId) : -1;
      return mask && j >= 0 ? (cache.getImage(mask.labelmapIds[j]) as Any)?.voxelManager : null;
    };
    const foreground = (imageId: string): number[] | null => {
      const vm = labelmapOf(imageId);
      if (!vm) return null;
      const out: number[] = [];
      const n = vm.getScalarDataLength() as number;
      for (let i = 0; i < n; i++) if (isSegmentForeground(vm.getAtIndex(i), filter)) out.push(i);
      return out;
    };
    const elsewhere = otherPatient(meta?.patientKey, ctx) || (!!meta?.scope?.seriesUid && !inScope({ seriesUid: meta.scope.seriesUid }, ctx));
    return {
      key: paintedRowKey(maskId, segIndex),
      kind: "painted",
      hidden: !getSegmentVisible(maskId, segIndex),
      groupId: meta?.groupId,
      groupName: meta?.groupName,
      elsewhere,
      slices: () => {
        const mask = readMask(maskId);
        const ids = mask?.sourceIds.filter((id) => inStack.has(id)) ?? [];
        // 対応するスライスが 1 枚も無い（断面の再構成など）のを、0 画素と偽らない。
        return ids.length ? ids : null;
      },
      indices: async (imageId) => foreground(imageId),
      onSlice: (imageId) => !!foreground(imageId)?.length,
    };
  });
}

function solidMember(s: Roi3dBox, ctx: LutRoi2dContext, read: (id: string) => Promise<ModalitySlice | null>): SliceMember {
  return {
    key: s.id,
    kind: "solid",
    hidden: s.visible === false,
    groupId: s.groupId,
    groupName: s.groupName,
    elsewhere: otherPatient(s.patientKey, ctx) || !inScope(s, ctx),
    slices: () => ctx.imageIds,
    // 球・箱はグループの選択肢にしない（グループは 2D の ROI）。
    onSlice: () => false,
    indices: async (imageId) => {
      // 画素間隔などのメタデータは、画像を読んだ後でないと取れない。
      if (!(await read(imageId))) return null;
      const plane = solidPlaneOf(imageId);
      if (!plane) return null;
      return solidSliceVoxels(s, plane.geometry, plane.cols, plane.rows);
    },
  };
}

function lutRoiMembers(ctx: LutRoi2dContext, read: (id: string) => Promise<ModalitySlice | null>): SliceMember[] {
  return [
    ...annotations()
      .filter((a) => a?.annotationUID && a.metadata?.referencedImageId)
      .map((a) => shapeMember(a, ctx, read)),
    ...segmentations().flatMap((id) => paintedMembers(id, ctx)),
    ...listRoi3d().map((s) => solidMember(s, ctx, read)),
  ];
}

/** 表示中のスライスにある 2D の ROI が入っているグループ（2 件以上あるものだけ。ROI マネージャの見出しと同じ）。 */
function groupsOnSlice(ctx: LutRoi2dContext): LutRoiChoice[] {
  const members = lutRoiMembers(ctx, async () => null);
  const size = new Map<string, number>();
  // 塗りは segment ごとに 1 行。
  for (const m of members) if (m.groupId) size.set(m.groupId, (size.get(m.groupId) ?? 0) + 1);
  const out = new Map<string, string>();
  for (const m of members) {
    const gid = m.groupId;
    if (!gid || out.has(gid) || (size.get(gid) ?? 0) < 2 || m.flat || m.hidden || m.elsewhere) continue;
    if (m.onSlice(ctx.currentImageId)) out.set(gid, m.groupName ?? gid);
  }
  return [...out].map(([id, name]) => ({ id, name }));
}

function subscribe(listener: () => void): () => void {
  const ev = csToolsEnums.Events;
  const names = [
    ev.ANNOTATION_ADDED,
    ev.ANNOTATION_COMPLETED,
    ev.ANNOTATION_MODIFIED,
    ev.ANNOTATION_REMOVED,
    ev.ANNOTATION_SELECTION_CHANGE,
    ev.ANNOTATION_VISIBILITY_CHANGE,
    ev.SEGMENTATION_MODIFIED,
    ev.SEGMENTATION_DATA_MODIFIED,
    ev.SEGMENTATION_REMOVED,
    csEnums.Events.STACK_NEW_IMAGE,
  ].filter(Boolean) as string[];
  for (const n of names) eventTarget.addEventListener(n, listener);
  const unsubs = [subscribeRoiMaskStore(listener), subscribeRoi3d(listener), subscribeRoiRowSelection(listener)];
  sliceListeners.add(listener);
  return () => {
    for (const n of names) eventTarget.removeEventListener(n, listener);
    for (const u of unsubs) u();
    sliceListeners.delete(listener);
  };
}

/** 選択中の ROI の鍵: 形は注釈の選択、塗り・球は ROI マネージャの行のチェック。 */
function selectionKeys(): Set<string> {
  return new Set([...((csAnnotation.selection.getAnnotationsSelected() as string[] | undefined) ?? []), ...getRoiRowSelection()]);
}

export function createLutRoiSource2d(getContext: () => LutRoi2dContext | null): LutRoiSource {
  return {
    targets: ["selected", "group"],
    subscribe,
    groups: () => {
      const ctx = getContext();
      return ctx ? groupsOnSlice(ctx) : [];
    },
    compute: async ({ target, scope, groupId, lo, hi, unit, isStale }) => {
      const ctx = getContext();
      if (!ctx || !ctx.currentImageId) return { ok: false, reason: "unreadable", excluded: 0 };
      if (resolveValueUnit(ctx.currentImageId) !== unit) return { ok: false, reason: "unitChanged", excluded: 0 };
      // 1 枚ぶんだけ持つ（同じスライスを ROI の数だけ読み直さない）。
      let last: { id: string; slice: ModalitySlice | null } | null = null;
      const read = async (id: string) => {
        if (last?.id !== id) last = { id, slice: await readModalitySlice(id) };
        return last.slice;
      };
      return collectLutRoiHistogram({
        target,
        members: pickLutRoiMembers(lutRoiMembers(ctx, read), target, selectionKeys(), groupId),
        onlyImageId: scope === "slice" ? ctx.currentImageId : null,
        lo,
        hi,
        readSlice: read,
        isStale,
      });
    },
  };
}
