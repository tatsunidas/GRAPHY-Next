/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 形の ROI・計測の削除（1 か所にまとめる）と、選択の内訳、Delete キー。
 * 上流は削除しても選択集合から外さないので、必ず外してから消す。
 */
import { recordShapeDelete } from "./deleteUndo";
import { getEnabledElement, getRenderingEngines } from "@cornerstonejs/core";
import { annotation as csAnnotation, state as csToolsState } from "@cornerstonejs/tools";
import { tOutsideReact } from "../i18n/i18n";
import { isTextEntryTarget } from "../shortcuts/registry";
import { spansPatients } from "./roiInteriorGrab";
import { partitionByLock } from "./roiLock";
import { deleteRoiMaskMeta, getRoiMaskMeta } from "./roiMaskStore";
import { scheduleRoiSave } from "./roiSaveStore";
import { emitToast } from "./toast";
import { isInsideViewerOverlay } from "./viewerOverlay";

/** いま画面に出ている画像（大きさのあるビューポートの表示中の画像）。 */
export function onScreenImageIds(): Set<string> {
  const out = new Set<string>();
  try {
    for (const re of getRenderingEngines() ?? []) {
      for (const vp of re.getViewports()) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const v = vp as any;
        if (!v.element?.clientWidth) continue;
        const id = v.getCurrentImageId?.() as string | undefined;
        if (id) out.add(id);
      }
    }
  } catch {
    /* 破棄中のビューポートは数えない */
  }
  return out;
}

/** 実在する選択中の注釈の uid（残骸は数えない）。 */
export function selectedRoiUids(): string[] {
  try {
    return (csAnnotation.selection.getAnnotationsSelected() ?? []).filter((u) => !!csAnnotation.state.getAnnotation(u));
  } catch {
    return [];
  }
}

/** 選択の内訳（純関数）。画面外 = どのビューポートの表示中の画像にも属さない。 */
export function summarizeSelection(
  uids: readonly string[],
  imageIdOf: (uid: string) => string | undefined,
  onScreen: ReadonlySet<string>,
): { total: number; offScreen: number } {
  let offScreen = 0;
  for (const u of uids) {
    const id = imageIdOf(u);
    if (!id || !onScreen.has(id)) offScreen++;
  }
  return { total: uids.length, offScreen };
}

export const imageIdOfRoi = (uid: string): string | undefined => {
  try {
    return csAnnotation.state.getAnnotation(uid)?.metadata?.referencedImageId;
  } catch {
    return undefined;
  }
};

/** 注釈を消して描き直す（ロックの判定は呼び出し側）。持ち主の患者へ保存を予約する。 */
export function removeRois(uids: readonly string[], fallbackPatientKey?: string): void {
  const list = [...uids];
  recordShapeDelete(list, fallbackPatientKey, () => removeRois(list, fallbackPatientKey));
  const owners = new Set<string>();
  for (const u of uids) {
    const owner = getRoiMaskMeta(u)?.patientKey || fallbackPatientKey;
    if (owner) owners.add(owner);
    try { csAnnotation.selection.setAnnotationSelected(u, false); } catch { /* ignore */ }
    try { csAnnotation.state.removeAnnotation(u); } catch { /* ignore */ }
    deleteRoiMaskMeta(u);
  }
  for (const pk of owners) scheduleRoiSave(pk);
  // 描き直さないと、次のスライス送りまで消した ROI が画面に残る。
  renderAllViewports();
}

function renderAllViewports(): void {
  try {
    for (const re of getRenderingEngines() ?? []) re.render();
  } catch {
    /* ignore */
  }
}

/** Delete キー: 画像上で選んだ形の ROI・計測を消す。画面外を含むときは内訳を出して確認する。 */
export function deleteSelectedByKey(): boolean {
  const { removable, kept } = partitionByLock(selectedRoiUids());
  if (removable.length + kept.length === 0) return false;
  if (removable.length === 0) {
    emitToast(tOutsideReact("roi.keptLocked", { n: kept.length }));
    return true;
  }
  if (spansPatients(removable, (u) => getRoiMaskMeta(u)?.patientKey)) {
    emitToast(tOutsideReact("roi.delete.crossPatient"));
    return true;
  }
  const { total, offScreen } = summarizeSelection(removable, imageIdOfRoi, onScreenImageIds());
  if (offScreen > 0 && !window.confirm(tOutsideReact("roi.delete.offScreenConfirm", { n: total, off: offScreen }))) return true;
  removeRois(removable);
  if (kept.length) emitToast(tOutsideReact("roi.keptLocked", { n: kept.length }));
  return true;
}

/** キーを受けた場所と状態。 */
export interface DeleteKeyContext {
  defaultPrevented: boolean;
  /** 対象が画像（Cornerstone のビューポート要素）。 */
  onViewport: boolean;
  /** キーを押した時点で ROI を描いている途中。 */
  drawing: boolean;
  textEntry: boolean;
  inOverlay: boolean;
  tag: string | undefined;
}

/**
 * Delete キーで選択中の ROI を消すか。
 *
 * <p>Cornerstone は画像上のすべてのキーに `preventDefault` する（修飾キーの追跡のため）ので、
 * 画像の上では「処理済み」の印を理由にしない。描いている途中の Delete は「最後の点を消す」操作なので触らない。
 */
export function shouldDeleteOnKey(k: DeleteKeyContext): boolean {
  if (k.drawing || k.textEntry || k.inOverlay || k.tag === "SELECT") return false;
  return !k.defaultPrevented || k.onViewport;
}

function isViewportElement(target: EventTarget | null): boolean {
  if (typeof HTMLDivElement === "undefined" || !(target instanceof HTMLDivElement)) return false;
  try {
    return !!getEnabledElement(target);
  } catch {
    return false;
  }
}

let users = 0;
let drawingAtKeyDown = false;
// 上流のツールは最後の 1 点を消すと描画を終えるので、描画中かどうかは上流より先（capture）に控える。
const onKeyCapture = () => {
  drawingAtKeyDown = !!csToolsState.isInteractingWithTool;
};
const onKey = (e: KeyboardEvent) => {
  if (e.key !== "Delete" && e.key !== "Backspace") return;
  // スライダー・チェックボックスに focus があるときも効かせる。
  const ok = shouldDeleteOnKey({
    defaultPrevented: e.defaultPrevented,
    onViewport: isViewportElement(e.target),
    drawing: drawingAtKeyDown,
    textEntry: isTextEntryTarget(e.target),
    inOverlay: isInsideViewerOverlay(e.target),
    tag: (e.target as HTMLElement | null)?.tagName,
  });
  if (ok && deleteSelectedByKey()) e.preventDefault();
};

/** Delete キーを受ける。何か所から呼んでもリスナは 1 組。戻り値で解除する。 */
export function installRoiDeleteKey(): () => void {
  if (users++ === 0) {
    window.addEventListener("keydown", onKeyCapture, true);
    window.addEventListener("keydown", onKey);
  }
  return () => {
    if (--users === 0) {
      window.removeEventListener("keydown", onKeyCapture, true);
      window.removeEventListener("keydown", onKey);
    }
  };
}
