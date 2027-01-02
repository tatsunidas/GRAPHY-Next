/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * ROI 統計 → CSV。純関数（`fw/roi-stats-design.md` §6.2）。
 *
 * <p>`fw/roi-manager-design.md` §6 の「CSV / 統計」が未実装のまま残っていた枠を埋める。
 *
 * <h3>決めたこと</h3>
 * <ul>
 *   <li><b>単位は列名に入れる</b>（`mean[HU]`）。セルに単位を混ぜると表計算で数値にならない。</li>
 *   <li><b>列は固定</b>。ROI の種別で列を出し分けると、表計算で縦に並べたとき列がずれる。
 *       出せない値は<b>空セル</b>にする（`0` で埋めない＝「測っていない」と「0 だった」を区別する）。</li>
 *   <li><b>面積と使用画素数は別の列</b>。面積はメッシュ、統計はラスタ画素なので同じ量ではない
 *       （§4.2）。片方だけ出すと、読んだ人がもう片方を推測して間違える。</li>
 *   <li>BOM を付ける。付けないと Excel が UTF-8 の日本語ラベルを化けさせる。</li>
 * </ul>
 */
import type { RoiStatsResult } from "./roiStats";
import type { MaskStatsResult } from "./roi3d";
import { FUSION_CSV_HEADER, fusionCsvCells, type FusionMeasureInfo } from "./fusionMeasureContext";

export interface RoiStatsCsvRow {
  index: number;
  label: string;
  tool: string;
  stats: RoiStatsResult | undefined;
  /** マスク（3D ROI）の行。あれば `stats` の代わりにこちらを出す（kind=volume）。 */
  mask?: MaskStatsResult;
  /** 差分・乗算の Fusion の背景を測った行。1 行でもあれば末尾に `measuredOn` 等の 3 列を足す（無ければ列自体を出さない）。 */
  fusion?: FusionMeasureInfo;
}

/** 値の単位（複数 ROI で混在し得るので、代表を 1 つ選んで列名に入れる）。 */
export function csvValueUnit(rows: ReadonlyArray<RoiStatsCsvRow>): string {
  const units = new Set<string>();
  for (const r of rows) {
    const unit = r.mask ? r.mask.values?.unit : r.stats?.values?.unit;
    if (unit) units.add(unit);
  }
  if (units.size === 1) return [...units][0];
  // 混在（PET と CT を並べた等）なら列名では断定せず、単位列を別に立てる。
  return units.size === 0 ? "" : "mixed";
}

/**
 * 表計算ソフトが数式として読む文字で始まる文字列は、先頭に `'` を付ける。数値に読める文字列（`-80`・`1.5e-3`）と
 * 数値は変えない。
 */
export function neutralizeFormula(s: string): string {
  return /^[=+\-@\t\r]/.test(s) && !/^[+-]?((\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?|Infinity)$/.test(s) ? `'${s}` : s;
}

/** CSV の 1 セル。数式対策をして、`,` `"` 改行を含むときだけ引用する。 */
export function cell(v: string | number | undefined | null): string {
  if (v === undefined || v === null) return "";
  const s = typeof v === "number" ? String(v) : neutralizeFormula(v);
  if (!/[",\n\r]/.test(s)) return s;
  return `"${s.replace(/"/g, '""')}"`;
}

/** 余白の画素の列（画素数と、値の統計から除いたか）。 */
export const PADDING_CSV_HEADER = ["paddingPixels", "paddingExcluded"] as const;

/** 点の位置の列（患者座標 LPS と、画像の左上隅を原点にした面内の位置。互いに別物）。 */
export const POINT_POSITION_CSV_HEADER = ["lpsX[mm]", "lpsY[mm]", "lpsZ[mm]", "planeX[mm]", "planeY[mm]", "planeCalibration"] as const;

function pointPositionCells(stats: RoiStatsResult | undefined): string[] {
  const g = stats?.geometry;
  if (!stats || g?.kind !== "point") return ["", "", "", "", "", ""];
  const l = g.positionLps;
  const p = g.planePosMm;
  return [n(l?.[0]), n(l?.[1]), n(l?.[2]), n(p?.[0]), n(p?.[1]), p ? (stats.spatialCalibration ?? "") : ""];
}

export const SHAPE_CSV_HEADER = ["minWidth[mm]", "areaDiameter[mm]", "perimeterDiameter[mm]"] as const;

const n = (v: number | undefined): string => (v === undefined || !Number.isFinite(v) ? "" : String(v));

/**
 * CSV 本文（BOM 無し）。行は渡された順。
 *
 * <p>長さの単位は「校正できていれば mm、できていなければ px」で ROI ごとに違い得るので、
 * `lengthUnit` 列で ROI ごとに示す（列名に埋めると嘘になる）。
 */
export function roiStatsToCsv(rows: ReadonlyArray<RoiStatsCsvRow>): string {
  const u = csvValueUnit(rows);
  const uSuffix = u && u !== "mixed" ? `[${u}]` : "";
  const header = [
    "#",
    "label",
    "tool",
    "kind",
    "area[mm2]",
    "area[px2]",
    "perimeter",
    "longAxis[mm]",
    "shortAxis[mm]",
    "lengthUnit",
    "samples",
    `mean${uSuffix}`,
    `sd${uSuffix}`,
    `min${uSuffix}`,
    `max${uSuffix}`,
    `median${uSuffix}`,
    `p5${uSuffix}`,
    `p95${uSuffix}`,
    `sum${uSuffix}`,
    "skewness",
    "kurtosis",
    "entropy",
    "valueUnit",
    "imageId",
    "warnings",
    // マスク用。既存の列の位置を変えないよう末尾に足す。
    "volume[mL]",
    "slices",
  ];
  // 既存の列は変えない。Fusion の背景を測った行がある書き出しにだけ、末尾に足す。
  const withFusion = rows.some((r) => r.fusion);
  if (withFusion) header.push(...FUSION_CSV_HEADER);
  // 点の位置。既存の列（Fusion の列を含む）の位置を変えないよう、いつも最後に足す。点以外・出せない値は空セル。
  header.push(...POINT_POSITION_CSV_HEADER);
  // 余白の画素がある書き出しにだけ、末尾に足す（無ければ列は今までと同じ）。
  const paddingOf = (r: RoiStatsCsvRow) =>
    r.mask ? { count: r.mask.paddingVoxels, excluded: r.mask.paddingExcluded } : { count: r.stats?.padding?.count, excluded: r.stats?.padding?.excluded };
  const withPadding = rows.some((r) => paddingOf(r).count);
  if (withPadding) header.push(...PADDING_CSV_HEADER);
  // 輪郭の径がある書き出しにだけ、いちばん後ろに足す（無ければ列は今までと同じ）。出せない行は空セル。
  const shapeOf = (r: RoiStatsCsvRow) => (r.mask ? undefined : r.stats?.geometry);
  const withShape = rows.some((r) => shapeOf(r)?.minWidthMm !== undefined);
  if (withShape) header.push(...SHAPE_CSV_HEADER);
  const shapeCells = (r: RoiStatsCsvRow): string => {
    if (!withShape) return "";
    const g = shapeOf(r);
    return "," + [n(g?.minWidthMm), n(g?.areaDiameterMm), n(g?.perimeterDiameterMm)].map(cell).join(",");
  };
  const paddingCells = (r: RoiStatsCsvRow): string => {
    if (!withPadding) return "";
    const p = paddingOf(r);
    return "," + [p.count ?? "", p.count ? String(!!p.excluded) : ""].map(cell).join(",");
  };
  const tail = (r: RoiStatsCsvRow): string =>
    (withFusion ? "," + fusionCsvCells(r.fusion).map(cell).join(",") : "") + "," + pointPositionCells(r.stats).map(cell).join(",") + paddingCells(r) + shapeCells(r);
  const lines = [header.map(cell).join(",")];
  for (const r of rows) {
    if (r.mask) {
      lines.push(maskRow(r.index, r.label, r.tool, r.mask) + tail(r));
      continue;
    }
    const g = r.stats?.geometry;
    const v = r.stats?.values;
    lines.push(
      [
        r.index,
        r.label,
        r.tool,
        g?.kind ?? "",
        n(g?.areaMm2),
        n(g?.areaPx2),
        n(g?.perimeterMm ?? g?.perimeterPx),
        n(g?.longAxisMm),
        n(g?.shortAxisMm),
        g ? (g.spatiallyCalibrated ? "mm" : "px") : "",
        n(g?.sampleCount),
        n(v?.mean),
        n(v?.sd),
        n(v?.min),
        n(v?.max),
        n(v?.median),
        n(v?.p5),
        n(v?.p95),
        n(v?.sum),
        n(v?.skewness),
        n(v?.kurtosis),
        n(v?.entropy),
        v?.unit ?? "",
        r.stats?.imageId ?? "",
        (r.stats?.warnings ?? []).join(" "),
        "",
        "",
      ]
        .map(cell)
        .join(",") + tail(r),
    );
  }
  return lines.join("\r\n");
}

function maskRow(index: number, label: string, tool: string, m: MaskStatsResult): string {
  const v = m.values;
  return [
    index,
    label,
    tool,
    "volume",
    "", "", "", "", "", "",
    n(m.voxels),
    n(v?.mean),
    n(v?.sd),
    n(v?.min),
    n(v?.max),
    n(v?.median),
    n(v?.p5),
    n(v?.p95),
    n(v?.sum),
    n(v?.skewness),
    n(v?.kurtosis),
    n(v?.entropy),
    v?.unit ?? "",
    m.imageId,
    m.warnings.join(" "),
    n(m.volumeMl),
    n(m.slices),
  ]
    .map(cell)
    .join(",");
}

/** ダウンロード用（Excel が UTF-8 を化けさせないよう BOM を付ける）。 */
export function roiStatsCsvBlobText(rows: ReadonlyArray<RoiStatsCsvRow>): string {
  return `﻿${roiStatsToCsv(rows)}\r\n`;
}
