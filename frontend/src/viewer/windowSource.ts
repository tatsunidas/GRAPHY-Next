/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 窓（W/L）の出自＝「いまの窓を誰が決めたか」。2D・MPR・3D で同じ形を使う。
 *
 * - header: 画像の DICOM の窓（WindowCenter / WindowWidth）
 * - computed: 画素値や既定の規則から求めた窓
 * - user: 利用者が決めた（ドラッグ・プリセット・ダイアログ・LUT の範囲・表示状態の読み込み）
 * - sync: 同期した相手の操作で動いた
 * - plugin: プラグインが指定した
 *
 * **自動の窓（header・computed）は、自動でない窓を上書きしない。** 上書きするのは利用者の操作だけ。
 *
 * 2D・MPR は描画要素ごとに持ち、変わったら要素へ {@link WINDOW_SOURCE_EVENT} を出す。
 * 窓を当てる側は、描画へ当てる**前に**出自を置く（窓の変化を聞く側が、新しい出自を読めるように）。
 */
export type WindowOrigin = "header" | "computed" | "user" | "sync" | "plugin";

/** 窓を求め直した理由。DICOM の窓が値と重ならない／Rescale で値域が潰れて DICOM の窓では濃淡が出ない。 */
export type WindowFallbackReason = "no-overlap" | "collapsed";

export interface WindowSourceState {
  readonly origin: WindowOrigin;
  readonly reason?: WindowFallbackReason;
  /** 理由があるときの表示用: 使わなかった DICOM の窓と、値の範囲。 */
  readonly dicom?: { readonly center: number; readonly width: number };
  readonly data?: { readonly lo: number; readonly hi: number };
}

export const WINDOW_SOURCE_EVENT = "graphy:window-source";

export function isAutomaticOrigin(origin: WindowOrigin): boolean {
  return origin === "header" || origin === "computed";
}

const states = new WeakMap<object, WindowSourceState>();

export function getWindowSource(element: object | null | undefined): WindowSourceState | null {
  return (element && states.get(element)) || null;
}

export function setWindowSource(element: object | null | undefined, state: WindowSourceState): void {
  if (!element) return;
  const prev = states.get(element);
  if (prev && prev.origin === state.origin && prev.reason === state.reason) return;
  states.set(element, state);
  const target = element as Partial<EventTarget>;
  if (typeof target.dispatchEvent === "function" && typeof CustomEvent === "function") {
    target.dispatchEvent(new CustomEvent(WINDOW_SOURCE_EVENT, { detail: state }));
  }
}

/** 画面に出す名前の辞書キー。 */
export function windowSourceLabelKey(state: WindowSourceState): string {
  if (state.reason) return `wlSource.fallback.${state.reason}`;
  return `wlSource.${state.origin}`;
}
