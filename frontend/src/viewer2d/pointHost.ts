/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 目印の橋の 2D 窓側。点は Cornerstone の注釈（点の ROI）そのもので、ここは読み書きの取り次ぎだけをする。 */
import { eventTarget, metaData } from "@cornerstonejs/core";
import { annotation as csAnnotation, Enums as csToolsEnums } from "@cornerstonejs/tools";
import { servePoints, type AddPointResult, type PointContext, type PointHost, type RefPoint } from "../viewer/pointBridge";
import { POINT_ROI_TOOL_NAME } from "../viewer/pointRoiTool";
import { getRoiMaskMeta, setRoiMaskMeta, subscribeRoiMaskStore } from "../viewer/roiMaskStore";
import { removeRois } from "../viewer/roiDelete";
import { scheduleRoiSave } from "../viewer/roiSaveStore";
import { jumpToWorld } from "../viewer/crossPoint";
import { isSliceNavigationLocked } from "../viewer/sliceNavigationLock";
import { queryViewerCommand, runViewerCommand } from "../viewer/viewerCommands";

type Ann = {
  annotationUID?: string;
  isLocked?: boolean;
  metadata?: { toolName?: string; referencedImageId?: string };
  data?: { handles?: { points?: number[][] } };
};

/** 同じ患者・同じ座標系の点の ROI。 */
export function listRefPoints(ctx: Pick<PointContext, "patientKey" | "forUid">): RefPoint[] {
  const out: RefPoint[] = [];
  for (const a of (csAnnotation.state.getAllAnnotations() as Ann[]) ?? []) {
    const uid = a.annotationUID;
    const p = a.data?.handles?.points?.[0];
    const refId = a.metadata?.referencedImageId;
    if (!uid || !p || !refId || a.metadata?.toolName !== POINT_ROI_TOOL_NAME) continue;
    const meta = getRoiMaskMeta(uid);
    if (meta?.patientKey !== ctx.patientKey) continue;
    const plane = metaData.get("imagePlaneModule", refId) as { frameOfReferenceUID?: string } | undefined;
    if (plane?.frameOfReferenceUID !== ctx.forUid) continue;
    out.push({
      uid,
      label: meta.label ?? "",
      lps: [p[0], p[1], p[2]],
      visible: csAnnotation.visibility.isAnnotationVisible(uid) !== false,
      locked: a.isLocked === true,
    });
  }
  return out.sort((x, y) => x.label.localeCompare(y.label, undefined, { numeric: true }));
}

export interface TilePoint extends RefPoint {
  patientKey: string;
  forUid: string;
  seriesUid: string;
  tileIndex: number;
}

/** 開いているタイルが出している点（AI のクライアント向け）。持ち主のタイルが無い点は含めない。 */
export function listTilePoints(tileIds: readonly string[]): TilePoint[] {
  const out: TilePoint[] = [];
  const seen = new Set<string>();
  for (const a of (csAnnotation.state.getAllAnnotations() as Ann[]) ?? []) {
    const uid = a.annotationUID;
    const refId = a.metadata?.referencedImageId;
    if (!uid || !refId || a.metadata?.toolName !== POINT_ROI_TOOL_NAME) continue;
    const meta = getRoiMaskMeta(uid);
    const forUid = (metaData.get("imagePlaneModule", refId) as { frameOfReferenceUID?: string } | undefined)?.frameOfReferenceUID;
    const tileIndex = tileIds.findIndex((id) => queryViewerCommand(id, (c) => c.ownsRoi(uid)) === true);
    if (!meta?.patientKey || !forUid || tileIndex < 0) continue;
    for (const p of listRefPoints({ patientKey: meta.patientKey, forUid })) {
      if (p.uid !== uid || seen.has(uid)) continue;
      seen.add(uid);
      out.push({ ...p, patientKey: meta.patientKey, forUid, seriesUid: meta.scope?.seriesUid ?? "", tileIndex });
    }
  }
  return out;
}

/** `tileIds` は呼ぶたびに今のタイルを返す。返り値の後始末を画面の破棄で呼ぶ。 */
export function installPointHost(
  tileIds: () => string[],
  reveal: (uid: string) => void,
): { announce(uid: string): void; dispose(): void } {
  const own = (ctx: PointContext, uid: string) => listRefPoints(ctx).find((p) => p.uid === uid);
  const host: PointHost = {
    list: listRefPoints,
    add(ctx, lps) {
      let failure: AddPointResult = { ok: false, reason: "series-not-open" };
      for (const id of tileIds()) {
        const r = queryViewerCommand(id, (c) => c.placePointRoiAtWorld(ctx, lps));
        if (r?.ok) return r;
        if (r && r.reason !== "series-not-open") failure = r;
      }
      return failure;
    },
    remove(ctx, uid) {
      const p = own(ctx, uid);
      if (!p || p.locked) return false;
      removeRois([uid], ctx.patientKey);
      return true;
    },
    rename(ctx, uid, label) {
      if (!own(ctx, uid)) return false;
      setRoiMaskMeta(uid, { label });
      scheduleRoiSave(ctx.patientKey);
      return true;
    },
    goto(ctx, lps, uid) {
      if (isSliceNavigationLocked() || !own(ctx, uid)) return;
      jumpToWorld(lps, ctx.forUid, ctx.patientKey, ctx.seriesUid);
      runViewerCommand(tileIds(), (c) => c.selectRoi(uid, true));
      reveal(uid);
    },
  };
  const bridge = servePoints(host);

  let timer: ReturnType<typeof setTimeout> | null = null;
  const changed = () => {
    timer ??= setTimeout(() => {
      timer = null;
      bridge.changed();
    }, 150);
  };
  const ev = csToolsEnums.Events;
  const names = [ev.ANNOTATION_ADDED, ev.ANNOTATION_REMOVED, ev.ANNOTATION_MODIFIED, ev.ANNOTATION_LOCK_CHANGE, ev.ANNOTATION_VISIBILITY_CHANGE].filter(Boolean) as string[];
  for (const n of names) eventTarget.addEventListener(n, changed);
  const unsub = subscribeRoiMaskStore(changed);

  return {
    /** 2D で点の行を選んだことを 3D へ知らせる。 */
    announce(uid) {
      const a = (csAnnotation.state.getAnnotation(uid) as Ann | undefined) ?? undefined;
      const refId = a?.metadata?.referencedImageId;
      const p = a?.data?.handles?.points?.[0];
      const meta = getRoiMaskMeta(uid);
      const forUid = refId ? (metaData.get("imagePlaneModule", refId) as { frameOfReferenceUID?: string } | undefined)?.frameOfReferenceUID : undefined;
      if (a?.metadata?.toolName !== POINT_ROI_TOOL_NAME || !p || !forUid || !meta?.patientKey) return;
      const sc = meta.scope;
      bridge.goto(
        { patientKey: meta.patientKey, forUid, studyUid: sc?.studyUid ?? "-", seriesUid: sc?.seriesUid ?? "-", c: 0, t: 0 },
        [p[0], p[1], p[2]],
        uid,
      );
    },
    dispose() {
      for (const n of names) eventTarget.removeEventListener(n, changed);
      unsub();
      if (timer) clearTimeout(timer);
      bridge.close();
    },
  };
}
