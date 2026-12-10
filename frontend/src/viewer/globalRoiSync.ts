/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * global ROI（ZCT scope に "all" を含む計測注釈）のライブ全スライス描画。
 *
 * Cornerstone v3 の stack viewport は `metadata.referencedImageId === currentImageId` の
 * 完全一致でのみ annotation を描画する（`filterAnnotationsForDisplay`）。そこで scope.z="all" の
 * 注釈は、表示スライス変更時に `referencedImageId` を**現在の imageId へ追従**させて全スライスで見えるようにする。
 * local（z=具体 index）に戻した注釈は、その index の imageId へ復元する。
 *
 * 注: 1 つの annotation を「現在スライスへ追従」させる方式のため、同一シリーズを別スライスで
 * 同時表示する複数ビューポートでの全スライス同時描画は将来課題（要 per-imageId 複製）。
 * scope は {@link ./roiMaskStore} のメタを権威とする。
 */
import { annotation as csAnnotation, utilities as csToolsUtil } from "@cornerstonejs/tools";
import { getRoiMaskMeta } from "./roiMaskStore";
import { HOME_IMAGE_KEY, matchScope, type ConcatPhases } from "./phaseRoi";

export interface GlobalRoiCtx {
  viewportId: string;
  seriesUid: string;
  c: number;
  t: number;
  /** 時間連結のときだけ。T を「全て」にした ROI を表示中の時相へ載せ替える。 */
  phases?: ConcatPhases;
}

/** 注釈の参照画像を差し替える（再投影・stats 再計算のため無効化し、URI のキャッシュも捨てる）。 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function moveTo(a: any, imageId: string): void {
  if (a.metadata.referencedImageId === imageId) return;
  a.metadata.referencedImageId = imageId;
  a.metadata.referencedImageURI = undefined;
  a.invalidated = true;
}

/**
 * 指定ビューポートが現在表示している (slice, c, t) に対し、global scope の注釈を追従描画させる。
 * - scope.z="all" → referencedImageId を現在 imageId に追従（全スライス可視）。
 * - scope.z=具体 index → その index の imageId へ（local 復元・c/t="all" の別チャンネル投影）。
 * - 現在表示中の c/t に属さない注釈は変更しない。
 * - 時間連結では、全時相の ROI を表示中の時相の画像へ載せ替え、元の画像を覚える（保存は元の画像のまま）。
 */
export function reconcileGlobalAnnotations(
  ctx: GlobalRoiCtx,
  imageIds: string[],
  currentIndex: number,
): void {
  const currentImageId = imageIds[currentIndex];
  if (!currentImageId) return;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let all: any[];
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    all = csAnnotation.state.getAllAnnotations() as any[];
  } catch {
    return;
  }
  let changed = false;
  for (const a of all) {
    const uid = a?.annotationUID as string | undefined;
    if (!uid || !a.metadata) continue;
    const scope = getRoiMaskMeta(uid)?.scope;
    if (!scope) continue;
    const match = matchScope(scope, ctx);
    // この連結の時相の ROI で、全時相ではなくなったもの（T を個別に戻した）は、元の画像へ返す。
    const home = a.metadata[HOME_IMAGE_KEY] as string | undefined;
    if (home && match?.homeT == null && ctx.phases?.seriesUids.includes(scope.seriesUid ?? "")) {
      moveTo(a, home);
      delete a.metadata[HOME_IMAGE_KEY];
      changed = true;
    }
    // 現在表示中の c/t に属さない注釈は触らない（別チャンネルへ誤って移さない）。
    if (!match) continue;
    let desired: string | undefined;
    if (scope.z === "all") {
      desired = currentImageId; // 全スライス追従
    } else if (typeof scope.z === "number") {
      desired = imageIds[scope.z]; // 固定スライス（local 復元 / c,t="all" の投影）
    }
    if (!desired) continue;
    // 元の時相の同じ z の画像。表示がネイティブの並びでない（合成画像）ときは覚えない。
    let nextHome: string | undefined;
    if (ctx.phases && match.homeT != null && match.homeT !== ctx.phases.current) {
      const z = imageIds.indexOf(desired);
      if (ctx.phases.stack(ctx.c, ctx.phases.current)[z] === desired) nextHome = ctx.phases.stack(ctx.c, match.homeT)[z];
      if (!nextHome) continue; // 元の画像が分からないまま載せ替えない（保存先が別の時相に移るため）
    }
    if (nextHome) a.metadata[HOME_IMAGE_KEY] = nextHome;
    else delete a.metadata[HOME_IMAGE_KEY];
    if (a.metadata.referencedImageId !== desired) {
      moveTo(a, desired);
      changed = true;
    }
  }
  if (changed) {
    try {
      csToolsUtil.triggerAnnotationRenderForViewportIds([ctx.viewportId]);
    } catch {
      /* ignore */
    }
  }
}
