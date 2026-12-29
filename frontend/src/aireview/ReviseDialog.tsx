/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 修正して採用。直した版（保存済みのシリーズ）を選んで結び付ける。マスク（SEG）は体積の差も出す。
 * 差を出せないときは理由を出し、結び付けての記録はできる。
 */
import { useEffect, useRef, useState } from "react";
import { fetchSeries, type Series } from "../api";
import { useI18n } from "../i18n/i18n";
import { useModalEscape } from "../ui/useModalEscape";
import type { AiResult } from "./api";
import { findSliceNumber, loadSegData, MultipleSegError } from "./segLoad";
import { diffSegs, type DiffSlice, type SegDiff } from "./segDiff";
import { diceText, type RevisionMetrics } from "./revision";
import { onSegReviseSaved } from "../viewer/segRevise";
import * as s from "./styles";

type DiffState =
  | { state: "idle" | "loading" }
  | { state: "done"; diff: SegDiff }
  | { state: "error"; message: string; reason: "multiple" | "readError" };

export function revisedCandidates(result: AiResult, series: ReadonlyArray<Series>): Series[] {
  return series.filter((x) => {
    if (x.seriesInstanceUid === result.seriesInstanceUid) return false;
    const m = (x.modality ?? "").toUpperCase();
    if (result.kind === "SEG") return m === "SEG";
    if (result.kind === "PRESENTATION_STATE") return m === "PR";
    return m !== "SEG" && m !== "PR" && m !== "SR" && m !== "KO";
  });
}

export function ReviseDialog({
  result,
  busy,
  onClose,
  onRecord,
  onFixInViewer,
}: {
  result: AiResult;
  busy: boolean;
  onClose: () => void;
  onRecord: (revised: { seriesInstanceUid: string; sopInstanceUid: null }, revision: RevisionMetrics | null) => void;
  /** 2D ビューアで直す依頼を出す（マスクだけ）。返すのは依頼の id。開けなければ理由。 */
  onFixInViewer?: () => Promise<{ id: string } | { error: string }>;
}) {
  const { t } = useI18n();
  const [candidates, setCandidates] = useState<Series[] | null>(null);
  const [picked, setPicked] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [diff, setDiff] = useState<DiffState>({ state: "idle" });
  const isMask = result.kind === "SEG";
  const [asked, setAsked] = useState<string | null>(null);
  const [fixError, setFixError] = useState<string | null>(null);
  /** ビューアで直して保存されるたびに増やし、候補を読み直す。 */
  const [savedCount, setSavedCount] = useState(0);
  useModalEscape(onClose);

  useEffect(() => {
    if (!asked) return;
    return onSegReviseSaved((m) => {
      if (m.id !== asked) return;
      setSavedCount((n) => n + 1);
      setPicked(m.revisedSeriesUid);
    });
  }, [asked]);

  useEffect(() => {
    let cancelled = false;
    fetchSeries(result.studyInstanceUid)
      .then((list) => !cancelled && setCandidates(revisedCandidates(result, list)))
      .catch((e: unknown) => !cancelled && setError(t("aiReview.revise.loadError", { error: String(e) })));
    return () => {
      cancelled = true;
    };
  }, [result, t, savedCount]);

  useEffect(() => {
    if (!picked || !isMask) {
      setDiff({ state: "idle" });
      return;
    }
    let cancelled = false;
    setDiff({ state: "loading" });
    Promise.all([loadSegData(result.studyInstanceUid, result.seriesInstanceUid), loadSegData(result.studyInstanceUid, picked)])
      .then(([a, b]) => !cancelled && setDiff({ state: "done", diff: diffSegs(a, b) }))
      .catch((e: unknown) => !cancelled && setDiff({
        state: "error",
        message: e instanceof MultipleSegError ? t("aiReview.revise.multiple") : t("aiReview.revise.readError", { error: String(e) }),
        reason: e instanceof MultipleSegError ? "multiple" : "readError",
      }));
    return () => {
      cancelled = true;
    };
  }, [picked, isMask, result, t]);

  const label = (x: Series) => `#${x.seriesNumber ?? "-"} ${x.modality ?? ""} ${x.seriesDescription ?? ""}`.trim();
  const ok = diff.state === "done" && diff.diff.ok ? diff.diff : null;
  // 差を出す前（idle）のマスクは記録させない（値の無い行を残さない）
  const canRecord = !!picked && (!isMask || diff.state === "done" || diff.state === "error") && !busy;
  const revision: RevisionMetrics | null = !isMask ? null
    : diff.state === "error" ? { labels: [], reason: diff.reason }
    : diff.state === "done" ? (diff.diff.ok ? { labels: diff.diff.labels, reason: null } : { labels: [], reason: diff.diff.reason })
    : null;

  const fix = async () => {
    setFixError(null);
    const r = await onFixInViewer!();
    if ("error" in r) setFixError(r.error);
    else setAsked(r.id);
  };

  return (
    <div style={{ ...s.overlay, zIndex: 1100 }}>
      <div data-testid="ai-revise-dialog" style={{ ...s.dialog, width: 780 }}>
        <div style={s.header}>
          <b>{t("aiReview.revise.title")}</b>
          <button data-testid="ai-revise-close" style={s.btn} aria-label={t("common.close")} onClick={onClose}>✕</button>
        </div>
        <div style={s.content}>
          <div>{t(isMask ? "aiReview.revise.step1Mask" : "aiReview.revise.step1Other")}</div>
          {isMask && onFixInViewer && (
            <>
              <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 0 4px" }}>
                <button data-testid="ai-revise-fix" style={s.primaryBtn(false)} onClick={() => void fix()}>{t("aiReview.revise.fix")}</button>
                <span>{t("aiReview.revise.fix.help")}</span>
              </div>
              {asked && !picked && <div data-testid="ai-revise-waiting" style={s.muted}>{t("aiReview.revise.fix.waiting")}</div>}
              {fixError && <div role="alert" data-testid="ai-revise-fix-error" style={s.errorText}>{fixError}</div>}
              <div style={s.muted}>{t("aiReview.revise.fix.manual")}</div>
            </>
          )}
          <label style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 0" }}>
            {t("aiReview.revise.step2")}
            <select data-testid="ai-revise-pick" style={{ ...s.input, flex: 1 }} value={picked} disabled={!candidates} onChange={(e) => setPicked(e.target.value)}>
              <option value="">{t("aiReview.revise.choose")}</option>
              {(candidates ?? []).map((x) => <option key={x.seriesInstanceUid} value={x.seriesInstanceUid}>{label(x)}</option>)}
            </select>
          </label>
          {candidates && candidates.length === 0 && <div data-testid="ai-revise-none" style={{ color: "#8a5a00" }}>{t("aiReview.revise.none")}</div>}
          {error && <div role="alert" style={s.errorText}>{error}</div>}
          <div>{t(isMask ? "aiReview.revise.step3Mask" : "aiReview.revise.step3Other")}</div>
          {diff.state === "loading" && <div style={s.muted}>{t("aiReview.revise.computing")}</div>}
          {diff.state === "error" && <div data-testid="ai-revise-reason" style={s.errorText}>{diff.message}</div>}
          {diff.state === "done" && !diff.diff.ok && (
            <div data-testid="ai-revise-reason" data-reason={diff.diff.reason} style={s.errorText}>
              {t(`aiReview.revise.reason.${diff.diff.reason}`)}
            </div>
          )}
          {ok && (
            <>
              {ok.slice && (
                <>
                  <SliceCaption studyUid={result.studyInstanceUid} slice={ok.slice} labelled={ok.labels.length > 1} />
                  <Pictures slice={ok.slice} rows={ok.rows} columns={ok.columns} pixelSpacing={ok.pixelSpacing} />
                </>
              )}
              <table data-testid="ai-revise-table" style={{ width: "100%", borderCollapse: "collapse", marginTop: 8 }}>
                <thead>
                  <tr>{["label", "before", "after", "added", "removed", "dice"].map((k) => <th key={k} style={s.th}>{t(`aiReview.revise.col.${k}`)}</th>)}</tr>
                </thead>
                <tbody>
                  {ok.labels.map((l) => (
                    <tr key={l.label}>
                      <td style={s.td}>{l.label}</td>
                      <td style={s.td} data-testid="ai-revise-before">{l.beforeMl.toFixed(1)} mL</td>
                      <td style={s.td} data-testid="ai-revise-after">{l.afterMl.toFixed(1)} mL</td>
                      <td style={s.td} data-testid="ai-revise-added">{l.addedMl.toFixed(1)} mL</td>
                      <td style={s.td} data-testid="ai-revise-removed">{l.removedMl.toFixed(1)} mL</td>
                      <td style={s.td} data-testid="ai-revise-dice">{diceText(l.dice, t("aiReview.revise.notComputable"))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div style={{ ...s.muted, paddingTop: 4 }}>{t("aiReview.revise.stored")}</div>
            </>
          )}
          <div style={s.actions}>
            <button data-testid="ai-revise-cancel" style={s.btn} onClick={onClose}>{t("aiReview.cancel")}</button>
            <button data-testid="ai-revise-record" style={s.primaryBtn(!canRecord)} disabled={!canRecord}
              onClick={() => onRecord({ seriesInstanceUid: picked, sopInstanceUid: null }, revision)}>
              {t("aiReview.revise.record")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

const COLORS = {
  body: [42, 48, 56],
  before: [217, 178, 76],
  after: [79, 154, 230],
  common: [153, 170, 170],
  added: [64, 186, 80],
  removed: [224, 80, 80],
} as const;

/** どのスライスの図か。片方の版にしかマスクが無いスライスを選んだときは、その理由も出す。 */
function SliceCaption({ studyUid, slice, labelled }: { studyUid: string; slice: DiffSlice; labelled: boolean }) {
  const { t } = useI18n();
  const [found, setFound] = useState<{ sop: string; at: { number: number; count: number } | null } | null>(null);
  const sop = slice.sop;
  useEffect(() => {
    if (!sop) return;
    let cancelled = false;
    findSliceNumber(studyUid, sop)
      .catch(() => null)
      .then((at) => !cancelled && setFound({ sop, at }));
    return () => {
      cancelled = true;
    };
  }, [studyUid, sop]);

  // 番号を引いている間は何も出さない（位置の表示から番号へ入れ替わらないように）
  if (sop && found?.sop !== sop) return null;
  const at = sop ? found!.at : null;
  const where = at
    ? t("aiReview.revise.slice.number", { number: at.number, count: at.count })
    : t("aiReview.revise.slice.position", { position: slice.ipp.map((v) => v.toFixed(1)).join(", ") });
  const oneSide = slice.hasBefore && slice.hasAfter ? null : slice.hasBefore ? "onlyBefore" : "onlyAfter";
  return (
    <div style={{ textAlign: "center", paddingTop: 8 }}>
      <div data-testid="ai-revise-slice">{labelled ? `${slice.label} — ${where}` : where}</div>
      {oneSide && (
        <div data-testid="ai-revise-slice-note" data-side={oneSide} style={s.muted}>
          {t(`aiReview.revise.slice.${oneSide}`)}
        </div>
      )}
    </div>
  );
}

/** 選んだスライス 1 枚の、直す前・直した後・違い。 */
function Pictures({ slice, rows, columns, pixelSpacing }: { slice: DiffSlice; rows: number; columns: number; pixelSpacing: [number, number] }) {
  const { t } = useI18n();
  const height = Math.round(220 * ((rows * pixelSpacing[0]) / (columns * pixelSpacing[1])));
  const items = [
    ["before", (p: number) => (slice.before[p] ? COLORS.before : COLORS.body)],
    ["after", (p: number) => (slice.after[p] ? COLORS.after : COLORS.body)],
    ["diff", (p: number) => {
      const x = !!slice.before[p];
      const y = !!slice.after[p];
      return x && y ? COLORS.common : y ? COLORS.added : x ? COLORS.removed : COLORS.body;
    }],
  ] as const;
  return (
    <div style={{ display: "flex", gap: 16, justifyContent: "center", paddingTop: 8 }}>
      {items.map(([key, color]) => (
        <figure key={key} style={{ margin: 0, textAlign: "center" }}>
          <MaskCanvas rows={rows} columns={columns} color={color} width={220} height={height} testId={`ai-revise-canvas-${key}`} />
          <figcaption style={s.muted}>{t(`aiReview.revise.picture.${key}`)}</figcaption>
        </figure>
      ))}
    </div>
  );
}

function MaskCanvas({ rows, columns, color, width, height, testId }: {
  rows: number;
  columns: number;
  color: (p: number) => readonly [number, number, number];
  width: number;
  height: number;
  testId: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = ref.current?.getContext("2d");
    if (!ctx) return;
    const img = ctx.createImageData(columns, rows);
    for (let p = 0; p < rows * columns; p++) {
      const [r, g, b] = color(p);
      img.data.set([r, g, b, 255], p * 4);
    }
    ctx.putImageData(img, 0, 0);
  });
  return <canvas data-testid={testId} ref={ref} width={columns} height={rows} style={{ width, height, imageRendering: "pixelated" }} />;
}
