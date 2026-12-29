/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 今回の検査と前回の検査の対応（患者座標の剛体変換）。シリーズの同期（{@link ./sliceSync}）と
 * 3D ポイント（{@link ./crossPoint}）が同じ対応を引くための、画面を開いている間だけの表。
 *
 * 保存する位置合わせの記録（{@link ./registrationRecord}）とは別に持つ理由: 座標系（FrameOfReference）が
 * たまたま同じ 2 検査は記録の表では恒等扱いになる。また 2 点の指定による平行移動は保存しない。
 *
 * Cornerstone にも通信にも依存しない純ロジック。
 */
import { inverseLinear } from "./crossPointRegistry";
import { applyTransform, linearTransform, type LinearTransform, type Vec3, type WorldTransform } from "./regTransform";

export interface PriorEnd {
  readonly studyUid: string;
  readonly seriesUid: string;
  readonly forUid: string;
}

export type PriorLinkKind = "registration" | "manual";

export interface PriorLink {
  readonly id: string;
  readonly current: PriorEnd;
  readonly prior: PriorEnd;
  /** 今回の患者座標 → 前回の患者座標。行列で逆が取れるものだけ。 */
  readonly transform: LinearTransform;
  /** 今回の座標系で、体の中ほどの点。断面を写すときは、この点を断面へ落とした位置を使う（回転があると場所で差が出る）。 */
  readonly anchor: Vec3;
  readonly kind: PriorLinkKind;
}

const links = new Map<string, PriorLink>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const l of [...listeners]) l();
}

export function setPriorLink(link: PriorLink): void {
  links.set(link.id, link);
  notify();
}

export function removePriorLink(id: string): void {
  if (links.delete(id)) notify();
}

export function getPriorLink(id: string): PriorLink | null {
  return links.get(id) ?? null;
}

export function subscribePriorLinks(l: () => void): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export function resetPriorLinksForTest(): void {
  links.clear();
  listeners.clear();
}

/** 端と同じシリーズか、同じ検査の同じ座標系のシリーズ（座標をそのまま使える）。 */
function onSide(end: PriorEnd, x: PriorEnd): boolean {
  return x.seriesUid === end.seriesUid || (x.studyUid === end.studyUid && !!end.forUid && x.forUid === end.forUid);
}

export interface LinkedMap {
  readonly link: PriorLink;
  /** from の座標系の点を to の座標系へ。 */
  readonly map: (p: Vec3) => Vec3;
  /** from の座標系での anchor。 */
  readonly anchor: Vec3;
}

/** from のシリーズから to のシリーズへの写し。対応が無ければ null（同じ側どうしも null＝そのままの座標を使う）。 */
export function linkBetween(from: PriorEnd, to: PriorEnd): LinkedMap | null {
  for (const link of links.values()) {
    if (onSide(link.current, from) && onSide(link.prior, to)) {
      return { link, anchor: link.anchor, map: (p) => applyTransform(link.transform, p) };
    }
    if (onSide(link.prior, from) && onSide(link.current, to)) {
      const inv = inverseLinear(link.transform as WorldTransform);
      if (!inv) continue;
      return { link, anchor: applyTransform(link.transform, link.anchor), map: (p) => applyTransform(inv, p) };
    }
  }
  return null;
}

/** 4×4（row-major）の剛体変換。 */
export function rigidFromMatrix(matrix: readonly number[], center: Vec3): LinearTransform {
  return linearTransform(Float64Array.from(matrix), { dof: 6, center });
}

/** 利用者が指した 2 点（今回・前回）のずれだけの平行移動。回転は直さない。 */
export function translationFromPoints(currentPoint: Vec3, priorPoint: Vec3): LinearTransform {
  const d = [priorPoint[0] - currentPoint[0], priorPoint[1] - currentPoint[1], priorPoint[2] - currentPoint[2]];
  return rigidFromMatrix([1, 0, 0, d[0], 0, 1, 0, d[1], 0, 0, 1, d[2], 0, 0, 0, 1], currentPoint);
}

/**
 * 表示用の量。`move` は前回の画像を今回へ重ねるのに動かした量（anchor の位置で。DICOM の患者座標なので
 * +x は左、+y は後、+z は頭）。`rotationDeg` は回転全体の角度。
 */
export function describeAlignment(t: LinearTransform, anchor: Vec3): { move: Vec3; rotationDeg: number } {
  const q = applyTransform(t, anchor);
  const m = t.matrix;
  const cos = Math.max(-1, Math.min(1, (m[0] + m[5] + m[10] - 1) / 2));
  return { move: [anchor[0] - q[0], anchor[1] - q[1], anchor[2] - q[2]], rotationDeg: (Math.acos(cos) * 180) / Math.PI };
}
