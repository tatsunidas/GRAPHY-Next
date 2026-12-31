/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** ROI の削除を編集履歴へ積む（形の ROI・塗り ROI）。 */
import { cache, getRenderingEngines } from "@cornerstonejs/core";
import { annotation as csAnnotation, segmentation as csSeg, Enums as csToolsEnums } from "@cornerstonejs/tools";
import { pushEdit } from "./editHistory";
import { phasePlaneSets, showPhaseMasks } from "./maskPhases";
import { getRoiMaskMeta, setRoiMaskMeta, type RoiMaskMeta } from "./roiMaskStore";
import { reviveRois, scheduleRoiSave } from "./roiSaveStore";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyObj = Record<string, any>;
const labelmapType = () => csToolsEnums.SegmentationRepresentations.Labelmap;

function renderAll(): void {
  try {
    for (const re of getRenderingEngines() ?? []) re.render();
  } catch {
    /* ignore */
  }
}

/** 消す直前に呼ぶ。`remove` は消す操作そのもの（やり直しで使う）。 */
export function recordShapeDelete(uids: readonly string[], fallbackPatientKey: string | undefined, remove: () => void): void {
  const kept = uids.flatMap((uid) => {
    const annotation = csAnnotation.state.getAnnotation(uid);
    if (!annotation) return [];
    const meta = getRoiMaskMeta(uid);
    return [{ uid, annotation, meta, owner: meta?.patientKey || fallbackPatientKey }];
  });
  if (!kept.length) return;
  pushEdit({
    kind: "shape",
    targetId: kept[0].uid,
    seriesUid: kept[0].meta?.scope?.seriesUid,
    undo: () => {
      for (const k of kept) {
        const frame = k.annotation.metadata?.FrameOfReferenceUID as string;
        csAnnotation.state.addAnnotation(k.annotation, frame);
        if (k.meta) setRoiMaskMeta(k.uid, k.meta);
        if (k.owner) {
          reviveRois(k.owner, [k.uid]);
          scheduleRoiSave(k.owner);
        }
      }
      renderAll();
    },
    redo: remove,
  });
}

function viewportsOf(segId: string): string[] {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return ((csSeg.state as any).getViewportIdsWithSegmentation?.(segId) as string[] | undefined) ?? [];
}

/**
 * 塗り ROI を消す直前に呼び、返った関数を消した後に呼ぶ。
 * `whole` は塗りごと消すとき。そうでなければ、同じ塗りの中の 1 つの番号だけを消す。
 */
export function prepareMaskDelete(segId: string, segIndex: number, whole: boolean, remove: () => void): () => void {
  const kept = snapshotMask(segId, segIndex, whole);
  if (!kept) return () => {};
  return () => pushEdit({ kind: "paint", targetId: segId, seriesUid: kept.seriesUid, undo: kept.restore, redo: remove });
}

/** 新しく作った塗り ROI（番号 1 つ）を、取り消し・やり直しに載せる。作って画素を書いた後に呼ぶ。 */
export function recordMaskCreate(segId: string, remove: () => void): void {
  let restore: (() => void) | undefined;
  pushEdit({
    kind: "paint",
    targetId: segId,
    seriesUid: getRoiMaskMeta(segId)?.scope?.seriesUid,
    undo: () => {
      restore = snapshotMask(segId, 1, true)?.restore;
      remove();
    },
    redo: () => restore?.(),
  });
}

/** 塗り ROI を消す前の状態を控え、戻す関数を返す。 */
function snapshotMask(segId: string, segIndex: number, whole: boolean): { seriesUid?: string; restore: () => void } | null {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const labelmapIds = [...(((csSeg as any).getLabelmapImageIds?.(segId) as string[] | undefined) ?? [])];
  if (!labelmapIds.length) return null;
  const meta: RoiMaskMeta | undefined = structuredClone(getRoiMaskMeta(segId));
  const viewports = viewportsOf(segId).map((viewportId) => {
    let color: number[] | undefined;
    let visible = true;
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      color = [...((csSeg.config.color as any).getSegmentIndexColor(viewportId, segId, segIndex) as number[])];
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      visible = (csSeg.config.visibility as any).getSegmentIndexVisibility(viewportId, { segmentationId: segId, type: labelmapType() }, segIndex) !== false;
    } catch {
      /* 色と表示の状態は、取れなければ既定に任せる */
    }
    return { viewportId, color, visible };
  });
  // 1 つの番号だけを消すと、上流はその画素を 0 にする。位置を控える。
  // 時相ごとの塗りは、表示していない時相の分も控える
  const priors: { id: string; i: number }[] = [];
  if (!whole) {
    for (const id of new Set([...labelmapIds, ...(phasePlaneSets(segId) ?? []).flatMap((p) => p.labelmapIds)])) {
      const vm = (cache.getImage(id) as AnyObj | undefined)?.voxelManager;
      if (!vm) continue;
      const n = vm.getScalarDataLength?.() ?? (cache.getImage(id) as AnyObj).getPixelData().length;
      for (let i = 0; i < n; i++) if (vm.getAtIndex(i) === segIndex) priors.push({ id, i });
    }
  }

  // 1 つの番号だけを消すと、上流は番号の情報（塗り全体と、表示ごと）も捨てるので控える。
  const segmentOf = (): AnyObj | undefined => (csSeg.state.getSegmentation(segId) as AnyObj | undefined)?.segments;
  const representations = (viewportId: string): AnyObj[] =>
    (csSeg.state.getSegmentationRepresentations(viewportId, { segmentationId: segId }) as AnyObj[] | undefined) ?? [];
  const segment = whole ? undefined : structuredClone(segmentOf()?.[segIndex]);
  const shown = whole ? [] : viewports.map((v) => representations(v.viewportId).map((r) => structuredClone(r.segments?.[segIndex])));

  const restore = () => {
    if (whole) {
      if (labelmapIds.some((id) => !cache.getImage(id))) throw new Error("labelmap images are gone");
      csSeg.addSegmentations([{ segmentationId: segId, representation: { type: labelmapType(), data: { imageIds: labelmapIds } } }]);
      for (const v of viewports) csSeg.addLabelmapRepresentationToViewport(v.viewportId, [{ segmentationId: segId, type: labelmapType() }]);
    } else {
      const segments = segmentOf();
      if (!segments) throw new Error("segmentation is gone");
      if (segment) segments[segIndex] = segment;
      viewports.forEach((v, k) =>
        representations(v.viewportId).forEach((r, n) => {
          if (r.segments && shown[k][n]) r.segments[segIndex] = shown[k][n];
        }),
      );
      for (const { id, i } of priors) (cache.getImage(id) as AnyObj).voxelManager.setAtIndex(i, segIndex);
    }
    if (meta) setRoiMaskMeta(segId, meta);
    // 消してから時相を切り替えていても、表示中の時相にそろえる
    for (const engine of getRenderingEngines() ?? []) {
      for (const vp of (engine as AnyObj).getViewports?.() ?? []) {
        if (viewports.some((v) => v.viewportId === vp.id)) showPhaseMasks(vp.getImageIds?.() ?? []);
      }
    }
    for (const v of viewports) {
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        if (v.color) (csSeg.config.color as any).setSegmentIndexColor(v.viewportId, segId, segIndex, v.color);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (csSeg.config.visibility as any).setSegmentIndexVisibility(v.viewportId, { segmentationId: segId, type: labelmapType() }, segIndex, v.visible);
      } catch {
        /* ignore */
      }
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (csSeg as any).triggerSegmentationEvents.triggerSegmentationDataModified(segId, labelmapIds.map((_, z) => z), segIndex);
    renderAll();
  };

  return { seriesUid: meta?.scope?.seriesUid, restore };
}
