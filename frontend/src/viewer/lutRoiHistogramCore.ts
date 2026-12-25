/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * LUT 詳細設定の「ROI 内のみ」のヒストグラムの集計（Cornerstone に触れない純関数）。
 *
 * <p>ROI の種類ごとの違いは {@link LutRoiMember} に閉じる。ここは対象の選び分け・画素の重複の除去・
 * 度数の積み上げ・空のときの理由だけを持つ。階級は全画素のヒストグラムと同じ（{@link addHistogram}）。
 */
import { addHistogram, LUT_HIST_BINS } from "./lutContext";
import { buildRoiMesh, pickSampleKind, sampleInsideMeshIndices, type WorldBasis } from "./roiStats";
import type { PointPx } from "./roiRead";

export type LutRoiTarget = "selected" | "group";

/** 出せなかった理由。画面の文言は `lutEditor.histRoi.<理由>`。 */
export type LutRoiEmptyReason =
  | "noSelection"
  | "noGroup"
  | "notOnSlice"
  | "otherSeries"
  | "noArea"
  | "mesh"
  | "noPixels"
  | "unreadable"
  | "unitChanged";

export type LutRoiResult =
  | { ok: true; counts: number[]; pixels: number; outOfRange: number; excluded: number }
  | { ok: false; reason: LutRoiEmptyReason; excluded: number };

/** 1 件の ROI。`slices`・`indices` は、対象に選ばれたものだけ呼ぶ（塗りの走査が重いため）。 */
export interface LutRoiMember {
  /** 形＝注釈 uid、塗り＝{@code paintedRowKey}、球・箱＝solid の id。 */
  key: string;
  kind: "shape" | "painted" | "solid";
  hidden: boolean;
  groupId?: string;
  groupName?: string;
  /** 面が無い（開いた線・点・計測・文字）。 */
  flat?: boolean;
  /** この表示のシリーズ・C/T に属さない。 */
  elsewhere?: boolean;
  /** 画素を持ちうるスライス（表示中のスタックの imageId）。読めなければ null。 */
  slices(): readonly string[] | null;
  /** そのスライスで内側にある画素の添字（`y*width+x`）。読めなければ null。 */
  indices(imageId: string): Promise<ArrayLike<number> | null>;
}

/** 形の ROI の内側の画素の添字（ROI 統計と同じメッシュ・同じ内外判定）。面でなければ null。 */
export function shapeInsideIndices(
  shape: { tool: string; pointsPx: ReadonlyArray<PointPx>; closed?: boolean; worldBasis?: WorldBasis },
  slice: { values: ArrayLike<number>; width: number; height: number },
): Int32Array | null {
  if (pickSampleKind(shape.tool, shape.closed) !== "area") return null;
  const mesh = buildRoiMesh(shape.tool, shape.pointsPx, shape.closed, undefined, shape.worldBasis);
  // ROI 統計と同じく、2 点未満（描いている途中）は数えない。
  if (!mesh || mesh.pointsPx.length < 2) return new Int32Array(0);
  return sampleInsideMeshIndices(mesh, slice.values, slice.width, slice.height);
}

/**
 * 対象の ROI を選ぶ。「選択中」は非表示も数え、「グループ」は非表示を除く。
 * グループは 2D の ROI（形・塗り）が対象で、球・箱は呼び出し側で除外件数に入れる。
 */
export function pickLutRoiMembers(
  members: ReadonlyArray<LutRoiMember>,
  target: LutRoiTarget,
  selection: ReadonlySet<string>,
  groupId: string | null,
): LutRoiMember[] {
  if (target === "selected") return members.filter((m) => selection.has(m.key));
  if (!groupId) return [];
  return members.filter((m) => m.groupId === groupId && !m.hidden);
}

export interface LutRoiCollectInput {
  target: LutRoiTarget;
  members: ReadonlyArray<LutRoiMember>;
  /** 範囲が「表示中のスライス」ならその imageId、「シリーズ全体」なら null。 */
  onlyImageId: string | null;
  lo: number;
  hi: number;
  readSlice: (imageId: string) => Promise<{ values: ArrayLike<number> } | null>;
  /** 古くなった計算を打ち切る。 */
  isStale?: () => boolean;
}

/** 選んだ ROI の画素を数える。重なる画素は 1 回だけ。打ち切ったら null。 */
export async function collectLutRoiHistogram(input: LutRoiCollectInput): Promise<LutRoiResult | null> {
  const { target, members, onlyImageId, lo, hi, readSlice, isStale } = input;
  if (members.length === 0) return { ok: false, reason: target === "group" ? "noGroup" : "noSelection", excluded: 0 };

  let excluded = 0;
  let elsewhere = 0;
  let unreadable = 0;
  let area = 0;
  const bySlice = new Map<string, LutRoiMember[]>();
  for (const m of members) {
    if (m.flat || (target === "group" && m.kind === "solid")) {
      excluded++;
      continue;
    }
    if (m.elsewhere) {
      elsewhere++;
      continue;
    }
    area++;
    const slices = m.slices();
    if (!slices) {
      unreadable++;
      continue;
    }
    for (const id of slices) {
      if (onlyImageId !== null && id !== onlyImageId) continue;
      const list = bySlice.get(id);
      if (list) list.push(m);
      else bySlice.set(id, [m]);
    }
  }

  const counts = new Array<number>(LUT_HIST_BINS).fill(0);
  let pixels = 0;
  let outOfRange = 0;
  for (const [imageId, list] of bySlice) {
    if (isStale?.()) return null;
    const union = new Set<number>();
    for (const m of list) {
      const indices = await m.indices(imageId);
      if (!indices) {
        unreadable++;
        continue;
      }
      for (let i = 0; i < indices.length; i++) union.add(indices[i]);
    }
    if (union.size === 0) continue;
    const slice = await readSlice(imageId);
    if (!slice) {
      unreadable++;
      continue;
    }
    const values: number[] = [];
    for (const i of union) {
      const v = slice.values[i];
      if (!Number.isFinite(v)) continue;
      values.push(v);
      if (v < lo || v > hi) outOfRange++;
    }
    pixels += values.length;
    addHistogram(counts, values, lo, hi);
  }
  if (isStale?.()) return null;

  // 一部だけ読めなかったものは、足りない数のまま出さない。
  if (unreadable > 0) return { ok: false, reason: "unreadable", excluded };
  if (pixels === 0) {
    const reason: LutRoiEmptyReason =
      area > 0 ? (onlyImageId !== null ? "notOnSlice" : "noPixels") : elsewhere > 0 ? "otherSeries" : "noArea";
    return { ok: false, reason, excluded };
  }
  return { ok: true, counts, pixels, outOfRange, excluded };
}
