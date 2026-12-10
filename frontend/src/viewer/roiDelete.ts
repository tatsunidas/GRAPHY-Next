/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 形の ROI・計測の削除（1 か所にまとめる）と、選択の内訳、Delete キー。
 * 上流は削除しても選択集合から外さないので、必ず外してから消す。
 */
import { getRenderingEngines } from "@cornerstonejs/core";
import { annotation as csAnnotation } from "@cornerstonejs/tools";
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

let users = 0;
const onKey = (e: KeyboardEvent) => {
  if (e.key !== "Delete" && e.key !== "Backspace") return;
  // 先に別の処理が受けたキーは触らない。スライダー・チェックボックスに focus があるときは効かせる。
  if (e.defaultPrevented || isTextEntryTarget(e.target) || isInsideViewerOverlay(e.target)) return;
  if ((e.target as HTMLElement | null)?.tagName === "SELECT") return;
  if (deleteSelectedByKey()) e.preventDefault();
};

/** Delete キーを受ける。何か所から呼んでもリスナは 1 本。戻り値で解除する。 */
export function installRoiDeleteKey(): () => void {
  if (users++ === 0) window.addEventListener("keydown", onKey);
  return () => {
    if (--users === 0) window.removeEventListener("keydown", onKey);
  };
}
