/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 保存済みの塗り ROI を、表示中の画像の並びに戻してよいか決める（純関数）。
 *
 * 時相・チャンネルのあるシリーズは、どの時相も同じ患者座標を持つ。参照元の画像が表示中に無い面を位置の近さで
 * 当てると、別の時相の画像に載る。塗ったときの時相（の並び）を、参照元の SOP とフレーム番号から引く。
 */
import type { MaskFramesInput } from "./maskFrames";

/** シリーズの中の 1 つの並び（チャンネル c・時相 t。z 順）。 */
export interface StackPlace {
  c: number;
  t: number;
}

export interface PlacedStack extends StackPlace {
  slices: ReadonlyArray<{ sop: string | null; frameNumber: number | null }>;
}

/**
 * このマスクが載っている並び。どの並びか決められなければ null（従来の対応づけに任せる。シリーズを取り込み直して
 * SOP が変わった保存など）。
 *
 * @param origin 塗ったときの並びの記録。参照元から決まらないときだけ使う
 */
export function placeOfMask(
  input: MaskFramesInput,
  stacks: ReadonlyArray<PlacedStack>,
  origin?: { c?: unknown; t?: unknown },
): StackPlace | null {
  for (const frame of input.segments.flatMap((s) => s.frames)) {
    const sop = frame.referencedSopInstanceUid;
    if (!sop) continue;
    const numbers = frame.referencedFrameNumbers;
    const hits = stacks.filter((s) =>
      s.slices.some((i) => i.sop === sop && (!numbers?.length || numbers.includes(i.frameNumber ?? 1))));
    // 1 つに決まらない（全時相が 1 つのファイルにあり、番号の無い保存）ときは、記録した並びを見る
    if (hits.length === 1) return { c: hits[0].c, t: hits[0].t };
  }
  const at = stacks.find((s) => s.c === origin?.c && s.t === origin?.t);
  return at ? { c: at.c, t: at.t } : null;
}
