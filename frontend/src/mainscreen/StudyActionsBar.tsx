/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { useEffect, useState } from "react";
import type { Study } from "../api";
import { deleteRelatedNote, deleteStudy } from "../dbadmin/dbAdminApi";
import { friendlyDbAdminError } from "../dbadmin/dbAdminErrors";
import { setStudiesHidden } from "../dbadmin/hiddenApi";
import { emitDbChanged } from "../dbEvents";
import { DicomDate } from "../i18n/dateFormat";
import { useI18n } from "../i18n/i18n";
import { fetchSettings } from "../settings/settingsApi";

/** 削除の確認に名前を並べる件数。残りは件数だけ出す。 */
export const CONFIRM_LIST_LIMIT = 5;

interface Result {
  text: string;
  failures: { label: string; reason: string }[];
}

const studyLabel = (s: Study) => s.patientName || s.patientId || s.studyInstanceUid;

/**
 * 一覧でチェックした検査を、非表示にする・表示に戻す・削除する（standalone のみ）。
 */
export function StudyActionsBar({
  selected,
  hiddenUids,
  onDone,
}: {
  selected: Study[];
  /** 非表示の検査。null は取得できていない（非表示の操作を出さない）。 */
  hiddenUids: ReadonlySet<string> | null;
  /** 一覧の中身が変わった。親がチェックを外して読み直す。 */
  onDone: () => void;
}) {
  const { t } = useI18n();
  // 確認中・削除中の対象。途中で一覧が読み直されてチェックが外れても、対象は変わらない。
  const [confirming, setConfirming] = useState<Study[] | null>(null);
  const [deleteFiles, setDeleteFiles] = useState(true);
  const [progress, setProgress] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);

  // 失敗の内訳は、利用者が閉じるまで残す。
  useEffect(() => {
    if (!result || result.failures.length > 0) return;
    const id = setTimeout(() => setResult(null), 8000);
    return () => clearTimeout(id);
  }, [result]);

  const visible = selected.filter((s) => !hiddenUids?.has(s.studyInstanceUid));
  const hiddenSelected = selected.filter((s) => hiddenUids?.has(s.studyInstanceUid));

  const changeHidden = async (targets: Study[], hide: boolean) => {
    const uids = targets.map((s) => s.studyInstanceUid);
    setBusy(true);
    try {
      await setStudiesHidden(uids, hide);
      setResult({
        text: t(hide ? "study.actions.hide.result" : "study.actions.unhide.result", { n: uids.length }),
        failures: [],
      });
      emitDbChanged({ reason: hide ? "study-hide" : "study-unhide", studyUids: uids });
      onDone();
    } catch (e) {
      setResult({ text: t("study.actions.error"), failures: [{ label: "", reason: friendlyDbAdminError(e, t) }] });
    } finally {
      setBusy(false);
    }
  };

  const openConfirm = async () => {
    const targets = selected;
    setBusy(true);
    setResult(null);
    try {
      const s = await fetchSettings();
      setDeleteFiles(s["data.deleteFilesOnDisk"] !== "false");
    } catch {
      setDeleteFiles(true); // 分からないときは、消える範囲が広い方の注記を出す
    } finally {
      setBusy(false);
    }
    setConfirming(targets);
  };

  const runDelete = async () => {
    if (!confirming) return;
    const deleted: string[] = [];
    const failures: Result["failures"] = [];
    setBusy(true);
    for (const [i, s] of confirming.entries()) {
      setProgress(i + 1);
      try {
        await deleteStudy(s.studyInstanceUid);
        deleted.push(s.studyInstanceUid);
      } catch (e) {
        failures.push({ label: studyLabel(s), reason: friendlyDbAdminError(e, t) });
      }
    }
    setBusy(false);
    setProgress(null);
    setConfirming(null);
    setResult({
      text: failures.length
        ? t("study.actions.delete.partial", { ok: deleted.length, ng: failures.length })
        : t("study.actions.delete.result", { n: deleted.length }),
      failures,
    });
    if (deleted.length) emitDbChanged({ reason: "study-delete", studyUids: deleted });
    onDone();
  };

  if (selected.length === 0 && !result && !confirming) return null;

  return (
    <div style={bar} data-testid="study-actions-bar">
      {selected.length > 0 && hiddenUids && visible.length > 0 && (
        <button type="button" data-testid="study-hide" style={btn} disabled={busy} title={t("study.actions.hide.note")}
          onClick={() => void changeHidden(visible, true)}>
          {t("study.actions.hide")}
        </button>
      )}
      {hiddenSelected.length > 0 && (
        <button type="button" data-testid="study-unhide" style={btn} disabled={busy}
          onClick={() => void changeHidden(hiddenSelected, false)}>
          {t("study.actions.unhide")}
        </button>
      )}
      {selected.length > 0 && (
        <button type="button" data-testid="study-delete" style={{ ...btn, color: "#b00020" }} disabled={busy}
          onClick={() => void openConfirm()}>
          {t("study.actions.delete")}
        </button>
      )}
      {result && (
        <span data-testid="study-actions-result" style={{ fontSize: 12.5, color: result.failures.length ? "#b42318" : "#2e5d27" }}>
          {result.text}
          {result.failures.length > 0 && (
            <>
              <button type="button" style={{ ...btn, marginLeft: 8 }} onClick={() => setResult(null)}>
                {t("common.close")}
              </button>
              {result.failures.map((f, i) => (
                <span key={i} style={{ display: "block", marginTop: 4 }}>
                  {f.label ? `${f.label}: ${f.reason}` : f.reason}
                </span>
              ))}
            </>
          )}
        </span>
      )}
      {confirming && (
        <div style={backdrop}>
          <div role="dialog" aria-modal="true" data-testid="study-delete-dialog" style={dialog}>
            <div data-testid="study-delete-message" style={{ fontWeight: 700, marginBottom: 8 }}>
              {t("study.actions.delete.confirm", { n: confirming.length })}
            </div>
            <ul style={{ margin: "0 0 8px", paddingLeft: 20 }}>
              {confirming.slice(0, CONFIRM_LIST_LIMIT).map((s) => (
                <li key={s.studyInstanceUid}>
                  {studyLabel(s)}
                  {s.studyDate && <> / <DicomDate value={s.studyDate} /></>}
                  {s.studyDescription && <> / {s.studyDescription}</>}
                </li>
              ))}
            </ul>
            {confirming.length > CONFIRM_LIST_LIMIT && (
              <div style={{ marginBottom: 8 }}>{t("study.actions.delete.more", { n: confirming.length - CONFIRM_LIST_LIMIT })}</div>
            )}
            <div style={{ whiteSpace: "pre-line", marginBottom: 12 }}>
              {deleteRelatedNote(t("study.actions.delete.irreversible"), deleteFiles, t)}
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 10 }}>
              {progress !== null && (
                <span data-testid="study-delete-progress">{t("study.actions.delete.progress", { i: progress, n: confirming.length })}</span>
              )}
              <button type="button" autoFocus data-testid="study-delete-cancel" style={btn} disabled={busy} onClick={() => setConfirming(null)}>
                {t("common.cancel")}
              </button>
              <button type="button" data-testid="study-delete-confirm" style={dangerBtn} disabled={busy} onClick={() => void runDelete()}>
                {t("common.delete")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const bar: React.CSSProperties = { display: "flex", alignItems: "center", flexWrap: "wrap", gap: 10, margin: "6px 0 8px" };
const btn: React.CSSProperties = { padding: "4px 10px", border: "1px solid #cdd5de", borderRadius: 6, background: "#fff", cursor: "pointer", fontSize: 12.5 };
const dangerBtn: React.CSSProperties = { ...btn, background: "#b00020", borderColor: "#b00020", color: "#fff" };
const backdrop: React.CSSProperties = { position: "fixed", inset: 0, background: "rgba(0,0,0,0.35)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000 };
const dialog: React.CSSProperties = { background: "#fff", color: "#222", borderRadius: 8, padding: 18, width: "min(520px, 92vw)", maxHeight: "86vh", overflow: "auto", fontSize: 13, boxShadow: "0 8px 30px rgba(0,0,0,0.3)" };
