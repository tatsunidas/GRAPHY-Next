/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * AI の結果の一覧と、採用・却下・修正して採用の記録。記録は追記だけで、画像やマスクは変えない。
 */
import { useCallback, useEffect, useState } from "react";
import { fetchInstances, fetchInstanceTags, fetchSeries, fetchStudies, type Series, type Study } from "../api";
import { useI18n } from "../i18n/i18n";
import { formatDateTime, formatDicomDate, useDateFormat } from "../i18n/dateFormat";
import { fetchOperator, type Operator } from "../operator/operator";
import { OperatorPromptDialog } from "../operator/OperatorPromptDialog";
import { desktop } from "../desktopBridge";
import { downloadText } from "../radiomics/downloadText";
import { useModalEscape } from "../ui/useModalEscape";
import {
  fetchAiResults, fetchLedger, recordReview, type AiResult, type AiResultListing, type Decision, type Ledger,
  type ModelStatus,
} from "./api";
import { filterResults, ledgerStatus, modelLabel, referencedSeriesUids, resultKey, resultsToCsv, type StatusFilter } from "./reviewLogic";
import { HistoryDialog } from "./HistoryDialog";
import { ReviseDialog } from "./ReviseDialog";
import type { RevisionMetrics } from "./revision";
import { requestSegRevise } from "../viewer/segRevise";
import { statusTone } from "./statusTone";
import * as s from "./styles";

const FILTERS: StatusFilter[] = ["ALL", "UNREVIEWED", "ACCEPTED", "ACCEPTED_WITH_CHANGES", "REJECTED"];

export interface RecordInput {
  target: AiResult;
  decision: Decision;
  comment: string;
  revised?: { seriesInstanceUid: string; sopInstanceUid: string | null };
  revision?: RevisionMetrics | null;
}

export function AiReviewDialog({
  open,
  onClose,
  onOpenImage,
}: {
  open: boolean;
  onClose: () => void;
  onOpenImage: (study: Study, series: Series) => void;
}) {
  return open ? <Body onClose={onClose} onOpenImage={onOpenImage} /> : null;
}

function Body({ onClose, onOpenImage }: { onClose: () => void; onOpenImage: (study: Study, series: Series) => void }) {
  const { t } = useI18n();
  useDateFormat();
  const [listing, setListing] = useState<AiResultListing | null>(null);
  const [ledger, setLedger] = useState<Ledger | null>(null);
  const [studies, setStudies] = useState<Map<string, Study>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [filter, setFilter] = useState<StatusFilter>("ALL");
  const [selected, setSelected] = useState<string | null>(null);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [sub, setSub] = useState<"history" | "revise" | null>(null);
  const [asking, setAsking] = useState<{ operator: Operator; input: RecordInput; done: (ok: boolean) => void } | null>(null);
  useModalEscape(onClose);

  const reload = useCallback(async () => {
    try {
      const [l, m] = await Promise.all([fetchAiResults(), fetchLedger()]);
      const uids = [...new Set(l.results.map((r) => r.studyInstanceUid))];
      const st = uids.length ? await fetchStudies({ studyInstanceUid: uids.join(",") }) : [];
      setListing(l);
      setLedger(m);
      setStudies(new Map(st.map((x) => [x.studyInstanceUid, x])));
      setError(null);
    } catch (e) {
      setError(t("aiReview.loadError", { error: String(e) }));
    }
  }, [t]);
  useEffect(() => {
    void reload();
  }, [reload]);

  const rows = listing ? filterResults(listing.results, filter) : [];
  const current = rows.find((r) => resultKey(r) === selected) ?? null;
  const models = ledger?.models ?? [];

  const send = async (input: RecordInput): Promise<boolean> => {
    setBusy(true);
    setNotice(null);
    try {
      await recordReview({
        seriesInstanceUid: input.target.seriesInstanceUid,
        sopInstanceUid: input.target.sopInstanceUid,
        decision: input.decision,
        comment: input.comment.trim() || null,
        revisedSeriesInstanceUid: input.revised?.seriesInstanceUid ?? null,
        revisedSopInstanceUid: input.revised?.sopInstanceUid ?? null,
        revision: input.revision ?? null,
      });
      setComment("");
      await reload();
      return true;
    } catch (e) {
      setError(t("aiReview.recordError", { error: String(e) }));
      return false;
    } finally {
      setBusy(false);
    }
  };

  /** 名前が空なら入力を求め、保存できてから記録する。記録できたら true。 */
  const record = async (input: RecordInput): Promise<boolean> => {
    let op: Operator;
    try {
      op = await fetchOperator();
    } catch (e) {
      setError(t("aiReview.recordError", { error: String(e) }));
      return false;
    }
    if (op.name) return send(input);
    return new Promise<boolean>((done) => setAsking({ operator: op, input, done }));
  };

  const openImage = async (r: AiResult) => {
    setNotice(null);
    try {
      const study = studies.get(r.studyInstanceUid);
      if (!study) {
        setNotice(t("aiReview.open.noStudy"));
        return;
      }
      const list = await fetchSeries(r.studyInstanceUid);
      let series: Series | undefined;
      // SEG・図形は単独では画像が無いので、元のシリーズを開く
      if (r.sopInstanceUid) {
        const refs = referencedSeriesUids(await fetchInstanceTags(r.studyInstanceUid, r.seriesInstanceUid, r.sopInstanceUid));
        series = list.find((x) => refs.includes(x.seriesInstanceUid));
        if (!series) {
          setNotice(t("aiReview.open.noSource"));
          return;
        }
      } else {
        series = list.find((x) => x.seriesInstanceUid === r.seriesInstanceUid);
      }
      if (!series) {
        setNotice(t("aiReview.open.noSource"));
        return;
      }
      onOpenImage(study, series);
      if (r.kind === "SEG") setNotice(t("aiReview.open.segHint"));
    } catch (e) {
      setError(t("aiReview.open.error", { error: String(e) }));
    }
  };

  /** AI の SEG と元の画像を 2D ビューアで開いて、直してもらう。 */
  const fixInViewer = async (r: AiResult): Promise<{ id: string } | { error: string }> => {
    try {
      const study = studies.get(r.studyInstanceUid);
      if (!study || !r.sopInstanceUid) return { error: t("aiReview.open.noStudy") };
      const list = await fetchSeries(r.studyInstanceUid);
      const refs = referencedSeriesUids(await fetchInstanceTags(r.studyInstanceUid, r.seriesInstanceUid, r.sopInstanceUid));
      const source = list.find((x) => refs.includes(x.seriesInstanceUid));
      if (!source) return { error: t("aiReview.open.noSource") };
      // シリーズ単位で読むので、SEG が 2 つ以上入っていると、どれを直すか決められない
      if ((await fetchInstances(r.studyInstanceUid, r.seriesInstanceUid)).length !== 1) return { error: t("aiReview.revise.multiple") };
      const id = crypto.randomUUID();
      requestSegRevise({
        id, ts: Date.now(),
        studyUid: r.studyInstanceUid,
        sourceSeriesUid: source.seriesInstanceUid,
        segSeriesUid: r.seriesInstanceUid,
        patientId: study.patientId ?? "",
        model: { name: r.algorithms[0]?.name ?? "unknown", version: r.algorithms[0]?.version ?? "unknown" },
      });
      onOpenImage(study, source);
      return { id };
    } catch (e) {
      return { error: t("aiReview.open.error", { error: String(e) }) };
    }
  };

  const licenseText = (status: ModelStatus | null) => t(`aiReview.license.${status ?? "NONE"}`);
  const csv = () =>
    resultsToCsv(rows, studies, models, {
      header: [
        "status", "result", "description", "patient", "studyDate", "model", "version", "license", "operator",
        "recordedAt", "comment",
        "beforeMl", "afterMl", "addedMl", "removedMl", "dice", "revisionBasis",
      ].map((k) => t(`aiReview.csv.${k}`)).concat("StudyInstanceUID", "SeriesInstanceUID", "SOPInstanceUID"),
      status: (x) => t(`aiReview.status.${x}`),
      kind: (x) => t(`aiReview.kind.${x}`),
      license: licenseText,
      notComputable: t("aiReview.revise.notComputable"),
      basis: (b) => t(`aiReview.csv.basis.${b}`),
    });
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(csv());
      setNotice(t("aiReview.copied", { n: rows.length }));
    } catch (e) {
      setError(t("aiReview.copyError", { error: String(e) }));
    }
  };

  const decisionButtons = current && (
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
      <button data-testid="ai-review-open" style={s.btn} onClick={() => void openImage(current)}>{t("aiReview.openImage")}</button>
      <button data-testid="ai-review-accept" style={s.primaryBtn(busy)} disabled={busy}
        onClick={() => void record({ target: current, decision: "ACCEPTED", comment })}>{t("aiReview.accept")}</button>
      <button data-testid="ai-review-reject" style={s.btn} disabled={busy}
        onClick={() => void record({ target: current, decision: "REJECTED", comment })}>{t("aiReview.reject")}</button>
      <button data-testid="ai-review-revise" style={s.btn} disabled={busy} onClick={() => setSub("revise")}>{t("aiReview.revise")}</button>
      <button data-testid="ai-review-history" style={{ ...s.btn, marginLeft: "auto" }} onClick={() => setSub("history")}>{t("aiReview.history")}</button>
    </div>
  );

  return (
    <div style={s.overlay}>
      <div data-testid="ai-review-dialog" style={{ ...s.dialog, width: 980, height: 620 }}>
        <div style={s.header}>
          <span style={{ fontWeight: 700 }}>{t("aiReview.title")}</span>
          <span style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
            <label>
              {t("aiReview.filter")}{" "}
              <select data-testid="ai-review-filter" style={s.input} value={filter} onChange={(e) => setFilter(e.target.value as StatusFilter)}>
                {FILTERS.map((f) => <option key={f} value={f}>{f === "ALL" ? t("aiReview.filter.all") : t(`aiReview.status.${f}`)}</option>)}
              </select>
            </label>
            <button data-testid="ai-review-csv-copy" style={s.btn} disabled={rows.length === 0} title={t("aiReview.csvCopy.hint")} onClick={() => void copy()}>⧉ CSV</button>
            <button data-testid="ai-review-csv-save" style={s.btn} disabled={rows.length === 0} title={t("aiReview.csvSave.hint")}
              onClick={() => downloadText(`﻿${csv()}`, "ai-results.csv")}>⬇ CSV</button>
            <button data-testid="ai-review-close" style={s.btn} aria-label={t("common.close")} onClick={onClose}>✕</button>
          </span>
        </div>

        {error && <div data-testid="ai-review-error" role="alert" style={{ ...s.errorText, padding: "6px 16px" }}>{error}</div>}
        {listing && listing.notChecked > 0 && (
          <div data-testid="ai-review-not-checked" style={{ padding: "4px 16px", color: "#8a5a00", fontSize: 12 }}>
            {t("aiReview.notChecked", { n: listing.notChecked })}
          </div>
        )}

        <div style={{ ...s.content, flex: 1, minHeight: 0 }}>
          {!listing && !error && <div data-testid="ai-review-loading" style={s.muted}>{t("aiReview.loading")}</div>}
          {listing && listing.results.length === 0 && <div data-testid="ai-review-empty" style={s.muted}>{t("aiReview.empty")}</div>}
          {listing && listing.results.length > 0 && rows.length === 0 && <div style={s.muted}>{t("aiReview.emptyFiltered")}</div>}
          {rows.length > 0 && (
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>{["status", "result", "patient", "model", "decided"].map((k) => <th key={k} style={s.th}>{t(`aiReview.col.${k}`)}</th>)}</tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const key = resultKey(r);
                  const study = studies.get(r.studyInstanceUid);
                  return (
                    <tr key={key} data-testid="ai-review-row" data-status={r.status} data-kind={r.kind} data-series={r.seriesInstanceUid}
                      aria-selected={key === selected} tabIndex={0}
                      onClick={() => setSelected(key)}
                      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setSelected(key); } }}
                      style={{ cursor: "pointer", background: key === selected ? "#e9f2fd" : undefined }}>
                      <td style={s.td}><span style={s.pill(statusTone(r.status))}>{t(`aiReview.status.${r.status}`)}</span></td>
                      <td style={s.td}>
                        <div>{t(`aiReview.kind.${r.kind}`)}</div>
                        <div style={s.muted}>{r.seriesDescription ?? ""}</div>
                      </td>
                      <td style={s.td}>
                        <div>{study?.patientId ?? "—"}</div>
                        <div>{study?.studyDate ? formatDicomDate(study.studyDate) : "—"}</div>
                      </td>
                      <td style={s.td}>
                        {r.algorithms.map((a, i) => (
                          <div key={i}>
                            <div>{modelLabel(a)}</div>
                            <div style={s.muted}>{ledger ? licenseText(ledgerStatus(a, models)) : ""}</div>
                          </div>
                        ))}
                      </td>
                      <td style={s.td}>
                        {r.latest && r.status !== "UNREVIEWED" ? (
                          <>
                            <div>{r.latest.operatorName}</div>
                            <div>{formatDateTime(new Date(r.latest.recordedAt))}</div>
                          </>
                        ) : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        <div style={{ borderTop: "1px solid #e6eaee", padding: "10px 16px", fontSize: 13 }}>
          {current ? (
            <>
              <div style={{ fontWeight: 700, marginBottom: 6 }}>
                {t("aiReview.selected", { kind: t(`aiReview.kind.${current.kind}`), model: current.algorithms.map(modelLabel).join(", ") })}
              </div>
              {decisionButtons}
              <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8 }}>
                {t("aiReview.comment")}
                <input data-testid="ai-review-comment" style={{ ...s.input, flex: 1 }} maxLength={2000} value={comment} onChange={(e) => setComment(e.target.value)} />
              </label>
            </>
          ) : (
            <div style={s.muted}>{t("aiReview.pick")}</div>
          )}
          {notice && <div data-testid="ai-review-notice" style={{ color: "#0b5cad", fontSize: 12, marginTop: 6 }}>{notice}</div>}
          <div style={{ ...s.muted, marginTop: 6 }}>{t("aiReview.footnote")}</div>
        </div>
      </div>

      {sub === "history" && current && (
        <HistoryDialog result={current} title={historyTitle(current)} onClose={() => setSub(null)}
          onRevoke={(c) => record({ target: current, decision: "REVOKED", comment: c })} />
      )}
      {sub === "revise" && current && (
        <ReviseDialog result={current} busy={busy} onClose={() => setSub(null)}
          onFixInViewer={desktop()?.openViewer ? () => fixInViewer(current) : undefined}
          onRecord={async (revised, revision) => {
            if (await record({ target: current, decision: "ACCEPTED_WITH_CHANGES", comment, revised, revision })) setSub(null);
          }} />
      )}
      {asking && (
        <OperatorPromptDialog
          initial={asking.operator}
          onCancel={() => { asking.done(false); setAsking(null); }}
          onSaved={() => {
            const a = asking;
            setAsking(null);
            void send(a.input).then(a.done);
          }}
        />
      )}
    </div>
  );

  function historyTitle(r: AiResult): string {
    return [t(`aiReview.kind.${r.kind}`), r.algorithms.map(modelLabel).join(", "), studies.get(r.studyInstanceUid)?.patientId]
      .filter(Boolean)
      .join(" · ");
  }
}
