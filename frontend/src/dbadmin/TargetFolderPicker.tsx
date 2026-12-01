/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 移し先の DB フォルダを選ぶ部品（デスクトップのみ。DB フォルダの一覧は Electron main が持つ）。
import { useEffect, useState, type CSSProperties } from "react";
import { useI18n } from "../i18n/i18n";
import { desktop, type DbFolderRow } from "../desktopBridge";
import { targetCandidates } from "./dbTransferView";

export function TargetFolderPicker({
  target,
  onTarget,
  onError,
  disabled,
}: {
  target: string;
  onTarget: (path: string) => void;
  onError: (message: string) => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const d = desktop();
  const [targets, setTargets] = useState<DbFolderRow[]>([]);

  useEffect(() => {
    if (!d?.dbFoldersList) return;
    d.dbFoldersList()
      .then((l) => {
        const c = targetCandidates(l.folders);
        setTargets(c);
        if (!target && c[0]) onTarget(c[0].path);
      })
      .catch((e: unknown) => onError(String(e)));
    // 開いたときに 1 回だけ読む
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pick = async () => {
    if (!d?.dbFoldersPick) return;
    const r = await d.dbFoldersPick(t("dbTransfer.pickTitle"));
    if (r.ok && r.folder) {
      const folder = r.folder;
      setTargets((ts) => (ts.some((x) => x.path === folder) ? ts : [...ts, { path: folder, isDefault: false, exists: true, active: false }]));
      onTarget(folder);
    } else if (!r.ok && !r.canceled) {
      onError(t("settings.dbFolder.error", { reason: t("dbTransfer.reason.targetNotDbFolder"), code: r.reason ?? "?" }));
    }
  };

  return (
    <>
      <div style={label}>{t("dbTransfer.target")}</div>
      {targets.length === 0 && <div style={note}>{t("dbTransfer.noTargets")}</div>}
      {targets.map((f) => (
        <label key={f.path} style={radioRow}>
          <input type="radio" name="db-target" disabled={disabled} checked={target === f.path} onChange={() => onTarget(f.path)} />
          <span style={{ wordBreak: "break-all" }}>{f.path}</span>
        </label>
      ))}
      <button type="button" data-testid="db-target-pick" style={btn} disabled={disabled} onClick={() => void pick()}>
        {t("dbTransfer.pick")}
      </button>
    </>
  );
}

const note: CSSProperties = { fontSize: 12, color: "#666", margin: "0 0 8px" };
const label: CSSProperties = { fontSize: 13, fontWeight: 600, margin: "6px 0 4px" };
const radioRow: CSSProperties = { display: "flex", gap: 6, alignItems: "flex-start", fontSize: 13, margin: "3px 0" };
const btn: CSSProperties = { padding: "4px 12px", fontSize: 13, cursor: "pointer" };
