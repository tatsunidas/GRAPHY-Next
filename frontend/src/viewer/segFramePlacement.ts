/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * DICOM SEG のフレームを、表示中シリーズのどのスライスに載せるか決める（純関数）。
 *
 * <p>`noPosition` は「参照元も位置も記録が無い」。位置の記録があってどのスライスにも合わないのは `positionMismatch`。
 *
 * <p>位置が合わないフレームは**黙って載せない**。以前は、参照 SOP が表示中シリーズにあればフレームの IPP を見ずに
 * 画素配列をそのまま書いたため、面内にずれた格子の SEG が元の位置から外れて入り、参照 SOP が表示中シリーズに無い
 * （別シリーズの）フレームは IPP が 5 mm 以内なら採用していた。
 *
 * <p>複数フレームの画像は、全フレームが同じ SOP Instance UID を持つ。SOP だけではスライスが決まらないので、
 * フレーム番号で当てる。番号が無ければ、同じ SOP のスライスのうち位置が合う 1 枚に当てる。
 */

export type Vec3 = readonly [number, number, number];

export type SegFramePlacement =
  | { z: number }
  | { reject: "otherSeries" | "positionMismatch" | "noPosition" | "frameNotShown" | "frameUnknown" };

/** 表示中の並びの SOP → フレーム番号（1 始まり。1 フレームの画像は 1）→ スライス index。 */
export type SopFrameIndex = ReadonlyMap<string, ReadonlyMap<number, number>>;

export function buildSopFrameIndex(slices: ReadonlyArray<{ sop: string | null; frameNumber: number | null }>): SopFrameIndex {
  const index = new Map<string, Map<number, number>>();
  slices.forEach(({ sop, frameNumber }, z) => {
    if (!sop) return;
    let frames = index.get(sop);
    if (!frames) index.set(sop, (frames = new Map()));
    frames.set(frameNumber ?? 1, z);
  });
  return index;
}

/**
 * IPP の一致の許容 [mm]。IPP は DS 値（16 文字）で丸められるので 0.01 mm を下限に、画素間隔の 5% を上限の目安にする
 * （丸め誤差は吸収し、1 画素以上のずれ（100%）は確実に弾く）。画素間隔が取れなければ 0.01 mm。
 */
export function ippToleranceMm(rowSpacing: number | null | undefined, colSpacing: number | null | undefined): number {
  const pos = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
  const r = pos(rowSpacing), c = pos(colSpacing);
  const minSp = r !== null && c !== null ? Math.min(r, c) : (r ?? c);
  return Math.max(0.01, minSp !== null ? minSp * 0.05 : 0);
}

const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/**
 * @param referencedSop フレームの参照 SOP Instance UID（DerivationImageSequence。無ければ null）
 * @param frameIpp      フレームの IPP（PlanePositionSequence。無ければ null）
 * @param sopIndex      表示中シリーズの SOP・フレーム番号 → スライス index
 * @param ippOfZ        スライス index → そのスライスの IPP（取れなければ null。XA など幾何の無い画像）
 * @param count         スライス数
 * @param tolMm         IPP の一致の許容（{@link ippToleranceMm}）
 * @param strict        true: SEG の取り込み（上のとおり厳密に）。false: 保存済みマスクの復元（寛容な対応づけ:
 *                      SOP（とフレーム番号）が一致すれば IPP は見ず、無ければ IPP 最近傍 {@link LENIENT_IPP_MM} 以内。
 *                      シリーズを取り込み直して SOP が変わっても IPP で復元できるようにするため）
 * @param frameNumber   フレームの参照フレーム番号（ReferencedFrameNumber。1 始まり。記録が無ければ null）
 * @param fits          格子の向き・大きさが違うフレーム（`segRegrid`）: そのスライスの面に載るか。原点どうしは
 *                      一致しないので、IPP の比較の代わりにこれを使う（strict のときだけ）
 */
export function placeSegFrame(
  referencedSop: string | null,
  frameIpp: Vec3 | null,
  sopIndex: SopFrameIndex,
  ippOfZ: (z: number) => Vec3 | null,
  count: number,
  tolMm: number,
  strict = true,
  frameNumber: number | null = null,
  fits?: (z: number) => boolean,
): SegFramePlacement {
  const frames = referencedSop ? sopIndex.get(referencedSop) : undefined;
  const only = frames?.size === 1 ? frames.values().next().value : undefined;
  const atPosition = (): number[] =>
    [...(frames?.values() ?? [])].filter((z) => {
      if (fits) return fits(z);
      const p = ippOfZ(z);
      return !!p && !!frameIpp && dist(p, frameIpp) <= tolMm;
    });
  if (!strict) {
    if (frames) {
      if (frameNumber !== null) {
        const z = frames.get(frameNumber);
        if (z !== undefined) return { z };
      } else {
        if (only !== undefined) return { z: only };
        // 番号の無い保存が複数フレームの画像にある: 位置で 1 枚に決まればそこ。決まらなければ従来どおり最後のスライス
        const at = atPosition();
        return { z: at.length === 1 ? at[0] : Math.max(...frames.values()) };
      }
    }
    return nearestWithin(frameIpp, ippOfZ, count, LENIENT_IPP_MM);
  }
  if (referencedSop) {
    // 参照 SOP があるのに表示中シリーズに無い = 別シリーズの SEG。IPP の近さで拾わない。
    if (!frames) return { reject: "otherSeries" };
    let z = frameNumber !== null ? frames.get(frameNumber) : only;
    if (z === undefined) {
      if (frameNumber !== null) return { reject: "frameNotShown" };
      if (!frameIpp || ![...frames.values()].some((k) => ippOfZ(k))) return { reject: "frameUnknown" };
      const at = atPosition();
      if (at.length !== 1) return { reject: at.length ? "frameUnknown" : "positionMismatch" };
      z = at[0];
    }
    const imageIpp = ippOfZ(z);
    // どちらかの IPP が無ければ（XA など）SOP だけで受理する。
    const off = fits ? !fits(z) : !!frameIpp && !!imageIpp && dist(frameIpp, imageIpp) > tolMm;
    if (off) return { reject: "positionMismatch" };
    return { z };
  }
  if (fits) {
    for (let z = 0; z < count; z++) if (fits(z)) return { z };
    return { reject: "positionMismatch" };
  }
  const near = nearestWithin(frameIpp, ippOfZ, count, tolMm);
  return "reject" in near && frameIpp ? { reject: "positionMismatch" } : near;
}

/** 保存済みマスクの復元で使う、IPP 最近傍の許容 [mm]（従来値）。 */
export const LENIENT_IPP_MM = 5;

function nearestWithin(frameIpp: Vec3 | null, ippOfZ: (z: number) => Vec3 | null, count: number, tolMm: number): SegFramePlacement {
  if (!frameIpp) return { reject: "noPosition" };
  let best = -1;
  let bestDist = Infinity;
  for (let z = 0; z < count; z++) {
    const p = ippOfZ(z);
    if (!p) continue;
    const d = dist(p, frameIpp);
    if (d < bestDist) {
      bestDist = d;
      best = z;
    }
  }
  return best >= 0 && bestDist <= tolMm ? { z: best } : { reject: "noPosition" };
}

/** 拒否の集計（フレーム数）。 */
export interface SegRejectCounts {
  otherSeries: number;
  positionMismatch: number;
  noPosition: number;
  /** 参照フレーム番号のフレームが、表示中の並びに無い（別の時相など）。 */
  frameNotShown: number;
  /** 複数フレームの画像を参照していて、番号も位置もどのフレームかを決めない。 */
  frameUnknown: number;
  /** rows/columns が表示中シリーズと違い、位置・向き・画素間隔の記録が無くて当てられない（SEG 1 件につき 1）。 */
  sizeMismatch: number;
  /** 90 度単位の回転・反転ではない向き。 */
  oblique: number;
  /** 行列数・画素間隔などが違い、基準座標系が同じと確かめられない。 */
  otherSpace: number;
  /** 塗りが表示中の画像の外にはみ出す。 */
  outside: number;
  /** 画像の画素に当てると塗りが残らない。 */
  vanished: number;
  /** 位置のずれが画素の整数個ではない。 */
  notInteger: number;
  /** 位置だけがずれていて、基準座標系が同じと確かめられない。 */
  shiftOtherSpace: number;
}

export const emptyRejectCounts = (): SegRejectCounts => ({
  otherSeries: 0, positionMismatch: 0, noPosition: 0, frameNotShown: 0, frameUnknown: 0, sizeMismatch: 0,
  oblique: 0, otherSpace: 0, outside: 0, vanished: 0, notInteger: 0, shiftOtherSpace: 0,
});

export const totalRejected = (c: SegRejectCounts): number => Object.values(c).reduce((a: number, b: number) => a + b, 0);
