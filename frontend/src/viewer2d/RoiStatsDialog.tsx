/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * ROI 計測結果ダイアログ（`fw/roi-stats-design.md` §6.2）。
 *
 * <p>ROI マネージャの Σ から開く。**統計を常に画像へ載せておかなくても値を見られる**ようにする、
 * というのがこの画面の役割。上段は一覧（CSV へそのまま出せる形）、下段は選択した 1 件の詳細
 * （面型はヒストグラム、開いた ROI は線プロファイル）。
 *
 * <p>🔴 **整形は `viewer/roiStatsText.ts` を通す**（ROI 脇の表示と同じ関数）。ここで独自に
 * 数字を整えると「脇の値とダイアログの値が違う」という、いちばん信用を落とす食い違いになる。
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useI18n } from "../i18n/i18n";
import { emitToast } from "../viewer/toast";
import { getRoiMaskMeta } from "../viewer/roiMaskStore";
import { buildRoiPixelDumpAsync, computeRoiStatsAsync } from "../viewer/roiStatsStore";
import { roiPixelDumpBlobText } from "../viewer/roiPixelDump";
import { roiStatsCsvBlobText, roiStatsToCsv, type RoiStatsCsvRow } from "../viewer/roiStatsCsv";
import {
  shapeDiameterParts,
  formatArea,
  formatLength,
  formatPadding,
  formatPixelCoord,
  formatNumber,
  formatValue,
  valueUnitLabel,
  formatLps,
  formatPlanePos,
} from "../viewer/roiStatsText";
import { ENTROPY_BINS, type RoiStatsResult, type RoiValueStats } from "../viewer/roiStats";
import { buildMaskVoxelDumpAsync, computeMaskStatsAsync, type MaskStatsResult } from "../viewer/roi3d";
import { meanTimesVolumeLabelKey, meanTimesVolumeUnit } from "../viewer/maskStatsCore";
import type { HistogramData } from "../viewer/histogram";
import { LoadingSpinner } from "../viewer/LoadingSpinner";
import { fusionMeasureForSeries, useFusionMeasure, type FusionMeasureInfo } from "../viewer/fusionMeasureContext";
import { seriesUidOf } from "../viewer/suvStore";
import { pooledInputsOf, pooledValueStats, sumAreaMm2 } from "../viewer/roiGroups";
import { compareRoiValues } from "../viewer/roiCompare";
import { RoiCompareSection } from "./RoiCompareSection";
import { compareCsv, pickComparePair, type CompareChoice } from "./roiCompareView";

const CHART_W = 520;
const CHART_H = 150;

export interface RoiStatsTarget {
  uid: string;
  tool: string;
  /** 既定は 2D の注釈 ROI。`mask` はマスク（3D ROI, segmentationId）。 */
  kind?: "roi" | "mask";
  /** マスクの表示名（注釈 ROI は roiMaskStore のラベルを使う）。 */
  label?: string;
  /** マスクの segmentationId。未指定は `uid` を使う（segment ごとに uid を分けるときに指定する）。 */
  maskId?: string;
  /** 指定するとマスクのうちその segment だけを対象にする（塗りの ROI 1 件）。 */
  segmentIndex?: number;
}

export function RoiStatsDialog({
  targets,
  initialUid,
  groupTitle,
  skippedSpheres = 0,
  compareUids,
  onClose,
}: {
  /** 対象 ROI（ROI マネージャに出ている順）。 */
  targets: RoiStatsTarget[];
  /** 開いた直後に詳細を出す ROI。 */
  initialUid?: string;
  /** グループの計測結果を開くとき、そのグループ名。あれば表の下に「グループ合算」を出す。 */
  groupTitle?: string;
  /** 範囲内のパラメトリック球の数。球は画素を持たず計測できないので、外れていることを明記する。 */
  skippedSpheres?: number;
  /** ROI マネージャで選んでいる ROI。ちょうど 2 件なら、比較の対象 A・参照 B の初期値にする。 */
  compareUids?: readonly string[];
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [stats, setStats] = useState<Record<string, RoiStatsResult>>({});
  const [busy, setBusy] = useState(false);
  const [maskStats, setMaskStats] = useState<Record<string, MaskStatsResult>>({});
  const [focus, setFocus] = useState<string | null>(initialUid ?? targets[0]?.uid ?? null);
  const [generation, setGeneration] = useState(0);
  const fusions = useFusionMeasure();

  // 一覧ぶんの統計。画素が未ロードのスライスもあるので非同期で読み込む。
  useEffect(() => {
    let cancelled = false;
    setBusy(true);
    (async () => {
      const out: Record<string, RoiStatsResult> = {};
      const outMask: Record<string, MaskStatsResult> = {};
      for (const target of targets) {
        // 詳細（ヒストグラム/プロファイル）は選択中の 1 件だけ作る。全件ぶん作ると重い。
        const detail = target.uid === focus;
        if (target.kind === "mask") {
          const m = await computeMaskStatsAsync(target.maskId ?? target.uid, {
            withHistogram: detail,
            segmentIndex: target.segmentIndex,
          });
          if (cancelled) return;
          if (m) outMask[target.uid] = m;
          continue;
        }
        const r = await computeRoiStatsAsync(target.uid, {
          withProfile: detail,
          withHistogram: detail,
          force: generation > 0,
        });
        if (cancelled) return;
        if (r) out[target.uid] = r;
      }
      if (cancelled) return;
      setStats(out);
      setMaskStats(outMask);
      setBusy(false);
    })().catch(() => {
      if (!cancelled) setBusy(false);
    });
    return () => {
      cancelled = true;
    };
  }, [targets, focus, generation]);

  const rows = useMemo<RoiStatsCsvRow[]>(
    () =>
      targets.map((target, i) => ({
        index: i + 1,
        label: targetLabel(target),
        tool: target.tool,
        stats: stats[target.uid],
        mask: maskStats[target.uid],
        fusion: fusionMeasureForSeries(seriesUidOf(stats[target.uid]?.imageId ?? maskStats[target.uid]?.imageId)),
      })),
    // fusions: 登録の変化で行（CSV）の Fusion 列も更新する
    [targets, stats, maskStats, fusions],
  );
  const fusionRows = rows.filter((r) => r.fusion);

  const [chosen, setChosen] = useState<{ a: string; b: string } | null>(null);
  // 初期値は開いたときの選択で決める（開いた後の選択の変化では動かさない）
  const [preselected] = useState<readonly string[]>(() => compareUids ?? []);
  const choices: CompareChoice[] = rows.map((r, i) => {
    const v = r.mask ? r.mask.values : r.stats?.values;
    return { uid: targets[i].uid, index: r.index, label: r.label || r.tool, value: v ? { mean: v.mean, unit: v.unit } : null };
  });
  const pair = pickComparePair(choices, chosen, preselected);
  const csvTail = pair ? `\r\n\r\n${compareCsv(pair.a, pair.b, compareRoiValues(pair.a.value, pair.b.value))}` : "";

  const copyCsv = useCallback(() => {
    navigator.clipboard
      ?.writeText(roiStatsToCsv(rows) + csvTail)
      .then(() => emitToast(t("roiStats.csvCopied")))
      .catch(() => emitToast(t("roiStats.csvFailed")));
  }, [rows, csvTail, t]);

  const saveCsv = useCallback(() => {
    const url = URL.createObjectURL(
      new Blob([roiStatsCsvBlobText(rows) + (csvTail ? `${csvTail.slice(2)}\r\n` : "")], { type: "text/csv;charset=utf-8" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "roi-stats.csv";
    a.click();
    URL.revokeObjectURL(url);
  }, [rows, csvTail]);

  const focused = focus ? stats[focus] : undefined;
  const focusedMask = focus ? maskStats[focus] : undefined;
  const focusTarget = targets.find((x) => x.uid === focus);
  const focusIsMask = focusTarget?.kind === "mask";
  // 画素ダンプは面型・点型・マスクだけ（線は双一次補間で画素ではない）。
  const dumpKind = focused?.geometry.kind;
  const dumpable = focusIsMask ? !!focusedMask && focusedMask.voxels > 0 : dumpKind === "area" || dumpKind === "point";

  const saveDump = useCallback(async () => {
    if (!focus || !dumpable) return;
    try {
      const idx = targets.findIndex((x) => x.uid === focus);
      if (focusIsMask) {
        const chunks = await buildMaskVoxelDumpAsync(
          focusTarget?.maskId ?? focus,
          targetLabel(targets[idx]),
          focusTarget?.segmentIndex,
          fusionMeasureForSeries(seriesUidOf(focusedMask?.imageId)),
        );
        if (!chunks) {
          emitToast(t("roiStats.dumpPixelsFailed"));
          return;
        }
        downloadCsv(chunks, `mask-voxels-${idx + 1}.csv`);
        return;
      }
      const label = getRoiMaskMeta(focus)?.label ?? "";
      const d = await buildRoiPixelDumpAsync(focus, label);
      if (!d) {
        emitToast(t("roiStats.dumpPixelsFailed"));
        return;
      }
      downloadCsv([roiPixelDumpBlobText(d.rows, { ...d, fusion: fusionMeasureForSeries(seriesUidOf(d.imageId)) })], `roi-pixels-${idx + 1}.csv`);
    } catch {
      emitToast(t("roiStats.dumpPixelsFailed"));
    }
  }, [focus, focusIsMask, dumpable, targets, t]);

  return (
    <div style={backdrop} onClick={onClose}>
      <div style={dialog} onClick={(e) => e.stopPropagation()} data-testid="roi-stats-dialog">
        <div style={dlgHead}>
          <strong style={{ fontSize: 13 }}>{t("roiStats.title")}</strong>
          <span style={{ flex: 1 }} />
          {busy && <LoadingSpinner size={14} />}
          <button onClick={() => setGeneration((g) => g + 1)} style={hbtn} title={t("roiStats.recompute")}>⟳</button>
          <button onClick={copyCsv} style={hbtn} title={t("roiStats.copyCsv")}>⧉ CSV</button>
          <button onClick={saveCsv} style={hbtn} title={t("roiStats.saveCsv")}>⬇ CSV</button>
          <button
            onClick={saveDump}
            disabled={!dumpable}
            style={{ ...hbtn, opacity: dumpable ? 1 : 0.4, cursor: dumpable ? "pointer" : "not-allowed" }}
            title={
              focusIsMask
                ? t("roiStats.dumpVoxels")
                : dumpable
                  ? t("roiStats.dumpPixels")
                  : t("roiStats.dumpPixelsUnsupported")
            }
            data-testid="roi-stats-dump"
          >
            {t("roiStats.dumpPixelsBtn")}
          </button>
          <button onClick={onClose} style={hbtn} title={t("common.close")}>×</button>
        </div>

        {fusionRows.length > 0 && (
          <div style={fusionWarnBox} data-testid="roi-stats-fusion-warn">
            ⚠ {t("roiStats.fusionWarn", {
              blend: t(`fusion.blend.name.${fusionRows[0].fusion!.blend}`),
              fg: fusionRows[0].fusion!.foregroundLabel,
            })}
          </div>
        )}

        {skippedSpheres > 0 && (
          <div style={{ ...detailLine, ...dim, padding: "4px 12px" }} data-testid="roi-stats-skipped-spheres">
            {t("roiStats.skippedSpheres", { n: skippedSpheres })}
          </div>
        )}

        {targets.length === 0 ? (
          <div style={{ padding: 16, color: "#5a6672" }}>{t("roiStats.empty")}</div>
        ) : (
          <>
            <div style={tableWrap}>
              <table style={table}>
                <thead>
                  <tr>
                    <th style={th}>#</th>
                    <th style={th}>{t("roiMgr.label")}</th>
                    <th style={th}>{t("roiStats.col.size")}</th>
                    <th style={thNum}>{t("roiStats.mean")}</th>
                    <th style={thNum}>SD</th>
                    <th style={thNum}>{t("roiStats.min")}</th>
                    <th style={thNum}>{t("roiStats.max")}</th>
                    <th style={thNum}>{t("roiStats.n")}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => {
                    const s = r.stats;
                    const m = r.mask;
                    const v = m ? m.values : s?.values;
                    const uid = targets[i].uid;
                    const size = m
                      ? (m.volumeMl === undefined ? "—" : `${formatNumber(m.volumeMl)} mL`)
                      : s ? (s.geometry.kind === "area" ? formatArea(s) : formatLength(s)) : null;
                    return (
                      <tr
                        key={uid}
                        onClick={() => setFocus(uid)}
                        style={{ ...tr, ...(uid === focus ? trFocused : null) }}
                      >
                        <td style={td}>{r.index}</td>
                        <td style={td}>{r.label || targets[i].tool}</td>
                        <td style={td}>{size ?? "—"}</td>
                        <td style={tdNum}>{v ? formatNumber(v.mean) : "—"}</td>
                        <td style={tdNum}>{v ? formatNumber(v.sd) : "—"}</td>
                        <td style={tdNum}>{v ? formatNumber(v.min) : "—"}</td>
                        <td style={tdNum}>{v ? formatNumber(v.max) : "—"}</td>
                        <td style={tdNum}>{m ? m.voxels : s ? s.geometry.sampleCount : "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {groupTitle !== undefined && <GroupSummary title={groupTitle} rows={rows} />}

            {pair && <RoiCompareSection choices={choices} a={pair.a} b={pair.b} onChange={setChosen} />}

            <div style={detailBox}>
              {focusIsMask ? (
                focusedMask ? <MaskDetail stats={focusedMask} /> : <span style={dim}>—</span>
              ) : focused ? (
                <Detail stats={focused} />
              ) : (
                <span style={dim}>—</span>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * グループの合算。合計面積と、全画素を 1 つの集団とみなした平均 ± SD。
 * 🔴 単位が混ざる（HU と SUV など）ときは合算せず理由を出す。面積の無い ROI は 0 で埋めず件数で示す。
 */
function GroupSummary({ title, rows }: { title: string; rows: RoiStatsCsvRow[] }) {
  const { t } = useI18n();
  const area = sumAreaMm2(rows.map((r) => r.stats?.geometry.areaMm2));
  const withValues = pooledInputsOf(rows);
  const pooled = pooledValueStats(withValues);
  return (
    <div style={detailBox} data-testid="roi-group-summary">
      <div style={{ ...detailLine, fontWeight: 600 }}>{t("roiStats.group.title")}: {title}</div>
      <div style={detailLine}>
        {t("roiStats.group.rois")}: {rows.length}
        {area.counted > 0 && (
          <> / {t("roiStats.group.area")}: {formatNumber(area.sum)} mm²{area.missing > 0 ? ` ${t("roiStats.group.areaPartial", { counted: area.counted, missing: area.missing })}` : ""}</>
        )}
      </div>
      {pooled ? (
        <div style={detailLine}>
          {t("roiStats.group.pooled")}: {formatNumber(pooled.mean)} ± {formatNumber(pooled.sd)} {valueUnitLabel(pooled.unit, t)} / {t("roiStats.n")}: {pooled.n}
        </div>
      ) : (
        <div style={{ ...detailLine, ...dim }}>{t(withValues.length === 0 ? "roiStats.group.noValues" : "roiStats.group.mixedUnit")}</div>
      )}
    </div>
  );
}

/** 選択した 1 件の詳細。 */
function Detail({ stats }: { stats: RoiStatsResult }) {
  const fusionInfo = useFusionOf(stats.imageId);
  const { t } = useI18n();
  const g = stats.geometry;
  const v = stats.values;
  const size = g.kind === "area" ? formatArea(stats) : formatLength(stats);

  const geomParts: string[] = [];
  if (size) geomParts.push(`${t(g.kind === "area" ? "roiStats.area" : "roiStats.length")}: ${size}`);
  // プローブは「どの画素を読んだか」＝座標が本体。ROI 脇の表示と同じ整形を通す。
  const coord = g.kind === "point" ? formatPixelCoord(g) : null;
  if (coord) geomParts.push(`${t("roiStats.coord")}: ${coord}`);
  if (g.kind === "point") {
    // 患者座標（向き・位置のある画像だけ）と、画像の左上隅を原点にした面内の位置（画素間隔のある画像だけ）。別物なので並べて出す。
    const lps = formatLps(g);
    if (lps) geomParts.push(`${t("roiStats.lps")}: ${lps}`);
    const pl = formatPlanePos(stats);
    if (pl) geomParts.push(`${t("roiStats.planePos")}: ${pl}`);
  }
  if (g.kind === "area") {
    const per = formatLength(stats);
    if (per) geomParts.push(`${t("roiStats.perimeter")}: ${per}`);
  }
  if (g.longAxisMm !== undefined && g.shortAxisMm !== undefined) {
    geomParts.push(`${t("roiStats.axes")}: ${formatNumber(g.longAxisMm)} × ${formatNumber(g.shortAxisMm)} mm`);
  }
  geomParts.push(...shapeDiameterParts(g, t));
  geomParts.push(`${t("roiStats.n")}: ${g.sampleCount}`);

  return (
    <>
      <div style={detailLine}>{geomParts.join(" / ")}</div>
      <ValueLine v={v} />
      <PaddingLine count={stats.padding?.count} excluded={stats.padding?.excluded} />

      {stats.profile ? (
        <LineChart
          xs={stats.profile.distance}
          ys={stats.profile.values}
          xLabel={stats.profile.distanceUnit}
          yLabel={valueUnitLabel(v?.unit ?? "", t)}
        />
      ) : stats.histogram ? (
        <Histogram
          counts={stats.histogram.counts}
          binStart={stats.histogram.binStart}
          binWidth={stats.histogram.binWidth}
          yLabel={valueUnitLabel(v?.unit ?? "", t)}
        />
      ) : null}

      <div style={{ ...detailLine, ...dim }}>
        {t(fusionInfo ? "roiStats.sourceBackground" : "roiStats.source", { imageId: shortImageId(stats.imageId) })}
      </div>
      {stats.warnings.length > 0 && (
        <div style={{ ...detailLine, color: "#b26a00" }}>
          {stats.warnings.map((w) => t(`roiStats.warn.${w}`)).join(" / ")}
        </div>
      )}
    </>
  );
}

/** 値の要約の 1 行（2D の ROI とマスクで共通）。 */
function ValueLine({ v }: { v: RoiValueStats | undefined }) {
  const { t } = useI18n();
  if (!v) return <div style={{ ...detailLine, ...dim }}>{t("roiStats.noValues")}</div>;
  return (
    <div style={detailLine}>
      {`n=${v.n}  ${t("roiStats.mean")} ${formatValue(v.mean, v.unit, t)}  SD ${formatNumber(v.sd)}  `}
      {`${t("roiStats.median")} ${formatNumber(v.median)}  p5 ${formatNumber(v.p5)}  p95 ${formatNumber(v.p95)}  `}
      {`${t("roiStats.skewness")} ${formatNumber(v.skewness)}  ${t("roiStats.kurtosis")} ${formatNumber(v.kurtosis)}  `}
      {`${t("roiStats.entropy")} ${formatNumber(v.entropy)}`}
      <span style={dim}> ({t("roiStats.bins", { n: ENTROPY_BINS })})</span>
    </div>
  );
}

/** ROI の中の余白の画素の数（値に含むか、除いたか）。 */
function PaddingLine({ count, excluded }: { count: number | undefined; excluded: boolean | undefined }) {
  const { t } = useI18n();
  const text = formatPadding(count, excluded, t);
  return text ? <div style={{ ...detailLine, color: "#b26a00" }} data-testid="roi-stats-padding">{text}</div> : null;
}

/** マスク（3D ROI）の詳細。体積は Σ³ と同じ求め方、値の要約は 2D と同じ関数。 */
function MaskDetail({ stats }: { stats: MaskStatsResult }) {
  const fusionInfo = useFusionOf(stats.imageId);
  const { t } = useI18n();
  const v = stats.values;
  const [cx, cy, cz] = stats.voxelMm;
  const tlgKey = meanTimesVolumeLabelKey(stats.unit);
  const parts = [
    `${t("roiMgr.statVol")}: ${stats.volumeMl === undefined || stats.volumeMm3 === undefined ? "—" : `${formatNumber(stats.volumeMl)} mL (${formatNumber(stats.volumeMm3, 1)} mm³)`}`,
    `${t("roiMgr.statVoxels")}: ${stats.voxels}`,
    `${t("roiMgr.statSlices")}: ${stats.slices}`,
    `${t("roiStats.voxelSize")}: ${formatNumber(cx, 3)} × ${formatNumber(cy, 3)} × ${cz === null ? "?" : formatNumber(cz, 3)} mm`,
  ];
  return (
    <>
      <div style={detailLine}>{parts.join(" / ")}</div>
      <ValueLine v={v} />
      <PaddingLine count={stats.paddingVoxels} excluded={stats.paddingExcluded} />
      {tlgKey && stats.meanTimesVolumeMl !== undefined && (
        <div style={detailLine}>{`${t(tlgKey)}: ${formatNumber(stats.meanTimesVolumeMl)} ${meanTimesVolumeUnit(stats.unit)}`}</div>
      )}
      {stats.histogram && <HistogramOf h={stats.histogram} unit={v?.unit ?? stats.unit} />}
      <div style={{ ...detailLine, ...dim }}>
        {t(fusionInfo ? "roiStats.sourceBackground" : "roiStats.source", { imageId: shortImageId(stats.imageId) })}
      </div>
      {stats.warnings.length > 0 && (
        <div style={{ ...detailLine, color: "#b26a00" }}>
          {stats.warnings.map((w) => t(`roiStats.warn.${w}`)).join(" / ")}
        </div>
      )}
    </>
  );
}

function HistogramOf({ h, unit }: { h: HistogramData; unit: string }) {
  const { t } = useI18n();
  return <Histogram counts={h.counts} binStart={h.binStart} binWidth={h.binWidth} yLabel={valueUnitLabel(unit, t)} />;
}

function targetLabel(target: RoiStatsTarget | undefined): string {
  if (!target) return "";
  return target.kind === "mask" ? (target.label ?? "") : (getRoiMaskMeta(target.uid)?.label ?? "");
}

function downloadCsv(chunks: string[], filename: string): void {
  const url = URL.createObjectURL(new Blob(chunks, { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/** imageId は長い URL なので、末尾（SOP とフレーム）だけ見せる。 */
/** この画像（ROI が載っている背景）が、差分・乗算の Fusion の背景になっているか。 */
function useFusionOf(imageId: string | undefined): FusionMeasureInfo | undefined {
  useFusionMeasure(); // 登録の変化で再描画する
  return imageId ? fusionMeasureForSeries(seriesUidOf(imageId)) : undefined;
}

function shortImageId(id: string): string {
  const m = /instances\/([^/?&]+)/.exec(id);
  const frame = /frame=(\d+)/.exec(id);
  const sop = m ? m[1] : id.slice(-24);
  return frame ? `${sop} (frame ${frame[1]})` : sop;
}

/** 依存ライブラリ無しの棒グラフ（`RoiHistogramChart` と同じ様式）。 */
function Histogram({
  counts,
  binStart,
  binWidth,
  yLabel,
}: {
  counts: number[];
  binStart: number;
  binWidth: number;
  yLabel: string;
}) {
  const peak = Math.max(1, ...counts);
  const bw = CHART_W / Math.max(1, counts.length);
  return (
    <svg width={CHART_W} height={CHART_H} style={chart}>
      {counts.map((c, i) =>
        c <= 0 ? null : (
          <rect
            key={i}
            x={i * bw}
            y={CHART_H - (c / peak) * (CHART_H - 18)}
            width={Math.max(1, bw)}
            height={(c / peak) * (CHART_H - 18)}
            fill="#2d7ff9"
            opacity={0.75}
          />
        ),
      )}
      <text x={2} y={12} fontSize={10} fill="#5a6672">
        {formatNumber(binStart)} {yLabel}
      </text>
      <text x={CHART_W - 2} y={12} fontSize={10} fill="#5a6672" textAnchor="end">
        {formatNumber(binStart + binWidth * counts.length)} {yLabel}
      </text>
    </svg>
  );
}

/** 線プロファイル（距離 - 値）。値の点検ダイアログの時間曲線も、これを使う。 */
export function LineChart({
  xs,
  ys,
  xLabel,
  yLabel,
}: {
  xs: Float32Array;
  ys: Float32Array;
  xLabel: string;
  yLabel: string;
}) {
  const path = useMemo(() => {
    if (!xs.length) return "";
    let minY = Infinity;
    let maxY = -Infinity;
    for (const y of ys) {
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const spanY = maxY - minY || 1;
    const spanX = xs[xs.length - 1] - xs[0] || 1;
    const pts: string[] = [];
    for (let i = 0; i < xs.length; i++) {
      const px = ((xs[i] - xs[0]) / spanX) * CHART_W;
      const py = 16 + (1 - (ys[i] - minY) / spanY) * (CHART_H - 24);
      pts.push(`${i === 0 ? "M" : "L"}${px.toFixed(1)},${py.toFixed(1)}`);
    }
    return pts.join(" ");
  }, [xs, ys]);

  return (
    <svg width={CHART_W} height={CHART_H} style={chart}>
      <path d={path} fill="none" stroke="#2d7ff9" strokeWidth={1.2} />
      <text x={2} y={12} fontSize={10} fill="#5a6672">
        {yLabel}
      </text>
      <text x={CHART_W - 2} y={CHART_H - 2} fontSize={10} fill="#5a6672" textAnchor="end">
        {formatNumber(xs[xs.length - 1] ?? 0)} {xLabel}
      </text>
    </svg>
  );
}

const backdrop: React.CSSProperties = {
  position: "fixed", inset: 0, background: "rgba(0,0,0,0.35)", zIndex: 1000,
  display: "flex", alignItems: "center", justifyContent: "center",
};
const dialog: React.CSSProperties = {
  width: 600, maxHeight: "85vh", overflowY: "auto", background: "#fff",
  borderRadius: 8, boxShadow: "0 8px 32px rgba(0,0,0,0.25)", fontSize: 12,
  display: "flex", flexDirection: "column",
};
const dlgHead: React.CSSProperties = { display: "flex", alignItems: "center", gap: 4, padding: "8px 10px", borderBottom: "1px solid #e6eaee" };
const hbtn: React.CSSProperties = { border: "1px solid #cdd5de", borderRadius: 5, background: "#fff", cursor: "pointer", fontSize: 12, padding: "1px 7px" };
const tableWrap: React.CSSProperties = { maxHeight: 220, overflow: "auto" };
const table: React.CSSProperties = { width: "100%", borderCollapse: "collapse", fontSize: 12 };
const th: React.CSSProperties = { textAlign: "left", padding: "4px 6px", borderBottom: "1px solid #e6eaee", color: "#5a6672", position: "sticky", top: 0, background: "#fff" };
const thNum: React.CSSProperties = { ...th, textAlign: "right" };
const tr: React.CSSProperties = { cursor: "pointer" };
const trFocused: React.CSSProperties = { background: "#eef5ff" };
const td: React.CSSProperties = { padding: "3px 6px", borderBottom: "1px solid #f1f4f7", whiteSpace: "nowrap" };
const tdNum: React.CSSProperties = { ...td, textAlign: "right", fontVariantNumeric: "tabular-nums" };
const detailBox: React.CSSProperties = { padding: "8px 10px", borderTop: "1px solid #e6eaee", display: "flex", flexDirection: "column", gap: 4 };
const detailLine: React.CSSProperties = { color: "#33404d", lineHeight: 1.5 };
const fusionWarnBox: React.CSSProperties = {
  margin: "6px 12px 0", padding: "6px 10px", border: "1px solid #e0b25a", background: "#fff6e0",
  color: "#7a4b00", fontSize: 12, lineHeight: 1.5, borderRadius: 4,
};
const dim: React.CSSProperties = { color: "#8a95a1" };
const chart: React.CSSProperties = { background: "#f7f9fb", borderRadius: 4, maxWidth: "100%" };
