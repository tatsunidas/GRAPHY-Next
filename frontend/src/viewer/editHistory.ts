/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 2D の ROI・計測・塗りの編集の取り消し・やり直し。表示の操作（拡大・窓）の履歴とは別。
 * 「操作を済ませた後に、戻し方と、やり直し方を積む」記録型（`viewer3d/undoStore` と同じ考え方）。
 */
import { useSyncExternalStore } from "react";
import { log } from "../log";

export type EditKind = "shape" | "paint";

export interface EditEntry {
  kind: EditKind;
  /** 形の ROI は annotationUID、塗りは segmentationId。 */
  targetId: string;
  /** 対象のシリーズ。閉じたときに、この値で履歴を捨てる。 */
  seriesUid?: string;
  undo: () => void;
  redo: () => void;
}

export interface EditState {
  undo: { kind: EditKind; targetId: string } | null;
  redo: { kind: EditKind; targetId: string } | null;
}

export const MAX_EDITS = 100;
let done: EditEntry[] = [];
let undone: EditEntry[] = [];
let state: EditState = { undo: null, redo: null };
let applying = false;
let group: EditEntry[] | null = null;
const listeners = new Set<() => void>();

const head = (list: EditEntry[]) => {
  const e = list[list.length - 1];
  return e ? { kind: e.kind, targetId: e.targetId } : null;
};
function refresh(): void {
  state = { undo: head(done), redo: head(undone) };
  for (const l of [...listeners]) l();
}

let seriesOf: (targetId: string) => string | undefined = () => undefined;
/** 対象がどのシリーズのものかを引く方法を登録する（項目に無いときに使う）。 */
export function setEditSeriesResolver(resolve: (targetId: string) => string | undefined): void {
  seriesOf = resolve;
}

/** 編集を積む。取り消し・やり直しの実行中に起きた変更は積まない。 */
export function pushEdit(entry: EditEntry): void {
  if (applying) return;
  entry.seriesUid ??= seriesOf(entry.targetId);
  if (group) {
    group.push(entry);
    return;
  }
  done.push(entry);
  if (done.length > MAX_EDITS) done.shift();
  undone = [];
  refresh();
}

/** `run` の中で積んだ編集を、1 回で戻る 1 項目にまとめる。 */
export function groupEdits(run: () => void): void {
  if (group) return run();
  const items: EditEntry[] = (group = []);
  try {
    run();
  } finally {
    group = null;
    if (items.length === 1) pushEdit(items[0]);
    else if (items.length > 1) {
      pushEdit({
        kind: items[0].kind,
        targetId: items[0].targetId,
        seriesUid: items[0].seriesUid,
        undo: () => [...items].reverse().forEach((e) => e.undo()),
        redo: () => items.forEach((e) => e.redo()),
      });
    }
  }
}

function step(from: EditEntry[], to: () => EditEntry[], run: (e: EditEntry) => void): boolean {
  const e = from.pop();
  if (!e) return false;
  applying = true;
  try {
    run(e);
    // 実行の中で履歴が作り直される（dropEdits）ことがあるので、積み先は後で取る。
    to().push(e);
    return true;
  } catch (err) {
    // 戻し先が無くなった項目は捨てる（残すと、その先へ戻れなくなる）。
    log.warn("edit history step failed", e.kind, e.targetId, err);
    return false;
  } finally {
    applying = false;
    refresh();
  }
}

export const undoEdit = (): boolean => step(done, () => undone, (e) => e.undo());
export const redoEdit = (): boolean => step(undone, () => done, (e) => e.redo());

/** 閉じたシリーズなど、戻し先が無くなる対象の履歴を捨てる。 */
export function dropEdits(match: (entry: EditEntry) => boolean): void {
  done = done.filter((e) => !match(e));
  undone = undone.filter((e) => !match(e));
  refresh();
}

export function clearEdits(): void {
  done = [];
  undone = [];
  refresh();
}

export const getEditState = (): EditState => state;
function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}
export const useEditState = (): EditState => useSyncExternalStore(subscribe, getEditState, getEditState);
