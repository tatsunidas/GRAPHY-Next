/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 外部の AI クライアントから切り取りの保存が要求されたとき、利用者が［保存］を押したときだけ保存する確認の窓。 */
import { useI18n } from "../i18n/i18n";

export function CutSegConfirmDialog({ cuts, volumeMl, busy, onSave, onDecline }: { cuts: number; volumeMl: number; busy: boolean; onSave: () => void; onDecline: () => void }) {
  const { t } = useI18n();
  return (
    <div role="dialog" aria-modal="true" data-testid="viewer3d-cutseg-confirm" style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.55)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000 }}>
      <div style={{ background: "#161b20", border: "1px solid #2c343b", borderRadius: 8, padding: 16, width: 380, color: "#c7d0d8", fontSize: 13 }}>
        <div style={{ fontWeight: 600, marginBottom: 8 }}>{t("cutseg.confirm.title")}</div>
        <div style={{ lineHeight: 1.5 }}>{t("cutseg.confirm.body", { n: cuts, ml: volumeMl.toFixed(1) })}</div>
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 14 }}>
          <button disabled={busy} onClick={onDecline} data-testid="viewer3d-cutseg-confirm-decline" style={{ padding: "5px 12px" }}>
            {t("cutseg.confirm.decline")}
          </button>
          <button disabled={busy} onClick={onSave} data-testid="viewer3d-cutseg-confirm-save" style={{ padding: "5px 12px", background: "#0b5cad", color: "#fff", border: "1px solid #0b5cad", borderRadius: 5 }}>
            {t("cutseg.confirm.save")}
          </button>
        </div>
      </div>
    </div>
  );
}
