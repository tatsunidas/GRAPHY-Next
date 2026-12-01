/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// DB テーブル管理の「検査の一括操作」タブ。検査を検索し、結果から選んでまとめてロック・コピー・移動・削除する。
import { useCallback, useEffect, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { fetchStudies, type Study, type StudyFilters } from "../../api";
import { desktop } from "../../desktopBridge";
import { DicomDate } from "../../i18n/dateFormat";
import { useI18n } from "../../i18n/i18n";
import { imageCount } from "../../imageCount";
import { cleanFilters } from "../../mainscreen/seriesScopeUtil";
import { fetchRetentionHolds, fetchRetentionStatus, setStudyLocks } from "../../settings/retentionApi";
import { applySort, sortIndicator, useTableSort, type Accessor } from "../../tableSort";
import { friendlyDbAdminError } from "../dbAdminErrors";
import { fromDa, toDa } from "../DbScopePicker";
import { usePatientMatch, withPatientMatch } from "../../patientMatch";
import { MatchModeSelect } from "../../ui/MatchModeSelect";
import { fetchHiddenStudies } from "../hiddenApi";
import type { BulkOperation } from "./bulkApi";
import { BulkOperationDialog } from "./BulkOperationDialog";

export const PAGE_SIZE = 100;

const modalities = (s: Study) => (s.modalities && s.modalities.length > 0 ? s.modalities.join(" / ") : (s.modality ?? ""));

const SORT: Record<string, Accessor<Study>> = {
  patientId: (s) => s.patientId,
  patientName: (s) => s.patientName,
  studyDate: (s) => s.studyDate,
  studyDescription: (s) => s.studyDescription,
  modality: modalities,
  numberOfInstances: (s) => imageCount(s),
};

export function BulkTab({ onChanged, pollMs }: { onChanged?: () => void; pollMs?: number }) {
  const { t } = useI18n();
  const [form, setForm] = useState<StudyFilters>({});
  // 最後に実行した検索の条件。null はまだ検索していない。
  const [applied, setApplied] = useState<StudyFilters | null>(null);
  const [studies, setStudies] = useState<Study[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [page, setPage] = useState(0);
  const { sort, toggleSort } = useTableSort();
  const [locks, setLocks] = useState<Set<string> | null>(null);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [cacheMode, setCacheMode] = useState(false);
  const [dialog, setDialog] = useState<{ operation: BulkOperation; studies: Study[] } | null>(null);
  const [unlocking, setUnlocking] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const canTransfer = !!desktop()?.dbFoldersList;
  const { match, choose } = usePatientMatch();

  const loadMarks = useCallback(async () => {
    // 取得できなければ（古い backend）印とロックの操作を出さない
    await Promise.all([
      fetchRetentionHolds().then((h) => setLocks(new Set(h.map((x) => x.studyUid))), () => setLocks(null)),
      fetchHiddenStudies().then((u) => setHidden(new Set(u)), () => setHidden(new Set())),
    ]);
  }, []);

  useEffect(() => {
    void loadMarks();
    fetchRetentionStatus().then((s) => setCacheMode(!!s.cacheMode), () => undefined);
  }, [loadMarks]);

  const search = async (filters: StudyFilters) => {
    setApplied(filters);
    setSelected(new Set());
    setPage(0);
    setError(null);
    setHint(null);
    setLoading(true);
    try {
      const [list] = await Promise.all([fetchStudies(filters), loadMarks()]);
      setStudies(list);
    } catch (e) {
      setStudies(null);
      setError(friendlyDbAdminError(e, t));
    } finally {
      setLoading(false);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const cleaned = cleanFilters(form);
    // 条件が空のまま全件を出さない（全件は専用のボタンで）
    if (!cleaned) {
      setHint(t("dbadmin.bulk.search.needCondition"));
      return;
    }
    void search(withPatientMatch(cleaned, match));
  };

  const sorted = applySort(studies ?? [], sort, SORT);
  const pageCount = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
  const current = Math.min(page, pageCount - 1);
  const rows = sorted.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE);
  const chosen = sorted.filter((s) => selected.has(s.studyInstanceUid));
  const chosenUids = chosen.map((s) => s.studyInstanceUid);
  const allSelected = sorted.length > 0 && chosen.length === sorted.length;

  const toggle = (uid: string) =>
    setSelected((cur) => {
      const next = new Set(cur);
      if (!next.delete(uid)) next.add(uid);
      return next;
    });

  const applyLocks = async (uids: string[], locked: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const holds = await setStudyLocks(uids, locked);
      setLocks(new Set(holds.map((h) => h.studyUid)));
    } catch (e) {
      setError(friendlyDbAdminError(e, t));
    } finally {
      setBusy(false);
      setUnlocking(null);
    }
  };

  const none = chosen.length === 0 || busy || loading;
  const lockedChosen = chosenUids.filter((u) => locks?.has(u)).length;
  const field = (key: keyof StudyFilters, label: string) => (
    <label style={fieldStyle}>
      {label}
      <input
        data-testid={`bulk-search-${key}`}
        style={input}
        value={(form[key] as string | undefined) ?? ""}
        onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
      />
    </label>
  );
  const patientField = (key: "patientId" | "patientName", label: string, which: "id" | "name") => (
    <div style={fieldStyle}>
      <span style={{ display: "flex", justifyContent: "space-between", gap: 6 }}>
        {label}
        <MatchModeSelect value={match[which]} onChange={(m) => choose({ [which]: m })} label={label} testId={`bulk-match-${which}`} />
      </span>
      <input
        data-testid={`bulk-search-${key}`}
        aria-label={label}
        style={{ ...input, width: 150 }}
        value={form[key] ?? ""}
        onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
      />
    </div>
  );
  const dateField = (key: "studyDateFrom" | "studyDateTo", label: string) => (
    <label style={fieldStyle}>
      {label}
      <input
        type="date"
        data-testid={`bulk-search-${key}`}
        style={input}
        value={fromDa(form[key])}
        onChange={(e) => setForm((f) => ({ ...f, [key]: toDa(e.target.value) }))}
      />
    </label>
  );
  const th = (key: string, label: string) => (
    <th style={thStyle}>
      <button type="button" style={thBtn} onClick={() => { toggleSort(key); setPage(0); }}>
        {label}
        {sortIndicator(sort, key)}
      </button>
    </th>
  );
  const td = (children: ReactNode) => <td style={tdStyle}>{children}</td>;

  return (
    <div data-testid="dbadmin-bulk" style={{ display: "flex", flexDirection: "column", gap: 8, height: "100%" }}>
      <form onSubmit={submit} style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "flex-end" }}>
        {patientField("patientId", t("field.patientId"), "id")}
        {patientField("patientName", t("field.patientName"), "name")}
        {dateField("studyDateFrom", t("dbadmin.bulk.search.from"))}
        {dateField("studyDateTo", t("dbadmin.bulk.search.to"))}
        {field("modality", t("field.modality"))}
        {field("accessionNumber", t("dbadmin.bulk.search.accession"))}
        <button type="submit" data-testid="bulk-search-submit" style={primary} disabled={loading}>
          {t("dbadmin.bulk.search.run")}
        </button>
        <button type="button" data-testid="bulk-search-all" style={btn} disabled={loading} onClick={() => {
          setForm({}); // 全件の結果の上に、前の条件が残らないように
          void search({});
        }}>
          {t("dbadmin.bulk.search.all")}
        </button>
      </form>
      {hint && <div data-testid="bulk-search-hint" style={{ fontSize: 12.5, color: "#8a5a00" }}>{hint}</div>}
      {error && <div style={{ color: "#b00020", fontSize: 13 }}>{error}</div>}
      {loading && <div>{t("common.loading")}</div>}

      {studies && !loading && (
        <>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
            <span data-testid="bulk-count" style={{ fontSize: 13 }}>
              {t("dbadmin.bulk.count", { total: sorted.length, selected: chosen.length })}
            </span>
            {locks && (
              <>
                <button type="button" data-testid="bulk-lock" style={btn} disabled={none} onClick={() => void applyLocks(chosenUids, true)}>
                  {t("dbadmin.bulk.action.lock")}
                </button>
                <button type="button" data-testid="bulk-unlock" style={btn} disabled={none || lockedChosen === 0}
                  onClick={() => setUnlocking(chosenUids.filter((u) => locks.has(u)))}>
                  {t("dbadmin.bulk.action.unlock")}
                </button>
              </>
            )}
            {canTransfer && (["copy", "move"] as const).map((op) => (
              <button key={op} type="button" data-testid={`bulk-${op}`} style={btn} disabled={none || cacheMode}
                onClick={() => setDialog({ operation: op, studies: chosen })}>
                {t(`dbadmin.bulk.action.${op}`)}
              </button>
            ))}
            <button type="button" data-testid="bulk-delete" style={{ ...btn, color: none ? "#aaa" : "#b00020", cursor: none ? "default" : "pointer" }} disabled={none}
              onClick={() => setDialog({ operation: "delete", studies: chosen })}>
              {t("dbadmin.bulk.action.delete")}
            </button>
          </div>
          {canTransfer && cacheMode && <div style={{ fontSize: 12, color: "#8a5a00" }}>{t("dbTransfer.reason.cacheModeUnsupported")}</div>}
          {unlocking && (
            <div data-testid="bulk-unlock-confirm" style={confirmBox}>
              <span>{t("dbadmin.bulk.unlockConfirm", { n: unlocking.length })}</span>
              <button type="button" data-testid="bulk-unlock-yes" style={btn} disabled={busy} onClick={() => void applyLocks(unlocking, false)}>
                {t("dbadmin.bulk.action.unlock")}
              </button>
              <button type="button" style={btn} disabled={busy} onClick={() => setUnlocking(null)}>
                {t("common.cancel")}
              </button>
            </div>
          )}

          {sorted.length === 0 ? (
            <div style={{ color: "#666" }}>{t("study.empty")}</div>
          ) : (
            <div style={{ overflow: "auto", flex: 1, minHeight: 0 }}>
              <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 12.5 }}>
                <thead>
                  <tr style={{ textAlign: "left", borderBottom: "2px solid #ddd" }}>
                    <th style={thStyle}>
                      <input
                        type="checkbox"
                        data-testid="bulk-select-all"
                        aria-label={t("dbadmin.bulk.selectAll", { n: sorted.length })}
                        title={t("dbadmin.bulk.selectAll", { n: sorted.length })}
                        checked={allSelected}
                        onChange={() => setSelected(allSelected ? new Set() : new Set(sorted.map((s) => s.studyInstanceUid)))}
                      />
                    </th>
                    {th("patientId", t("field.patientId"))}
                    {th("patientName", t("field.patientName"))}
                    {th("studyDate", t("field.studyDate"))}
                    {th("studyDescription", t("field.description"))}
                    {th("modality", t("field.modality"))}
                    {th("numberOfInstances", t("field.instanceCount"))}
                    <th style={thStyle}>{t("dbadmin.bulk.column.state")}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((s) => {
                    const uid = s.studyInstanceUid;
                    return (
                      <tr key={uid} data-testid={`bulk-row-${uid}`} style={{ borderBottom: "1px solid #eee" }}>
                        <td style={tdStyle}>
                          <input type="checkbox" data-testid={`bulk-check-${uid}`} aria-label={t("album.col.select")}
                            checked={selected.has(uid)} onChange={() => toggle(uid)} />
                        </td>
                        {td(s.patientId || "—")}
                        {td(s.patientName || "—")}
                        {td(s.studyDate ? <DicomDate value={s.studyDate} /> : "—")}
                        {td(s.studyDescription || "—")}
                        {td(modalities(s) || "—")}
                        {td(imageCount(s))}
                        <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>
                          {locks?.has(uid) && <span data-testid="bulk-locked-mark" title={t("retention.lock.on.title")}>🔒 </span>}
                          {hidden.has(uid) && <span style={badge}>{t("study.hidden.badge")}</span>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {sorted.length > PAGE_SIZE && (
            <div style={{ display: "flex", alignItems: "center", gap: 12, fontSize: 13 }}>
              <button type="button" style={btn} disabled={current === 0} onClick={() => setPage(current - 1)}>
                ‹ {t("page.prev")}
              </button>
              <span>
                {t("page.indicator", {
                  from: current * PAGE_SIZE + 1,
                  to: Math.min(sorted.length, (current + 1) * PAGE_SIZE),
                  total: sorted.length,
                  page: current + 1,
                  pages: pageCount,
                })}
              </span>
              <button type="button" data-testid="bulk-page-next" style={btn} disabled={current >= pageCount - 1} onClick={() => setPage(current + 1)}>
                {t("page.next")} ›
              </button>
            </div>
          )}
        </>
      )}

      {dialog && (
        <BulkOperationDialog
          operation={dialog.operation}
          studies={dialog.studies}
          pollMs={pollMs}
          onClose={() => setDialog(null)}
          onFinished={() => {
            onChanged?.();
            // 結果の窓は開いたまま、一覧を同じ条件で読み直す（選択は外れる）
            if (applied) void search(applied);
          }}
        />
      )}
    </div>
  );
}

const fieldStyle: CSSProperties = { display: "flex", flexDirection: "column", gap: 2, fontSize: 11.5, color: "#556" };
const input: CSSProperties = { padding: "5px 7px", border: "1px solid #cdd5de", borderRadius: 6, fontSize: 13, width: 130 };
const btn: CSSProperties = { padding: "5px 11px", border: "1px solid #cdd5de", borderRadius: 6, background: "#fff", cursor: "pointer", fontSize: 12.5 };
const primary: CSSProperties = { ...btn, background: "#0b5cad", borderColor: "#0b5cad", color: "#fff" };
const thStyle: CSSProperties = { padding: "5px 8px", position: "sticky", top: 0, background: "#fff" };
const thBtn: CSSProperties = { border: "none", background: "transparent", padding: 0, cursor: "pointer", fontWeight: 600, fontSize: 12.5 };
const tdStyle: CSSProperties = { padding: "5px 8px" };
const badge: CSSProperties = { padding: "0 5px", border: "1px solid #b8c0c9", borderRadius: 4, fontSize: 11, color: "#5a6672", background: "#f1f3f5" };
const confirmBox: CSSProperties = { display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", padding: "6px 10px", background: "#fff8e8", border: "1px solid #f0dca8", borderRadius: 6, fontSize: 13 };
