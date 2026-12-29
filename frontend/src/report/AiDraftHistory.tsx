/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { Fragment, useState } from "react";
import type { ReportAiDraftHistoryRow } from "../api";
import { formatDateTime, useDateFormat } from "../i18n/dateFormat";
import { useI18n } from "../i18n/i18n";
import * as s from "../aireview/styles";

/** AI の下書きから本文に入れた記録。行を押すと、入れた時の文が出る。 */
export function AiDraftHistory({ rows }: { rows: ReportAiDraftHistoryRow[] }) {
  const { t } = useI18n();
  useDateFormat();
  const [open, setOpen] = useState<number | null>(null);
  if (rows.length === 0) return null;
  return (
    <div data-testid="ai-draft-history" style={{ fontSize: 12, flex: "none" }}>
      <div style={{ fontWeight: 700, fontSize: 13, paddingBottom: 4 }}>{t("report.aiDraft.history")}</div>
      <table style={{ width: "100%", borderCollapse: "collapse" }}>
        <thead>
          <tr>
            {["at", "operator", "model", "images", "sentences"].map((k) => (
              <th key={k} style={s.th}>{t(`report.aiDraft.history.${k}`)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <Fragment key={i}>
              <tr data-testid="ai-draft-history-row">
                <td style={s.td}>{formatDateTime(r.at)}</td>
                <td style={s.td}>{r.operator ?? ""}</td>
                <td style={s.td}>{[r.providerLabel, r.model].filter(Boolean).join("・")}</td>
                <td style={s.td}>{t("report.aiDraft.history.imageCount", { n: r.imageCount })}</td>
                <td style={s.td}>
                  <button type="button" data-testid="ai-draft-history-open" aria-expanded={open === i} onClick={() => setOpen(open === i ? null : i)}
                    style={{ border: "none", background: "none", padding: 0, cursor: "pointer", color: "#0b5cad", fontSize: 12 }}>
                    {open === i ? "▾" : "▸"} {t("report.aiDraft.history.count", { n: r.sentences.length, total: r.total })}
                  </button>
                </td>
              </tr>
              {open === i && (
                <tr>
                  <td style={{ ...s.td, background: "#f7f9fb" }} colSpan={5}>
                    {r.sentences.map((x, j) => <div key={j}>{x}</div>)}
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}
