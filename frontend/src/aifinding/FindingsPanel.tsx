/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 開いている検査の AI の所見を 1 か所に並べる右の欄。押すとそのシリーズの画像へ移り、1 件ずつ採用・却下を記録する。
 * 記録は追記だけ。採用した分は、利用者の操作で DICOM SR に保存できる。画像は変えない。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { fetchSeries, fetchSeriesLayout, type Series, type SeriesLayoutDto, type Study } from "../api";
import { recordReview, type Decision } from "../aireview/api";
import { HistoryDialog } from "../aireview/HistoryDialog";
import { statusTone } from "../aireview/statusTone";
import * as s from "../aireview/styles";
import { emitDbChanged } from "../dbEvents";
import { formatDateTime, formatDicomDate, useDateFormat } from "../i18n/dateFormat";
import { useI18n } from "../i18n/i18n";
import { fetchOperator, type Operator } from "../operator/operator";
import { OperatorPromptDialog } from "../operator/OperatorPromptDialog";
import { useModalEscape } from "../ui/useModalEscape";
import { viewportOfTile } from "../viewer/maskOverlay";
import { emitRoiReveal } from "../viewer/roiReveal";
import { isSliceNavigationLocked } from "../viewer/sliceNavigationLock";
import {
  announceFindingsChanged, fetchFindingHistory, fetchFindings, onFindingsChanged, saveFindingSr,
  type FindingRun, type FindingStatus,
} from "./api";
import { filterFindings, imageNumber, listFindings, modelKey, parsePoints, type ListedFinding } from "./findingsLogic";
import { attachFindingOverlay, showsImage } from "./findingsOverlay";
import { setFindingsUi, useFindingsUi } from "./findingsUiStore";

/** 画像を開いてから、その断面が出るまで待つ上限。 */
const MOVE_TIMEOUT_MS = 30_000;
const FILTERS: Array<FindingStatus | "ALL"> = ["ALL", "UNREVIEWED", "ACCEPTED", "REJECTED"];

export interface FindingsPanelProps {
  /** 開いている検査。 */
  studies: Study[];
  /** 表示中のタイル → そのシリーズ。 */
  tiles: Array<{ id: string; seriesUid: string }>;
  onOpenSeries: (study: Study, series: Series) => unknown;
}

interface Data {
  key: string;
  runs: FindingRun[];
  series: Map<string, Series>;
  layouts: Map<string, SeriesLayoutDto>;
}

async function loadData(key: string): Promise<Data> {
  const uids = key ? key.split(",") : [];
  const runs = (await Promise.all(uids.map(fetchFindings))).flat();
  const series = new Map<string, Series>();
  const layouts = new Map<string, SeriesLayoutDto>();
  for (const uid of new Set(runs.map((r) => r.studyInstanceUid))) {
    for (const x of await fetchSeries(uid)) series.set(x.seriesInstanceUid, x);
  }
  await Promise.all([...new Map(runs.map((r) => [r.seriesInstanceUid, r.studyInstanceUid]))].map(async ([se, st]) => {
    if (!series.has(se)) return;
    try {
      layouts.set(se, await fetchSeriesLayout(st, se));
    } catch {
      /* 並びを読めないシリーズは、画像の番号を出さない */
    }
  }));
  return { key, runs, series, layouts };
}

export function FindingsPanel({ studies, tiles, onOpenSeries }: FindingsPanelProps) {
  const { t } = useI18n();
  useDateFormat();
  const ui = useFindingsUi();
  const key = [...new Set(studies.map((x) => x.studyInstanceUid))].sort().join(",");
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [status, setStatus] = useState<FindingStatus | "ALL">("ALL");
  const [model, setModel] = useState("");
  const [selected, setSelected] = useState<number | null>(null);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [history, setHistory] = useState<ListedFinding | null>(null);
  const [confirmSr, setConfirmSr] = useState(false);
  const [asking, setAsking] = useState<{ operator: Operator; run: () => Promise<boolean>; done: (ok: boolean) => void } | null>(null);
  const tilesRef = useRef(tiles);
  tilesRef.current = tiles;
  const moveRef = useRef(0);

  const reload = useCallback(() => setVersion((v) => v + 1), []);
  useEffect(() => {
    const off = onFindingsChanged(reload);
    window.addEventListener("focus", reload);
    return () => {
      off();
      window.removeEventListener("focus", reload);
    };
  }, [reload]);
  useEffect(() => {
    let alive = true;
    loadData(key)
      .then((d) => {
        if (!alive) return;
        setData(d);
        setError(null);
      })
      .catch((e) => alive && setError(t("findings.loadError", { error: String(e) })));
    return () => {
      alive = false;
    };
  }, [key, version, t]);

  const current = data?.key === key ? data : null;
  const all = useMemo(() => listFindings(current?.runs ?? []), [current]);
  const hasRuns = !!current?.runs.length;
  useEffect(() => {
    setFindingsUi({ available: true, hasRuns, count: all.length });
  }, [hasRuns, all.length]);
  useEffect(() => () => {
    moveRef.current++;
    setFindingsUi({ available: false, hasRuns: false, count: 0, open: false });
  }, []);

  const rows = filterFindings(all, status, model);
  const chosen = ui.open ? all.find((r) => r.finding.id === selected) ?? null : null;

  // 選んでいる所見の場所を、そのシリーズのタイルに描く
  const tileIds = chosen ? tiles.filter((x) => x.seriesUid === chosen.run.seriesInstanceUid).map((x) => x.id).join("\n") : "";
  const overlay = chosen?.finding.shape && chosen.finding.sopInstanceUid
    ? JSON.stringify({
        shape: chosen.finding.shape, points: parsePoints(chosen.finding.points), sopInstanceUid: chosen.finding.sopInstanceUid,
        frameNumber: chosen.finding.frameNumber, label: `${chosen.no} ${chosen.finding.className}`,
      })
    : "";
  useEffect(() => {
    if (!tileIds || !overlay) return;
    const offs = tileIds.split("\n").map((id) => attachFindingOverlay(id, JSON.parse(overlay)));
    return () => offs.forEach((off) => off());
  }, [tileIds, overlay]);

  /** その所見の画像へ移る。開いていなければ開く。移れないときは理由を出す。 */
  const moveTo = async (r: ListedFinding) => {
    const run = ++moveRef.current;
    setReason(null);
    const series = current?.series.get(r.run.seriesInstanceUid);
    if (!series) return setReason(t("findings.move.noSeries"));
    const { sopInstanceUid: sop, frameNumber } = r.finding;
    if (!sop) return;
    const layout = current?.layouts.get(series.seriesInstanceUid);
    if (layout && imageNumber(layout, sop, frameNumber) === null) return setReason(t("findings.move.noImage"));
    const mine = () => tilesRef.current.filter((x) => x.seriesUid === series.seriesInstanceUid);
    const study = studies.find((x) => x.studyInstanceUid === r.run.studyInstanceUid);
    if (!mine().length && study) await onOpenSeries(study, series);
    const started = Date.now();
    while (moveRef.current === run) {
      if (mine().some((x) => showsImage(viewportOfTile(x.id)?.getCurrentImageId?.(), sop, frameNumber))) return;
      if (isSliceNavigationLocked()) return setReason(t("findings.move.locked"));
      if (Date.now() - started > MOVE_TIMEOUT_MS) return setReason(t("findings.move.timeout"));
      emitRoiReveal({ sopInstanceUid: sop, frame: frameNumber === null ? null : frameNumber - 1, seriesUid: series.seriesInstanceUid });
      await new Promise((done) => window.setTimeout(done, 200));
    }
  };

  const select = (r: ListedFinding) => {
    if (r.finding.id !== selected) {
      setSelected(r.finding.id);
      setComment("");
    }
    setNotice(null);
    void moveTo(r);
  };

  /** 名前が空なら入力を求め、保存できてから実行する。実行できたら true。 */
  const withOperator = async (run: () => Promise<boolean>): Promise<boolean> => {
    let op: Operator;
    try {
      op = await fetchOperator();
    } catch (e) {
      setError(t("findings.recordError", { error: String(e) }));
      return false;
    }
    if (op.name) return run();
    return new Promise<boolean>((done) => setAsking({ operator: op, run, done }));
  };

  const record = (r: ListedFinding, decision: Decision, text: string) =>
    withOperator(async () => {
      setBusy(true);
      try {
        await recordReview({
          seriesInstanceUid: r.run.seriesInstanceUid, sopInstanceUid: r.finding.sopInstanceUid,
          findingId: r.finding.id, decision, comment: text.trim() || null,
        });
        setComment("");
        setError(null);
        reload();
        announceFindingsChanged();
        return true;
      } catch (e) {
        setError(t("findings.recordError", { error: String(e) }));
        return false;
      } finally {
        setBusy(false);
      }
    });

  const studyUids = [...new Set((current?.runs ?? []).map((r) => r.studyInstanceUid))];
  const acceptedStudies = studyUids.filter((uid) => all.some((r) => r.run.studyInstanceUid === uid && r.finding.status === "ACCEPTED"));
  const count = (st: FindingStatus) => all.filter((r) => r.finding.status === st).length;

  const saveSr = () =>
    withOperator(async () => {
      setBusy(true);
      try {
        let saved = 0;
        let withoutImage = 0;
        for (const uid of acceptedStudies) {
          const res = await saveFindingSr(uid);
          saved += res.count;
          withoutImage += res.withoutImage;
        }
        setNotice(t("findings.sr.saved", { n: saved }) + (withoutImage ? ` ${t("findings.sr.withoutImage", { n: withoutImage })}` : ""));
        setError(null);
        emitDbChanged({ reason: "series-create", studyUids: acceptedStudies });
        return true;
      } catch (e) {
        setError(t("findings.sr.error", { error: String(e) }));
        return false;
      } finally {
        setBusy(false);
        setConfirmSr(false);
      }
    });

  const historyId = history?.finding.id;
  const loadHistory = useCallback(() => fetchFindingHistory(historyId!), [historyId]);

  const where = (r: ListedFinding): string => {
    const series = current?.series.get(r.run.seriesInstanceUid);
    const study = studies.find((x) => x.studyInstanceUid === r.run.studyInstanceUid);
    const date = studyUids.length > 1 && study?.studyDate ? `${formatDicomDate(study.studyDate)} ` : "";
    if (!series) return date + t("findings.where.noSeries");
    const name = `#${series.seriesNumber ?? "?"}`;
    const { sopInstanceUid: sop, frameNumber, shape } = r.finding;
    if (!sop) return date + t("findings.where.series", { series: name });
    const layout = current?.layouts.get(series.seriesInstanceUid);
    const n = layout ? imageNumber(layout, sop, frameNumber) : null;
    const image = n === null ? name : t("findings.where.image", { series: name, n });
    return date + (shape ? image : `${image}${t("findings.where.noPosition")}`);
  };

  const models = [...new Set(all.map((r) => modelKey(r.run)))];

  return (
    <>
      {ui.open && (
        <aside data-testid="findings-panel" style={panel}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <b style={{ fontSize: 13 }}>{t("findings.title")}</b>
            <button type="button" data-testid="findings-close" style={small} aria-label={t("common.close")} onClick={() => setFindingsUi({ open: false })}>×</button>
          </div>
          {error && <div data-testid="findings-error" role="alert" style={s.errorText}>{error}</div>}
          {!current && !error && <div data-testid="findings-loading" style={s.muted}>{t("findings.loading")}</div>}
          {current && !hasRuns && <div data-testid="findings-norun" style={s.muted}>{t("findings.noRun")}</div>}
          {current && hasRuns && all.length === 0 && <div data-testid="findings-zero" style={s.muted}>{t("findings.zero")}</div>}
          {all.length > 0 && (
            <>
              <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
                <select data-testid="findings-filter-status" style={{ ...s.input, fontSize: 12, flex: 1 }} value={status} onChange={(e) => setStatus(e.target.value as FindingStatus | "ALL")}>
                  {FILTERS.map((f) => <option key={f} value={f}>{t("findings.filter.status", { value: f === "ALL" ? t("findings.filter.all") : t(`findings.status.${f}`) })}</option>)}
                </select>
                <select data-testid="findings-filter-model" style={{ ...s.input, fontSize: 12, flex: 1 }} value={model} onChange={(e) => setModel(e.target.value)}>
                  <option value="">{t("findings.filter.model", { value: t("findings.filter.all") })}</option>
                  {models.map((m) => <option key={m} value={m}>{m}</option>)}
                </select>
              </div>
              <div data-testid="findings-count" style={s.muted}>{t("findings.count", { n: all.length, open: count("UNREVIEWED") })}</div>
            </>
          )}
          {reason && <div data-testid="findings-reason" role="status" style={warnBox}>{reason}</div>}
          <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
            {all.length > 0 && rows.length === 0 && <div style={s.muted}>{t("findings.emptyFiltered")}</div>}
            {rows.map((r) => {
              const f = r.finding;
              const isSelected = f.id === selected;
              return (
                <div key={f.id} data-testid="finding-card" data-status={f.status} data-selected={isSelected}
                  role="button" tabIndex={0} onClick={() => select(r)}
                  onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); select(r); } }}
                  style={{ ...card, ...(isSelected ? cardOn : null) }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 6, alignItems: "flex-start" }}>
                    <b style={{ wordBreak: "break-word" }}>{r.no}. {f.className}</b>
                    <span style={{ display: "flex", gap: 4 }}>
                      {f.needsReview && f.status === "UNREVIEWED" && <span data-testid="finding-needs-review" style={s.pill("ng")}>{t("findings.needsReview")}</span>}
                      <span style={s.pill(statusTone(f.status))}>{t(`findings.status.${f.status}`)}</span>
                    </span>
                  </div>
                  <div>{where(r)}</div>
                  <div style={s.muted}>
                    {f.probability === null ? t("findings.noProbability") : t("findings.probability", { value: f.probability.toFixed(2) })}　{modelKey(r.run)}
                  </div>
                  {f.latest && f.status !== "UNREVIEWED" && (
                    <div data-testid="finding-decided" style={s.muted}>
                      {[f.latest.operatorName, formatDateTime(new Date(f.latest.recordedAt)), f.latest.comment ? `「${f.latest.comment}」` : ""].filter(Boolean).join(" · ")}
                    </div>
                  )}
                  {isSelected && (
                    <div onClick={(e) => e.stopPropagation()} style={{ cursor: "default" }}>
                      {f.note && <div data-testid="finding-note" style={{ ...s.muted, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{f.note}</div>}
                      <div style={{ display: "flex", gap: 6, marginTop: 6, flexWrap: "wrap" }}>
                        <button type="button" data-testid="finding-accept" style={s.primaryBtn(busy || f.status === "ACCEPTED")} disabled={busy || f.status === "ACCEPTED"}
                          onClick={() => void record(r, "ACCEPTED", comment)}>{t("findings.accept")}</button>
                        <button type="button" data-testid="finding-reject" style={{ ...s.btn, opacity: busy || f.status === "REJECTED" ? 0.45 : 1 }} disabled={busy || f.status === "REJECTED"}
                          onClick={() => void record(r, "REJECTED", comment)}>{t("findings.reject")}</button>
                        <button type="button" data-testid="finding-history" style={{ ...s.btn, marginLeft: "auto" }} onClick={() => setHistory(r)}>{t("findings.history")}</button>
                        {f.status !== "UNREVIEWED" && (
                          <button type="button" data-testid="finding-revoke" style={s.btn} disabled={busy} onClick={() => void record(r, "REVOKED", comment)}>{t("findings.revoke")}</button>
                        )}
                      </div>
                      <input data-testid="finding-comment" style={{ ...s.input, width: "100%", boxSizing: "border-box", marginTop: 6 }} maxLength={2000}
                        placeholder={t("findings.comment")} value={comment} onChange={(e) => setComment(e.target.value)} />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          {all.length > 0 && (
            <div style={{ borderTop: "1px solid #e6eaee", paddingTop: 6 }}>
              <button type="button" data-testid="findings-sr" style={{ ...s.btn, opacity: acceptedStudies.length && !busy ? 1 : 0.45 }}
                disabled={!acceptedStudies.length || busy} onClick={() => setConfirmSr(true)}>{t("findings.sr.button")}</button>
              {notice && <div data-testid="findings-notice" role="status" style={{ color: "#0b5cad", fontSize: 12, marginTop: 4 }}>{notice}</div>}
              <div style={s.muted}>{t("findings.footnote")}</div>
            </div>
          )}
        </aside>
      )}

      {history && (
        <HistoryDialog
          result={{ seriesInstanceUid: history.run.seriesInstanceUid, sopInstanceUid: history.finding.sopInstanceUid, kind: "DERIVED", savedRevision: null }}
          load={loadHistory}
          title={`${history.no}. ${history.finding.className} · ${modelKey(history.run)}`}
          onClose={() => setHistory(null)}
          onRevoke={(text) => record(history, "REVOKED", text)}
        />
      )}
      {confirmSr && (
        <SrConfirm accepted={count("ACCEPTED")} rejected={count("REJECTED")} unreviewed={count("UNREVIEWED")} busy={busy}
          onCancel={() => setConfirmSr(false)} onSave={() => void saveSr()} />
      )}
      {asking && (
        <OperatorPromptDialog
          initial={asking.operator}
          onCancel={() => { asking.done(false); setAsking(null); }}
          onSaved={() => {
            const a = asking;
            setAsking(null);
            void a.run().then(a.done);
          }}
        />
      )}
    </>
  );
}

function SrConfirm({ accepted, rejected, unreviewed, busy, onCancel, onSave }: {
  accepted: number; rejected: number; unreviewed: number; busy: boolean; onCancel: () => void; onSave: () => void;
}) {
  const { t } = useI18n();
  useModalEscape(() => { if (!busy) onCancel(); });
  return (
    <div style={{ ...s.overlay, zIndex: 1100 }}>
      <div data-testid="findings-sr-confirm" style={{ ...s.dialog, width: 440 }}>
        <div style={s.header}><b>{t("findings.sr.title")}</b></div>
        <div style={s.content}>
          <div>{t("findings.sr.body", { n: accepted })}</div>
          <div style={warnBox}>{t("findings.sr.excluded", { rejected, unreviewed })}</div>
          <div style={s.actions}>
            <button type="button" data-testid="findings-sr-cancel" style={s.btn} disabled={busy} onClick={onCancel} autoFocus>{t("findings.sr.cancel")}</button>
            <button type="button" data-testid="findings-sr-save" style={s.primaryBtn(busy)} disabled={busy} onClick={onSave}>{t("findings.sr.save")}</button>
          </div>
        </div>
      </div>
    </div>
  );
}

const panel: CSSProperties = {
  width: 288, flexShrink: 0, borderLeft: "1px solid #d5dbe1", background: "#fff", padding: 8, display: "flex",
  flexDirection: "column", minHeight: 0, fontSize: 12, color: "#1a1a1a",
};
const small: CSSProperties = { ...s.btn, padding: "1px 7px", fontSize: 12 };
const card: CSSProperties = { border: "1px solid #dfe6ee", borderRadius: 6, padding: "6px 8px", margin: "6px 0", cursor: "pointer" };
const cardOn: CSSProperties = { border: "2px solid #2b8aef", padding: "5px 7px", background: "#eef5ff" };
const warnBox: CSSProperties = { color: "#8a4b00", background: "#fdf0e3", border: "1px solid #e0b884", borderRadius: 4, padding: "4px 8px", margin: "6px 0" };
