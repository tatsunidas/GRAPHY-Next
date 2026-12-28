import type { ViewerSrMeasurementGroup } from "./viewerCommands";

/**
 * SR の計測 1 つを backend へ送る形にする。
 *
 * 単位の省略は **null のまま送る**（backend が種別ごとの既定の単位を入れる）。ここで "mm" を補うと、
 * 体積・線量・割合・スコアまで mm と書かれてしまう。
 */
export function srMeasurementPayload(m: ViewerSrMeasurementGroup["measurements"][number]) {
  return {
    type: m.type,
    value: m.value,
    unit: m.unit ?? null,
    name: m.name ?? null,
  };
}

/**
 * SR の計測グループ 1 つを backend へ送る形にする。
 *
 * `frameNumber`・`shape` は省略を **null のまま送る**（値の検査は backend。多フレームの何番目か・図形の座標を
 * ここで補ったり落としたりしない）。`seriesInstanceUid` の省略は表示中シリーズだが、**別シリーズの UID は補わない**
 * （SOP が無いときは画像参照なしの計測グループになる）。
 */
export function srGroupPayload(g: ViewerSrMeasurementGroup, ctx: { seriesUid: string }) {
  return {
    trackingId: g.trackingId,
    trackingUid: g.trackingUid ?? null,
    findingText: g.findingText ?? null,
    seriesInstanceUid: g.seriesInstanceUid ?? ctx.seriesUid,
    sopInstanceUid: g.sopInstanceUid ?? null,
    frameNumber: g.frameNumber ?? null,
    shape: g.shape ?? null,
    measurements: g.measurements.map(srMeasurementPayload),
  };
}
