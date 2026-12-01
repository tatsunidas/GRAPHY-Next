/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 検査の一括削除・移動・コピーの確認と実行。DB テーブル管理の一括操作と、メイン画面の一覧の削除で共通。
import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { Study } from "../../api";
import { emitDbChanged } from "../../dbEvents";
import { DicomDate } from "../../i18n/dateFormat";
import { useI18n, type TFn } from "../../i18n/i18n";
import { exportPercent, runExportJob } from "../../mainscreen/exportJob";
import { formatBytes } from "../charts";
import { friendlyDbAdminError } from "../dbAdminErrors";
import { transferReasonKey } from "../dbTransferView";
import { TargetFolderPicker } from "../TargetFolderPicker";
import { useModalEscape } from "../../ui/useModalEscape";
import {
  cancelBulkJob,
  fetchBulkJob,
  preflightBulk,
  startBulk,
  type BulkJobStatus,
  type BulkOperation,
  type BulkOutcome,
  type BulkPreview,
} from "./bulkApi";
import { changedStudyUids, FORCED_REASONS, planOf, recordReasonCounts, type BulkPlan } from "./bulkView";

/** 確認に名前を並べる件数。残りは件数だけ出す。 */
export const CONFIRM_LIST_LIMIT = 5;

function errorText(message: string, t: TFn): string {
  const code = message.split(":")[0].trim();
  if (code === "busy") return t("dbadmin.bulk.error.busy");
  if (code === "preview-expired") return t("dbadmin.bulk.error.previewExpired");
  if (code === "cache-mode-unsupported" || code.startsWith("target-") || code === "not-enough-space" || code === "local-only") {
    const key = transferReasonKey(message);
    if (key) return t(key);
  }
  if (code === "study-not-found") return t("dbadmin.bulk.error.studyNotFound");
  return message;
}

const messageOf = (e: unknown, t: TFn) =>
  e instanceof Error ? errorText(e.message, t) : friendlyDbAdminError(e, t);

export function BulkOperationDialog({
  operation,
  studies,
  onClose,
  onFinished,
  pollMs = 500,
}: {
  operation: BulkOperation;
  /** 選んだ検査（名前の表示にも使う）。開いたときの内容で固定する。 */
  studies: Study[];
  onClose: () => void;
  /** 実行が終わった（完了・中止・失敗）。呼び出し側は一覧を読み直す。1 回だけ呼ぶ。 */
  onFinished: () => void;
  pollMs?: number;
}) {
  const { t } = useI18n();
  const [fixed] = useState(studies);
  const [preview, setPreview] = useState<BulkPreview | null>(null);
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [target, setTarget] = useState("");
  const [status, setStatus] = useState<BulkJobStatus | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancelRef = useRef(false);
  const [cancelAsked, setCancelAsked] = useState(false);

  useEffect(() => {
    let alive = true;
    preflightBulk(operation, fixed.map((s) => s.studyInstanceUid))
      .then((p) => alive && setPreview(p))
      .catch((e: unknown) => alive && setError(messageOf(e, t)));
    return () => {
      alive = false;
    };
    // 開いたときに 1 回だけ事前チェックする
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const byUid = new Map(fixed.map((s) => [s.studyInstanceUid, s]));
  const name = (uid: string) => {
    const s = byUid.get(uid);
    return s?.patientName || s?.patientId || uid;
  };
  const line = (uid: string) => {
    const s = byUid.get(uid);
    return (
      <>
        {name(uid)}
        {s?.studyDate && <> / <DicomDate value={s.studyDate} /></>}
        {s?.studyDescription && <> / {s.studyDescription}</>}
      </>
    );
  };

  const needsTarget = operation !== "delete";
  const plan: BulkPlan | null = preview ? planOf(preview.items, excluded) : null;
  const blockedByCache = needsTarget && !!preview?.cacheMode;
  const running = starting || (!!status && (status.state === "QUEUED" || status.state === "RUNNING"));
  const finished = !!status && !running;

  // 実行中の Esc は何もしない。それ以外は、この窓だけを閉じる
  useModalEscape(() => {
    if (!running) onClose();
  });

  const run = async () => {
    if (!preview || !plan) return;
    setStarting(true);
    setError(null);
    const seen: { last: BulkJobStatus | null } = { last: null };
    try {
      await runExportJob<BulkJobStatus>(
        {
          submit: () => startBulk(preview.previewId, [...excluded], needsTarget ? target : null),
          get: fetchBulkJob,
          cancel: cancelBulkJob,
        },
        (s) => {
          seen.last = s;
          setStatus(s);
        },
        () => cancelRef.current,
        pollMs,
      );
    } catch (e) {
      setError(messageOf(e, t));
      // 途中で状態を取れなくなった: 「実行中」のまま閉じられなくならないようにし、結果は分からないと示す
      if (seen.last) {
        seen.last = { ...seen.last, state: "FAILED", error: t("dbadmin.bulk.error.statusLost") };
        setStatus(seen.last);
      }
    } finally {
      setStarting(false);
    }
    const last = seen.last;
    // 始まらなかった（busy など）ときは、何も変わっていない
    if (!last) return;
    const changed = changedStudyUids(plan, last);
    if (changed.length > 0) {
      emitDbChanged({ reason: operation === "move" ? "study-move" : "study-delete", studyUids: changed });
    }
    onFinished();
  };

  const outcomes = (titleKey: string, list: BulkOutcome[], testId: string) =>
    list.length === 0 ? null : (
      <div data-testid={testId} style={{ marginTop: 8 }}>
        <div style={{ fontWeight: 600 }}>{t(titleKey, { n: list.length })}</div>
        <ul style={ul}>
          {list.map((o) => (
            <li key={o.studyUid}>
              {line(o.studyUid)}: {t(`dbadmin.bulk.outcome.${o.reason}`, { n: o.files })}
              {o.message ? ` (${o.message})` : ""}
            </li>
          ))}
        </ul>
      </div>
    );

  // 移動の荷物が確定したあと（移し元の削除中）は止められない
  const cancellable = !(operation === "move" && status?.phase === "deleting");
  const percent = status ? exportPercent(status) : null;

  return (
    <div style={backdrop} onClick={(e) => e.stopPropagation()}>
      <div role="dialog" aria-modal="true" data-testid="bulk-dialog" data-operation={operation} style={box}>
        <div style={{ fontWeight: 700, marginBottom: 8 }}>{t(`dbadmin.bulk.title.${operation}`)}</div>

        {!preview && !error && <div>{t("dbadmin.bulk.checking")}</div>}

        {preview && plan && !status && (
          <>
            <div data-testid="bulk-summary">
              {t("dbadmin.bulk.summary", { selected: preview.items.length, targets: plan.targets.length })}
            </div>
            <div style={note}>{t("dbadmin.bulk.size", { images: plan.images, size: formatBytes(plan.bytes) })}</div>

            {plan.forced.length > 0 && (
              <div data-testid="bulk-forced" style={warn}>
                <div style={{ fontWeight: 600 }}>{t("dbadmin.bulk.forced", { n: plan.forced.length })}</div>
                <ul style={ul}>
                  {plan.forced.slice(0, CONFIRM_LIST_LIMIT).map((i) => (
                    <li key={i.studyUid}>
                      {line(i.studyUid)}: {i.reasons.filter((r) => FORCED_REASONS.includes(r)).map((r) => t(`dbadmin.bulk.reason.${r}`)).join(", ")}
                    </li>
                  ))}
                </ul>
                {plan.forced.length > CONFIRM_LIST_LIMIT && <div>{t("dbadmin.bulk.more", { n: plan.forced.length - CONFIRM_LIST_LIMIT })}</div>}
              </div>
            )}

            {recordReasonCounts(preview.items).length > 0 && (
              <div data-testid="bulk-records" style={{ margin: "8px 0" }}>
                <div style={{ fontWeight: 600 }}>{t("dbadmin.bulk.records")}</div>
                {recordReasonCounts(preview.items).map(({ reason, n }) => (
                  <label key={reason} style={{ display: "flex", gap: 6, alignItems: "center", margin: "3px 0" }}>
                    <input
                      type="checkbox"
                      data-testid={`bulk-exclude-${reason}`}
                      checked={excluded.has(reason)}
                      onChange={() =>
                        setExcluded((cur) => {
                          const next = new Set(cur);
                          if (!next.delete(reason)) next.add(reason);
                          return next;
                        })
                      }
                    />
                    {t("dbadmin.bulk.exclude", { reason: t(`dbadmin.bulk.reason.${reason}`), n })}
                  </label>
                ))}
              </div>
            )}

            {plan.targets.length > 0 && (
              <>
                <div style={{ fontWeight: 600, marginTop: 8 }}>{t("dbadmin.bulk.targets")}</div>
                <ul style={ul} data-testid="bulk-targets">
                  {plan.targets.slice(0, CONFIRM_LIST_LIMIT).map((i) => (
                    <li key={i.studyUid}>{line(i.studyUid)}</li>
                  ))}
                </ul>
                {plan.targets.length > CONFIRM_LIST_LIMIT && <div>{t("dbadmin.bulk.more", { n: plan.targets.length - CONFIRM_LIST_LIMIT })}</div>}
              </>
            )}

            {operation === "delete" && (
              <div data-testid="bulk-delete-notes" style={{ whiteSpace: "pre-line", marginTop: 8 }}>
                {t("dbadmin.bulk.irreversible")}
                {"\n"}
                {preview.deleteFiles
                  ? `${t("dbadmin.delete.relatedNote")}\n${t("retention.warn.drive")}`
                  : t("dbadmin.bulk.filesKept")}
              </div>
            )}
            {operation === "move" && <div style={{ marginTop: 8 }}>{t("dbadmin.bulk.moveNote")}</div>}
            {blockedByCache && <div style={{ color: "#b00020", marginTop: 8 }}>{t("dbTransfer.reason.cacheModeUnsupported")}</div>}
            {needsTarget && !blockedByCache && (
              <div style={{ marginTop: 10 }}>
                <TargetFolderPicker target={target} onTarget={setTarget} onError={setError} disabled={starting} />
              </div>
            )}
          </>
        )}

        {status && (
          <div>
            {running && (
              <>
                <div data-testid="bulk-progress">
                  {t(`dbadmin.bulk.phase.${status.phase || "queued"}`)} {status.total > 0 && `${status.processed} / ${status.total}`}
                </div>
                <progress style={{ width: "100%" }} max={100} value={percent ?? undefined} />
                {operation === "delete" && <div style={note}>{t("dbadmin.bulk.cancelDeleteNote")}</div>}
              </>
            )}
            {finished && (
              <div data-testid="bulk-result">
                <div style={{ fontWeight: 600, color: status.state === "FAILED" ? "#b00020" : undefined }}>
                  {status.state === "FAILED"
                    ? t("dbadmin.bulk.result.failed", { error: errorText(status.error ?? "?", t) })
                    : status.state === "CANCELLED" && operation !== "delete"
                      ? t("dbadmin.bulk.result.cancelledTransfer")
                      : t(`dbadmin.bulk.result.${operation}`, { n: status.doneStudies })}
                </div>
                {operation !== "delete" && status.state === "DONE" && status.doneStudies > 0 && (
                  <div style={note}>{t("dbadmin.bulk.result.inbox")}</div>
                )}
                {outcomes("dbadmin.bulk.result.failedList", status.failed, "bulk-result-failed")}
                {outcomes("dbadmin.bulk.result.copiedOnlyList", status.copiedOnly, "bulk-result-copied-only")}
                {outcomes("dbadmin.bulk.result.skippedList", status.skipped, "bulk-result-skipped")}
              </div>
            )}
          </div>
        )}

        {error && <div data-testid="bulk-error" style={{ color: "#b00020", marginTop: 8 }}>{error}</div>}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, marginTop: 14 }}>
          {running && (
            <button
              type="button"
              data-testid="bulk-stop"
              style={btn}
              disabled={cancelAsked || !cancellable}
              onClick={() => {
                cancelRef.current = true;
                setCancelAsked(true);
              }}
            >
              {t("dbadmin.bulk.stop")}
            </button>
          )}
          {!running && (
            <button type="button" autoFocus data-testid="bulk-close" style={btn} onClick={onClose}>
              {finished ? t("common.close") : t("common.cancel")}
            </button>
          )}
          {!status && preview && plan && (
            <button
              type="button"
              data-testid="bulk-run"
              style={operation === "copy" ? primaryBtn : dangerBtn}
              disabled={starting || plan.targets.length === 0 || blockedByCache || (needsTarget && !target)}
              onClick={() => void run()}
            >
              {t(`dbadmin.bulk.run.${operation}`, { n: plan.targets.length })}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

const backdrop: CSSProperties = { position: "fixed", inset: 0, background: "rgba(0,0,0,0.35)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1100 };
const box: CSSProperties = { background: "#fff", color: "#222", borderRadius: 8, padding: 18, width: "min(600px, 94vw)", maxHeight: "88vh", overflow: "auto", fontSize: 13, textAlign: "left", boxShadow: "0 8px 30px rgba(0,0,0,0.3)" };
const note: CSSProperties = { fontSize: 12, color: "#666", marginTop: 4 };
const warn: CSSProperties = { margin: "8px 0", padding: "8px 10px", background: "#fff8e8", border: "1px solid #f0dca8", borderRadius: 6 };
const ul: CSSProperties = { margin: "4px 0", paddingLeft: 20 };
const btn: CSSProperties = { padding: "5px 12px", border: "1px solid #cdd5de", borderRadius: 6, background: "#fff", cursor: "pointer", fontSize: 13 };
const dangerBtn: CSSProperties = { ...btn, background: "#b00020", borderColor: "#b00020", color: "#fff" };
const primaryBtn: CSSProperties = { ...btn, background: "#0b5cad", borderColor: "#0b5cad", color: "#fff" };
