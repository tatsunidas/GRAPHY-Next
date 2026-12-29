/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 塗りを書くときの規則（画面の状態。保存しない）と、その判定（純関数）。
 */
import { useSyncExternalStore } from "react";

/** ほかの塗り ROI と重なる所: 重ねる（そのまま）／表示中のものから取る／すべてから取る。 */
export type OverwriteRule = "none" | "visible" | "all";

export interface EditRules {
  overwrite: OverwriteRule;
  /** "selected": 選んだ ROI の内側だけ書き換える。 */
  area: "any" | "selected";
  /** 元画像の画素値で絞る。下限・上限は空でもよい。 */
  useRange: boolean;
  lower: number | null;
  upper: number | null;
  eraser: "selected" | "all";
}

export const DEFAULT_RULES: EditRules = { overwrite: "none", area: "any", useRange: false, lower: null, upper: null, eraser: "selected" };

/** 「塗れる範囲」に使う ROI。 */
export type RuleArea = { kind: "painted"; maskId: string; segIndex: number } | { kind: "shape"; uid: string };

let rules: EditRules = DEFAULT_RULES;
let areas: ReadonlyArray<RuleArea> = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export const getEditRules = (): EditRules => rules;
export const getRuleAreas = (): ReadonlyArray<RuleArea> => areas;
export function setEditRules(patch: Partial<EditRules>): void {
  rules = { ...rules, ...patch };
  emit();
}
export function setRuleAreas(next: ReadonlyArray<RuleArea>): void {
  areas = next;
}
export function resetEditRules(): void {
  rules = DEFAULT_RULES;
  areas = [];
  emit();
}
export const useEditRules = (): EditRules => useSyncExternalStore(subscribe, getEditRules, getEditRules);

export const isDefaultRules = (r: EditRules): boolean =>
  r.overwrite === "none" && r.area === "any" && r.eraser === "selected" && !(r.useRange && (r.lower !== null || r.upper !== null));

export function inValueRange(value: number, r: Pick<EditRules, "useRange" | "lower" | "upper">): boolean {
  if (!r.useRange) return true;
  return (r.lower === null || value >= r.lower) && (r.upper === null || value <= r.upper);
}

/** 1 画素を書き換えてよいか。`existing` は今の番号、`next` は書く番号（消すときは 0）。 */
export function mayWrite(a: {
  existing: number;
  next: number;
  isLocked: (segIndex: number) => boolean;
  /** 値の範囲を使うときだけ呼ぶ。 */
  value: () => number;
  /** 範囲の ROI を使うときだけ呼ぶ。 */
  inArea: () => boolean;
  rules: EditRules;
}): boolean {
  if (a.existing !== 0 && a.isLocked(a.existing)) return false;
  if (a.next !== 0 && a.isLocked(a.next)) return false;
  if (a.rules.useRange && !inValueRange(a.value(), a.rules)) return false;
  if (a.rules.area === "selected" && !a.inArea()) return false;
  return true;
}
