/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** ROI マネージャ上部の［戻す］［やり直し］。次に戻る操作の名前を出す。 */
import { useI18n } from "../i18n/i18n";
import { redoEdit, undoEdit, useEditState, type EditKind } from "../viewer/editHistory";

export function EditUndoBar({ nameOf }: { nameOf: (kind: EditKind, targetId: string) => string | undefined }) {
  const { t } = useI18n();
  const { undo, redo } = useEditState();
  const what = (e: { kind: EditKind; targetId: string }) => {
    const name = nameOf(e.kind, e.targetId);
    const kind = t(`roiMgr.editKind.${e.kind}`);
    return name ? `${kind}（${name}）` : kind;
  };
  const style = (enabled: boolean) =>
    ({ fontSize: 12, border: "1px solid #c8d0d8", borderRadius: 5, padding: "2px 8px", background: "#fff", color: enabled ? "#33404d" : "#aab3bc", cursor: enabled ? "pointer" : "default", maxWidth: "65%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }) as const;
  return (
    <div style={{ display: "flex", gap: 6, padding: "4px 8px" }}>
      <button type="button" data-testid="roi-mgr-undo" disabled={!undo} onClick={() => undoEdit()} style={style(!!undo)} title={t("roiMgr.undoHint")}>
        {undo ? t("roiMgr.undoOf", { what: what(undo) }) : t("roiMgr.undo")}
      </button>
      <button type="button" data-testid="roi-mgr-redo" disabled={!redo} onClick={() => redoEdit()} style={style(!!redo)} title={t("roiMgr.undoHint")}>
        {redo ? t("roiMgr.redoOf", { what: what(redo) }) : t("roiMgr.redo")}
      </button>
    </div>
  );
}
