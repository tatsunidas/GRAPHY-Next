/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 3D の画素の値の空間が `ratio` 倍になったとき（2D の校正が変わって、画素の換算の係数が変わったとき）、
 * 値の空間にある表示の状態を同じ倍率で換算する。見た目は変わらず、数値だけが新しい単位になる。
 * 純関数（vtk に依らない）にして、換算の対象と倍率を単体で検査できるようにする。
 */
export interface ValueSpaceState {
  center: number;
  width: number;
  /** 利用者が編集した不透明度の点（値 → 不透明度）。 */
  opacity: { value: number; opacity: number }[] | null;
  gradientOpacityMin: number;
  gradientOpacityMax: number;
}

export function rescaleValueSpaceState(s: ValueSpaceState, ratio: number): ValueSpaceState {
  if (!(ratio > 0) || !Number.isFinite(ratio)) return s;
  return {
    center: s.center * ratio,
    width: s.width * ratio,
    opacity: s.opacity ? s.opacity.map((p) => ({ value: p.value * ratio, opacity: p.opacity })) : null,
    gradientOpacityMin: s.gradientOpacityMin * ratio,
    gradientOpacityMax: s.gradientOpacityMax * ratio,
  };
}
