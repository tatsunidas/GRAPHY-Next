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
import { diceText, type RevisionMetrics } from "./revision";
import * as s from "./styles";

/** 1 件の結果の記録を古い順に全部見せる。行は消せず、「取り消し」の行を足せる。 */
export function HistoryDialog({
  result,
  title,
  onClose,
  onRevoke,
  load: loadRows,
}: {
  result: Pick<AiResult, "seriesInstanceUid" | "sopInstanceUid" | "kind" | "savedRevision">;
  /** 履歴の取り方（所見 1 件の履歴など）。省略すると結果の UID で取る。同じ関数を渡し続けること。 */
  load?: () => Promise<ReviewEntry[]>;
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
      setRows(await (loadRows ? loadRows() : fetchReviewHistory(result.seriesInstanceUid, result.sopInstanceUid)));
      setError(null);
    } catch (e) {
      setError(t("aiReview.history.loadError", { error: String(e) }));
    }
  }, [loadRows, result.seriesInstanceUid, result.sopInstanceUid, t]);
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
                <tr>{["no", "at", "action", "operator", "identification", "revision", "comment"].map((k) => <th key={k} style={s.th}>{t(`aiReview.history.${k}`)}</th>)}</tr>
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
                    <td style={s.td} data-testid="ai-history-revision">
                      {r.revision ? <Revision metrics={r.revision} />
                        : r.decision === "ACCEPTED_WITH_CHANGES" && result.kind === "SEG" ? <span style={s.muted}>{t("aiReview.history.noRevision")}</span>
                        : "—"}
                    </td>
                    <td style={{ ...s.td, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
                      {r.comment}
                      {r.revisedSeriesInstanceUid && <div style={s.muted}>{t("aiReview.history.revisedLinked")}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {result.savedRevision && (
            <div data-testid="ai-history-saved-revision" style={{ paddingTop: 10 }}>
              <div style={{ fontWeight: 600 }}>{t("aiReview.history.savedRevision")}</div>
              <Revision metrics={result.savedRevision.revision} />
            </div>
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

/** 1 件の修正量。計算できないものは理由を出し、0 は入れない。 */
function Revision({ metrics }: { metrics: RevisionMetrics }) {
  const { t } = useI18n();
  if (metrics.reason) {
    return <span>{t("aiReview.history.notComputable", { reason: t(`aiReview.history.reason.${metrics.reason}`) })}</span>;
  }
  return (
    <>
      {metrics.labels.map((l) => (
        <div key={l.label}>
          <div>{l.label}: Dice {diceText(l.dice, t("aiReview.revise.notComputable"))}</div>
          <div>{l.beforeMl.toFixed(1)} → {l.afterMl.toFixed(1)} mL</div>
          <div style={s.muted}>
            {t("aiReview.history.addedRemoved", {
              added: l.addedMl.toFixed(1), removed: l.removedMl.toFixed(1), addedVoxels: l.addedVoxels, removedVoxels: l.removedVoxels,
            })}
          </div>
        </div>
      ))}
    </>
  );
}
