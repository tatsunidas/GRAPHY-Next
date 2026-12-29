/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 検査一覧の AI の列。実行の記録が無い検査は「—」で、0 件（記録はあるが該当が無い）と分ける。
 */
import { useEffect, useState, type CSSProperties } from "react";
import { pill } from "../aireview/styles";
import { useI18n } from "../i18n/i18n";
import { fetchFindingSummary, onFindingsChanged, type StudySummary } from "./api";

export interface FindingSummaries {
  byStudy: ReadonlyMap<string, StudySummary>;
  failed: boolean;
}

const EMPTY: ReadonlyMap<string, StudySummary> = new Map();

export function useFindingSummaries(enabled: boolean, reloadKey: number | undefined): FindingSummaries {
  const [state, setState] = useState<FindingSummaries>({ byStudy: EMPTY, failed: false });
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const reload = () => setVersion((v) => v + 1);
    const off = onFindingsChanged(reload);
    window.addEventListener("focus", reload);
    return () => {
      off();
      window.removeEventListener("focus", reload);
    };
  }, []);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    fetchFindingSummary()
      .then((rows) => alive && setState({ byStudy: new Map(rows.map((r) => [r.studyInstanceUid, r])), failed: false }))
      // 読めないときは前の値を残し、「AI の結果が無い」とは区別して知らせる
      .catch(() => alive && setState((s) => ({ byStudy: s.byStudy, failed: true })));
    return () => {
      alive = false;
    };
  }, [enabled, reloadKey, version]);
  return state;
}

export function AiStudyCells({ summary }: { summary: StudySummary | undefined }) {
  const { t } = useI18n();
  const top = summary?.top;
  return (
    <>
      <td style={td} data-testid="ai-needs-review">
        {!summary ? "—" : summary.needsReview === null ? <span style={muted}>{t("findings.col.noMark")}</span>
          : summary.needsReview > 0 ? <span style={pill("warn")}><b>{summary.needsReview}</b></span> : 0}
      </td>
      <td style={td} data-testid="ai-unreviewed">{summary ? summary.unreviewed : "—"}</td>
      <td style={{ ...td, maxWidth: 260, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} data-testid="ai-top">
        {!summary ? "—" : !top ? <span style={muted}>{t("findings.col.noOpen")}</span> : (
          <>
            <div title={top.className} style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
              {top.className}{top.probability === null ? "" : ` ${top.probability.toFixed(2)}`}
            </div>
            <div style={muted}>{top.modelName} {top.modelVersion}</div>
          </>
        )}
      </td>
    </>
  );
}

const td: CSSProperties = { padding: "6px 10px" };
const muted: CSSProperties = { color: "#6b7785", fontSize: 11 };
