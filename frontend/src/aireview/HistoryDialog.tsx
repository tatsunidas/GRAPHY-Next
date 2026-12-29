/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { useCallback, useEffect, useState } from "react";
import { useI18n } from "../i18n/i18n";
import { formatDateTime, useDateFormat } from "../i18n/dateFormat";
import { useModalEscape } from "../ui/useModalEscape";
import { fetchReviewHistory, type AiResult, type ReviewEntry } from "./api";
import { statusTone } from "./statusTone";
import * as s from "./styles";

/** 1 件の結果の記録を古い順に全部見せる。行は消せず、「取り消し」の行を足せる。 */
export function HistoryDialog({
  result,
  title,
  onClose,
  onRevoke,
}: {
  result: AiResult;
  title: string;
  onClose: () => void;
  onRevoke: (comment: string) => Promise<boolean>;
}) {
  const { t } = useI18n();
  useDateFormat();
  const [rows, setRows] = useState<ReviewEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  useModalEscape(onClose);

  const load = useCallback(async () => {
    try {
      setRows(await fetchReviewHistory(result.seriesInstanceUid, result.sopInstanceUid));
      setError(null);
    } catch (e) {
      setError(t("aiReview.history.loadError", { error: String(e) }));
    }
  }, [result.seriesInstanceUid, result.sopInstanceUid, t]);
  useEffect(() => {
    void load();
  }, [load]);

  const last = rows && rows.length ? rows[rows.length - 1] : null;
  const canRevoke = !!last && last.decision !== "REVOKED" && !busy;
  const current = !last || last.decision === "REVOKED" ? "UNREVIEWED" : last.decision;

  return (
    <div style={{ ...s.overlay, zIndex: 1100 }}>
      <div data-testid="ai-history-dialog" style={{ ...s.dialog, width: 920 }}>
        <div style={s.header}>
          <span><b>{t("aiReview.history.title")}</b> <span style={s.muted}>{title}</span></span>
          <button data-testid="ai-history-close" style={s.btn} aria-label={t("common.close")} onClick={onClose}>✕</button>
        </div>
        <div style={s.content}>
          {error && <div role="alert" style={s.errorText}>{error}</div>}
          {!rows && !error && <div style={s.muted}>{t("aiReview.loading")}</div>}
          {rows && rows.length === 0 && <div style={s.muted}>{t("aiReview.history.empty")}</div>}
          {rows && rows.length > 0 && (
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>{["no", "at", "action", "operator", "identification", "comment"].map((k) => <th key={k} style={s.th}>{t(`aiReview.history.${k}`)}</th>)}</tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={r.id} data-testid="ai-history-row" data-decision={r.decision}>
                    <td style={s.td}>{i + 1}</td>
                    <td style={s.td}>{formatDateTime(new Date(r.recordedAt))}</td>
                    <td style={s.td}><span style={s.pill(statusTone(r.decision))}>{t(`aiReview.decision.${r.decision}`)}</span></td>
                    <td style={s.td}>
                      {[r.operatorName, r.operatorRole ? t(`report.role.${r.operatorRole}`) : "", r.operatorAffiliation].filter(Boolean).join(" · ")}
                    </td>
                    <td style={s.td}>{r.identification === "SELF_DECLARED" ? t("aiReview.history.selfDeclared") : r.identification}</td>
                    <td style={{ ...s.td, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
                      {r.comment}
                      {r.revisedSeriesInstanceUid && <div style={s.muted}>{t("aiReview.history.revisedLinked")}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", paddingTop: 10 }}>
            <span>{t("aiReview.history.current")}</span>
            <span data-testid="ai-history-current" style={s.pill(statusTone(current))}>{t(`aiReview.status.${current}`)}</span>
            <input data-testid="ai-history-comment" style={{ ...s.input, flex: 1 }} maxLength={2000} placeholder={t("aiReview.comment")}
              value={comment} onChange={(e) => setComment(e.target.value)} />
            <button data-testid="ai-history-revoke" style={{ ...s.btn, opacity: canRevoke ? 1 : 0.45 }} disabled={!canRevoke}
              onClick={() => {
                setBusy(true);
                void onRevoke(comment)
                  .then((ok) => { if (ok) { setComment(""); return load(); } setError(t("aiReview.history.revokeFailed")); })
                  .finally(() => setBusy(false));
              }}>
              {t("aiReview.history.revoke")}
            </button>
          </div>
          <div style={{ ...s.muted, paddingTop: 8 }}>{t("aiReview.history.note")}</div>
        </div>
      </div>
    </div>
  );
}
