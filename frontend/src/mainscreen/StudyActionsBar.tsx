/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { useEffect, useState } from "react";
import type { Study } from "../api";
import { BulkOperationDialog } from "../dbadmin/bulk/BulkOperationDialog";
import { friendlyDbAdminError } from "../dbadmin/dbAdminErrors";
import { setStudiesHidden } from "../dbadmin/hiddenApi";
import { emitDbChanged } from "../dbEvents";
import { useI18n } from "../i18n/i18n";

interface Result {
  text: string;
  failures: { label: string; reason: string }[];
}

/**
 * 一覧でチェックした検査を、非表示にする・表示に戻す・削除する（standalone のみ）。
 */
export function StudyActionsBar({
  selected,
  hiddenUids,
  onDone,
  pollMs,
}: {
  selected: Study[];
  /** 非表示の検査。null は取得できていない（非表示の操作を出さない）。 */
  hiddenUids: ReadonlySet<string> | null;
  /** 一覧の中身が変わった。親がチェックを外して読み直す。 */
  onDone: () => void;
  /** 削除の進み具合を問い合わせる間隔（テストで短くする）。 */
  pollMs?: number;
}) {
  const { t } = useI18n();
  // 削除の確認・実行の窓を開いている対象。途中で一覧が読み直されてチェックが外れても、窓は残る。
  const [deleting, setDeleting] = useState<Study[] | null>(null);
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

  if (selected.length === 0 && !result && !deleting) return null;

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
          onClick={() => { setResult(null); setDeleting(selected); }}>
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
      {deleting && (
        <BulkOperationDialog
          operation="delete"
          studies={deleting}
          pollMs={pollMs}
          onClose={() => setDeleting(null)}
          onFinished={onDone}
        />
      )}
    </div>
  );
}

const bar: React.CSSProperties = { display: "flex", alignItems: "center", flexWrap: "wrap", gap: 10, margin: "6px 0 8px" };
const btn: React.CSSProperties = { padding: "4px 10px", border: "1px solid #cdd5de", borderRadius: 6, background: "#fff", cursor: "pointer", fontSize: 12.5 };
