/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 提案の ROI の見た目（破線・色）と、利用者が形を直したことの記録。 */
import { eventTarget } from "@cornerstonejs/core";
import { annotation as csAnnotation, Enums as csToolsEnums } from "@cornerstonejs/tools";
import { renderAnnotations } from "./roiContourTools";
import { getRoiMaskMeta, setRoiMaskMeta, subscribeRoiMaskChanged } from "./roiMaskStore";
import { reviewOf, reviewPatch, shapeSignature, wasEdited } from "./roiProposal";

export const PROPOSAL_STYLE = { lineDash: "6,4", color: "rgb(76, 194, 255)" };

/** 形の指紋を取る点列。フリーハンドは輪郭、ほかはハンドル。 */
export function proposalShapeOf(tool: string, handles: number[][], polyline: number[][] | undefined): string {
  return shapeSignature(/freehand/i.test(tool) && polyline?.length ? polyline : handles);
}

/** まだ採用も修正もされていない提案か（DICOM へ書き出さない）。 */
export const isUnacceptedRoi = (uid: string): boolean => reviewOf(getRoiMaskMeta(uid)?.custom) === "proposed";

export const acceptProposal = (uid: string): void => setRoiMaskMeta(uid, { custom: reviewPatch("accepted") });

/* eslint-disable @typescript-eslint/no-explicit-any */
const annotationOf = (uid: string): any => {
  try {
    return (csAnnotation.state as any).getAnnotation(uid);
  } catch {
    return undefined;
  }
};

const styled = new Set<string>();

function applyStyle(uid: string): void {
  const proposed = reviewOf(getRoiMaskMeta(uid)?.custom) === "proposed";
  if (!proposed && !styled.has(uid)) return;
  try {
    const style = csAnnotation.config.style as any;
    const { lineDash: _d, color: _c, ...rest } = style.getAnnotationToolStyles?.(uid) ?? {};
    style.setAnnotationStyles(uid, proposed ? { ...rest, ...PROPOSAL_STYLE } : rest);
    if (proposed) styled.add(uid);
    else styled.delete(uid);
    renderAnnotations();
  } catch {
    /* 消えた ROI は無視 */
  }
}

let watching = false;

/** アプリ（2D Viewer 画面）から 1 度だけ呼ぶ。 */
export function installRoiProposalWatcher(): () => void {
  if (watching) return () => undefined;
  watching = true;
  const onModified = (e: Event) => {
    const uid = (e as CustomEvent).detail?.annotation?.annotationUID as string | undefined;
    const a = uid ? annotationOf(uid) : undefined;
    if (!uid || !a) return;
    const signature = proposalShapeOf(a.metadata?.toolName ?? "", a.data?.handles?.points ?? [], a.data?.contour?.polyline);
    if (wasEdited(getRoiMaskMeta(uid)?.custom, signature)) setRoiMaskMeta(uid, { custom: reviewPatch("edited") });
  };
  const offMeta = subscribeRoiMaskChanged(applyStyle);
  const event = csToolsEnums.Events.ANNOTATION_MODIFIED;
  eventTarget.addEventListener(event, onModified);
  return () => {
    offMeta();
    eventTarget.removeEventListener(event, onModified);
    watching = false;
  };
}
