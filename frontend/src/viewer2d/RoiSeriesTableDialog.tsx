/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 「複数シリーズの表」。同じ ROI の組を、同じ患者の検査のシリーズ（開いていなくてよい）の患者の同じ場所に当てて表にする。
 * 元の ROI は増やさない。組み立ては `roiSeriesTableRun`。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { fetchSeries, type Series, type Study } from "../api";
import { fetchStudiesOfNameWithoutId, fetchStudiesOfPatient } from "../patientStudies";
import { useI18n } from "../i18n/i18n";
import { formatDicomDate } from "../i18n/dateFormat";
import { emitToast } from "../viewer/toast";
import { viewerOverlayProps } from "../viewer/viewerOverlay";
import { LoadingSpinner } from "../viewer/LoadingSpinner";
import { isNonImageSeries } from "../viewer/seriesRenderable";
import type { ViewerMode } from "../viewer/imageId";
import type { RoiCompareMetric } from "../viewer/roiCompare";
import { formatNumber, valueUnitLabel } from "../viewer/roiStatsText";
import { getRoiStatsDisplay } from "../viewer/roiStatsDisplay";
import { readRoiSources, type RoiSource } from "./roiSeriesRoi";
import { roiSeriesTableCsv, runRoiSeriesTable, type TableCell, type TableResult, type TableSeries } from "./roiSeriesTableRun";
import { compareNoticeKeys } from "./roiCompareView";

/** 画面に出ているシリーズ（患者の特定と「開いている」の表示に使う）。 */
export interface ShownSeries {
  patientKey: string;
  seriesUid: string;
  study?: Study;
}

const VALUE_KEYS = ["mean", "sd", "min", "max", "median", "n", "area"] as const;
type ValueKey = (typeof VALUE_KEYS)[number];

interface Listed extends TableSeries {
  modality: string;
  study: Study;
}

export function seriesLabelOf(s: Series): string {
  return `#${s.seriesNumber ?? "?"} ${s.modality ?? ""} ${s.seriesDescription ?? ""}`.trim();
}

async function studiesOfPatient(study: Study): Promise<Study[]> {
  if (study.patientId) return fetchStudiesOfPatient(study.patientId);
  if (study.patientName) return fetchStudiesOfNameWithoutId(study.patientName);
  return [study];
}

export function RoiSeriesTableDialog({
  mode,
  patientKey,
  shownSeries,
  roiUids,
  preselected,
  onClose,
}: {
  mode: ViewerMode;
  /** 表を作る患者。 */
  patientKey: string;
  shownSeries: ReadonlyArray<ShownSeries>;
  /** この患者の面の ROI（一覧の順）。 */
  roiUids: string[];
  /** ROI マネージャで選んでいる ROI。あれば、最初はこれだけにチェックを付ける。 */
  preselected: readonly string[];
  onClose: () => void;
}) {
  const { t } = useI18n();
  // ROI は開いた時点の形で固定する（表を作っている間に一覧が変わっても、対象を差し替えない）
  const [sources] = useState<RoiSource[]>(() => readRoiSources(roiUids));
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => {
    const usable = sources.filter((s) => !s.problem);
    const wanted = usable.filter((s) => preselected.includes(s.uid));
    // 描いた直後は最後の 1 件だけが選択されているので、1 件の選択では絞らない
    const base = wanted.length >= 2 ? wanted : usable;
    return new Set(base.filter((s) => s.frameOfReferenceUid === base[0].frameOfReferenceUid).map((s) => s.uid));
  });
  const rois = useMemo(() => sources.filter((s) => picked.has(s.uid)), [sources, picked]);
  const frame = rois[0]?.frameOfReferenceUid ?? null;

  const [ab, setAb] = useState<{ a: string; b: string } | null>(null);
  // 比較の列。選んでいなければ先頭の 2 件。"" は「比較しない」
  const aUid = ab ? ab.a : (rois[0]?.uid ?? "");
  const bUid = ab ? ab.b : (rois[1]?.uid ?? "");
  const ai = rois.findIndex((r) => r.uid === aUid);
  const bi = rois.findIndex((r) => r.uid === bUid);
  const compare = ai >= 0 && bi >= 0 && ai !== bi ? { a: ai, b: bi } : null;

  const patientStudy = shownSeries.find((s) => s.patientKey === patientKey && s.study)?.study;
  const openUids = useMemo(() => new Set(shownSeries.map((s) => s.seriesUid)), [shownSeries]);
  const drawnUids = useMemo(() => new Set(sources.map((s) => s.seriesUid)), [sources]);

  const [listed, setListed] = useState<Listed[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const studyKey = patientStudy?.studyInstanceUid ?? "";
  useEffect(() => {
    if (!patientStudy) {
      setListed([]);
      return;
    }
    let cancelled = false;
    (async () => {
      const studies = await studiesOfPatient(patientStudy);
      const out: Listed[] = [];
      for (const study of studies) {
        const series = await fetchSeries(study.studyInstanceUid);
        // SEG の画素は区分の番号なので、値の表には出さない
        const images = series.filter((s) => !isNonImageSeries(s) && s.modality !== "SEG");
        images.sort((x, y) => (x.seriesNumber ?? 0) - (y.seriesNumber ?? 0));
        for (const s of images) {
          const drawn = sources.find((r) => r.seriesUid === s.seriesInstanceUid);
          out.push({
            studyUid: study.studyInstanceUid,
            seriesUid: s.seriesInstanceUid,
            seriesNumber: s.seriesNumber,
            label: seriesLabelOf(s),
            modality: s.modality ?? "",
            study,
            // 描いたシリーズは、描いたチャンネル・時相で測る（画像の上の値と合わせる）
            c: drawn?.c ?? 0,
            t: drawn?.t ?? 0,
          });
        }
      }
      if (cancelled) return;
      setListed(out);
      // 既定は、ROI を描いたシリーズと同じ種類（モダリティ）のもの
      const kinds = new Set(out.filter((s) => drawnUids.has(s.seriesUid)).map((s) => s.modality));
      setChecked(new Set(out.filter((s) => !kinds.size || kinds.has(s.modality)).map((s) => s.seriesUid)));
    })().catch((e: unknown) => {
      if (!cancelled) setListError(e instanceof Error ? e.message : String(e));
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [studyKey]);

  const [result, setResult] = useState<TableResult | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [valueKey, setValueKey] = useState<ValueKey>("mean");
  const run = useRef(0);
  useEffect(() => () => { run.current++; }, []);

  const build = useCallback(async () => {
    const series = (listed ?? []).filter((s) => checked.has(s.seriesUid));
    const mine = ++run.current;
    setRunError(null);
    setProgress({ done: 0, total: series.length });
    try {
      const r = await runRoiSeriesTable({
        mode,
        rois,
        series,
        compare,
        onProgress: (done, total) => { if (run.current === mine) setProgress({ done, total }); },
        cancelled: () => run.current !== mine,
      });
      if (run.current === mine) setResult(r);
    } catch (e) {
      if (run.current === mine) setRunError(e instanceof Error ? e.message : String(e));
    } finally {
      if (run.current === mine) setProgress(null);
    }
  }, [mode, rois, listed, checked, compare?.a, compare?.b]); // eslint-disable-line react-hooks/exhaustive-deps

  const reasonText = useCallback((reason: string) => t(`roiSeries.reason.${reason}`), [t]);
  const csv = () => (result ? roiSeriesTableCsv(result, reasonText) : "");
  const copyCsv = () => {
    navigator.clipboard
      ?.writeText(csv())
      .then(() => emitToast(t("roiStats.csvCopied")))
      .catch(() => emitToast(t("roiStats.csvFailed")));
  };
  const saveCsv = () => {
    const url = URL.createObjectURL(new Blob([`﻿${csv()}\r\n`], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "roi-series-table.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  const busy = progress !== null;
  const canBuild = !busy && rois.length > 0 && !!listed?.some((s) => checked.has(s.seriesUid));
  const toggle = (set: ReadonlySet<string>, key: string) => {
    const next = new Set(set);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  };

  const studies = [...new Map((listed ?? []).map((s) => [s.studyUid, s.study])).values()];
  const patientName = patientStudy?.patientName || patientStudy?.patientId || "";

  const roiSelect = (value: string, testid: string, onSelect: (uid: string) => void) => (
    <select value={value} onChange={(e) => onSelect(e.target.value)} style={selectStyle} data-testid={testid}>
      <option value="">{t("roiSeries.noCompare")}</option>
      {rois.map((r) => (
        <option key={r.uid} value={r.uid}>{r.name}</option>
      ))}
    </select>
  );

  return createPortal(
    <div style={backdrop}>
      <div style={{ ...dialog, width: result ? "min(1100px, 96vw)" : "min(860px, 96vw)" }} data-testid="roi-series-dialog" {...viewerOverlayProps}>
        <div style={head}>
          <strong style={{ fontSize: 13 }}>{t("roiSeries.title")}</strong>
          <span style={{ flex: 1 }} />
          {busy && <LoadingSpinner size={14} />}
          {busy && <span data-testid="roi-series-progress">{t("roiSeries.progress", { done: progress.done, total: progress.total })}</span>}
          {result && (
            <>
              <button style={hbtn} onClick={() => void build()} disabled={!canBuild} title={t("roiSeries.recompute")}>⟳</button>
              <button style={hbtn} onClick={copyCsv} title={t("roiStats.copyCsv")} data-testid="roi-series-copy">⧉ CSV</button>
              <button style={hbtn} onClick={saveCsv} title={t("roiStats.saveCsv")} data-testid="roi-series-save">⬇ CSV</button>
              <button style={hbtn} onClick={() => { run.current++; setProgress(null); setResult(null); }} data-testid="roi-series-back">← {t("roiSeries.back")}</button>
            </>
          )}
          <button style={hbtn} onClick={onClose} title={t("common.close")} data-testid="roi-series-close">×</button>
        </div>

        {runError && <div style={{ ...note, color: "#a3261b" }}>{t("roiSeries.failed", { error: runError })}</div>}

        {!result ? (
          <>
            <div style={{ display: "flex", minHeight: 0, overflow: "auto" }}>
              <div style={left}>
                <div style={sectionTitle}>{t("roiSeries.rois")}</div>
                {sources.map((s) => {
                  const otherFrame = !!frame && !s.problem && s.frameOfReferenceUid !== frame;
                  const series = listed?.find((x) => x.seriesUid === s.seriesUid);
                  const where = s.slice === null ? "" : t("roiSeries.drawnAt", { series: series ? `#${series.seriesNumber ?? "?"}` : "", slice: s.slice });
                  return (
                    <label key={s.uid} style={line}>
                      <input
                        type="checkbox"
                        checked={picked.has(s.uid)}
                        disabled={busy || !!s.problem || otherFrame}
                        onChange={() => setPicked((p) => toggle(p, s.uid))}
                        data-testid={`roi-series-roi-${s.uid}`}
                      />
                      <span>{s.name}</span>
                      <span style={dim}>{s.problem ? t(`roiSeries.roiProblem.${s.problem}`) : otherFrame ? t("roiSeries.roiProblem.other-frame") : where}</span>
                    </label>
                  );
                })}
                <div style={{ ...sectionTitle, marginTop: 10 }}>{t("roiSeries.compare")}</div>
                <label style={line}>
                  <span>{t("roiCompare.target")}</span>
                  {roiSelect(compare || ab ? aUid : "", "roi-series-a", (uid) => setAb({ a: uid, b: bUid }))}
                </label>
                <label style={line}>
                  <span>{t("roiCompare.reference")}</span>
                  {roiSelect(compare || ab ? bUid : "", "roi-series-b", (uid) => setAb({ a: aUid, b: uid }))}
                </label>
              </div>
              <div style={right}>
                <div style={sectionTitle}>{t("roiSeries.series")}</div>
                {listError && <div style={{ color: "#a3261b" }}>{t("roiSeries.failed", { error: listError })}</div>}
                {!listed && !listError && <LoadingSpinner size={14} />}
                {listed && listed.length === 0 && <div style={dim}>{t("roiSeries.noSeries")}</div>}
                {studies.map((study) => (
                  <div key={study.studyInstanceUid}>
                    <div style={{ ...dim, margin: "4px 0 2px" }}>
                      {[patientName, study.studyDate ? formatDicomDate(study.studyDate) : ""].filter(Boolean).join(" · ")}
                    </div>
                    {listed!.filter((s) => s.studyUid === study.studyInstanceUid).map((s) => (
                      <label key={s.seriesUid} style={line}>
                        <input
                          type="checkbox"
                          checked={checked.has(s.seriesUid)}
                          disabled={busy}
                          onChange={() => setChecked((c) => toggle(c, s.seriesUid))}
                          data-testid={`roi-series-check-${s.seriesUid}`}
                        />
                        <span>{s.label}{drawnUids.has(s.seriesUid) ? ` ${t("roiSeries.drawnSeries")}` : ""}</span>
                        <span style={dim}>{t(openUids.has(s.seriesUid) ? "roiSeries.open" : "roiSeries.notShown")}</span>
                      </label>
                    ))}
                  </div>
                ))}
                <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
                  <button style={hbtn} disabled={busy} onClick={() => setChecked(new Set((listed ?? []).map((s) => s.seriesUid)))} data-testid="roi-series-all">{t("roiSeries.selectAll")}</button>
                  <button style={hbtn} disabled={busy} onClick={() => setChecked(new Set())} data-testid="roi-series-none">{t("roiSeries.selectNone")}</button>
                </div>
              </div>
            </div>
            <div style={foot}>
              <span style={{ ...dim, flex: 1 }}>{t("roiSeries.lead")}</span>
              <button style={{ ...primary, opacity: canBuild ? 1 : 0.45 }} disabled={!canBuild} onClick={() => void build()} data-testid="roi-series-build">{t("roiSeries.build")}</button>
            </div>
          </>
        ) : (
          <ResultTable result={result} valueKey={valueKey} onValueKey={setValueKey} />
        )}
      </div>
    </div>,
    document.body,
  );
}

function ResultTable({ result, valueKey, onValueKey }: { result: TableResult; valueKey: ValueKey; onValueKey: (k: ValueKey) => void }) {
  const { t } = useI18n();
  const value = (c: TableCell): number | null => (valueKey === "area" ? c.areaMm2 : (c.stats?.[valueKey] ?? null));
  const valueName = (k: ValueKey) => (k === "sd" ? "SD" : t(k === "area" ? "roiStats.area" : `roiStats.${k}`));
  const metric = (m: RoiCompareMetric | undefined, digits = 2) =>
    !m ? "—" : m.value === null ? <span style={dim}>{t("roiCompare.na")}</span> : formatNumber(m.value, digits);
  const notices = [
    ...new Set(
      result.rows.flatMap((row) => {
        if (!result.compare || !row.compare) return [];
        const a = row.cells[result.compare.a]?.stats;
        const b = row.cells[result.compare.b]?.stats;
        // 値の無い行は、行に当てられない理由が出ている
        return a && b ? compareNoticeKeys(a, b, row.compare) : [];
      }),
    ),
  ];
  const columns = result.rois.length + (result.compare ? 4 : 0);
  return (
    <div style={{ overflow: "auto", minHeight: 0 }}>
      <div style={{ padding: "8px 10px", display: "flex", alignItems: "center", gap: 6 }}>
        <span>{t("roiSeries.value")}</span>
        <select value={valueKey} onChange={(e) => onValueKey(e.target.value as ValueKey)} style={selectStyle} data-testid="roi-series-value">
          {VALUE_KEYS.map((k) => (
            <option key={k} value={k}>{valueName(k)}{k === "area" ? " (mm²)" : ""}</option>
          ))}
        </select>
      </div>
      <table style={table} data-testid="roi-series-table">
        <thead>
          <tr>
            <th style={th}>{t("roiSeries.col.series")}</th>
            <th style={th}>{t("roiSeries.col.unit")}</th>
            {result.rois.map((r) => (
              <th key={r.uid} style={thNum}>{r.name}</th>
            ))}
            {result.compare && (
              <>
                <th style={thNum}>{t("roiCompare.ratio")}</th>
                <th style={thNum}>{t("roiCompare.difference")}</th>
                <th style={thNum}>Michelson</th>
                <th style={thNum}>Weber</th>
              </>
            )}
          </tr>
        </thead>
        <tbody>
          {result.rows.map((row) => {
            const reasons = new Set(row.cells.map((c) => c.reason));
            const whole = row.cells.every((c) => !c.stats) && reasons.size === 1 ? row.cells[0].reason : null;
            return (
              <tr key={row.series.seriesUid} data-testid="roi-series-row" data-series={row.series.seriesUid} style={whole ? refused : undefined}>
                <td style={td}>{row.series.label}</td>
                <td style={td} data-testid="roi-series-unit">{row.unit === null ? "—" : valueUnitLabel(row.unit, t) || "—"}</td>
                {whole ? (
                  <td style={{ ...td, whiteSpace: "normal", color: "#8a4b00" }} colSpan={columns} data-testid="roi-series-reason">
                    {t("roiSeries.refused", { reason: t(`roiSeries.reason.${whole}`) })}
                  </td>
                ) : (
                  <>
                    {row.cells.map((c) => {
                      const v = value(c);
                      return (
                        <td key={c.roiName} style={tdNum} data-testid="roi-series-cell">
                          <div data-testid="roi-series-cell-value">{v === null ? "—" : formatNumber(v)}</div>
                          <div style={small}>
                            {c.stats
                              ? t("roiSeries.at", { slice: c.slice ?? "?", mm: (c.sliceOffsetMm ?? 0).toFixed(1) })
                              : c.reason ? t(`roiSeries.reason.${c.reason}`) : ""}
                          </div>
                        </td>
                      );
                    })}
                    {result.compare && (
                      <>
                        <td style={tdNum} data-testid="roi-series-ratio">{metric(row.compare?.ratio)}</td>
                        <td style={tdNum} data-testid="roi-series-difference">{metric(row.compare?.difference)}</td>
                        <td style={tdNum} data-testid="roi-series-michelson">{metric(row.compare?.michelson, 3)}</td>
                        <td style={tdNum} data-testid="roi-series-weber">{metric(row.compare?.weber)}</td>
                      </>
                    )}
                  </>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
      {notices.map((key) => (
        <div key={key} style={{ ...note, color: "#b26a00" }} data-testid="roi-series-warn">⚠ {t(key)}</div>
      ))}
      <div style={{ ...note, ...dim }}>
        {t("roiSeries.note")}
        {getRoiStatsDisplay().excludePadding ? ` ${t("roiSeries.notePadding")}` : ""}
      </div>
    </div>
  );
}

const backdrop: React.CSSProperties = { position: "fixed", inset: 0, background: "rgba(0,0,0,0.35)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center" };
const dialog: React.CSSProperties = { maxHeight: "88vh", display: "flex", flexDirection: "column", background: "#fff", borderRadius: 8, boxShadow: "0 8px 32px rgba(0,0,0,0.25)", fontSize: 12, color: "#33404d", fontFamily: "system-ui, sans-serif" };
const head: React.CSSProperties = { display: "flex", alignItems: "center", gap: 4, padding: "8px 10px", borderBottom: "1px solid #e6eaee" };
const hbtn: React.CSSProperties = { border: "1px solid #cdd5de", borderRadius: 5, background: "#fff", cursor: "pointer", fontSize: 12, padding: "1px 7px" };
const left: React.CSSProperties = { width: "38%", flex: "none", padding: "8px 10px", borderRight: "1px solid #e6eaee" };
const right: React.CSSProperties = { flex: 1, minWidth: 0, padding: "8px 10px" };
const sectionTitle: React.CSSProperties = { fontWeight: 600, marginBottom: 4 };
const line: React.CSSProperties = { display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6, padding: "2px 0" };
const dim: React.CSSProperties = { color: "#6b7783" };
const small: React.CSSProperties = { color: "#8a95a1", fontSize: 10 };
const selectStyle: React.CSSProperties = { minWidth: 120, fontSize: 12, padding: "1px 4px" };
const foot: React.CSSProperties = { display: "flex", alignItems: "center", gap: 10, padding: "8px 10px", borderTop: "1px solid #e6eaee" };
const primary: React.CSSProperties = { border: "1px solid #0b5cad", background: "#0b5cad", color: "#fff", borderRadius: 4, padding: "5px 16px", cursor: "pointer", fontSize: 12 };
const note: React.CSSProperties = { padding: "4px 10px" };
const table: React.CSSProperties = { width: "100%", borderCollapse: "collapse", fontSize: 12 };
const th: React.CSSProperties = { textAlign: "left", padding: "4px 8px", borderBottom: "1px solid #e6eaee", color: "#5a6672", position: "sticky", top: 0, background: "#fff" };
const thNum: React.CSSProperties = { ...th, textAlign: "right" };
const td: React.CSSProperties = { padding: "4px 8px", borderBottom: "1px solid #f1f4f7", whiteSpace: "nowrap" };
const tdNum: React.CSSProperties = { ...td, textAlign: "right", fontVariantNumeric: "tabular-nums" };
const refused: React.CSSProperties = { background: "#fdf5e8" };
