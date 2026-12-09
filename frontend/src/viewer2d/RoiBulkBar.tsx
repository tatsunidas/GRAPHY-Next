/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import type React from "react";
import { useI18n } from "../i18n/i18n";

const btn: React.CSSProperties = { border: "1px solid #cdd5de", borderRadius: 5, background: "#fff", cursor: "pointer", fontSize: 12, padding: "1px 6px" };
const delBtn: React.CSSProperties = { ...btn, border: "1px solid #e3c2c2" };

/** ROI マネージャの一括操作（同名を選ぶ・選択を削除）。状態は持たず、判断は親が渡す。 */
export function RoiBulkBar({
  selectedCount,
  canSelectSameName,
  onSelectSameName,
  onDeleteSelected,
  onRenameSelected,
}: {
  selectedCount: number;
  canSelectSameName: boolean;
  onSelectSameName: () => void;
  onDeleteSelected: () => void;
  onRenameSelected: () => void;
}) {
  const { t } = useI18n();
  return (
    <>
      <button onClick={onSelectSameName} disabled={!canSelectSameName} style={btn} title={t("roiMgr.bulk.selectSameNameTitle")} data-testid="roi-bulk-select-same-name">
        {t("roiMgr.bulk.selectSameName")}
      </button>
      <button onClick={onRenameSelected} disabled={selectedCount === 0} style={btn} title={t("roiMgr.bulk.renameTitle")} data-testid="roi-bulk-rename">
        ✎ {t("roiMgr.bulk.rename")} ({selectedCount})
      </button>
      <button onClick={onDeleteSelected} disabled={selectedCount === 0} style={delBtn} title={t("roiMgr.bulk.deleteSelectedTitle")} data-testid="roi-bulk-delete-selected">
        🗑 {t("roiMgr.bulk.deleteSelected")} ({selectedCount})
      </button>
    </>
  );
}
