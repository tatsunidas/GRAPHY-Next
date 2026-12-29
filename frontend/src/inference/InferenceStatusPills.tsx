/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 状態バーの推論サーバーの札。押すと内訳。サーバーが返さない値は「情報なし」（0 で埋めない）。
import { useState } from "react";
import { formatClockTime } from "../i18n/dateFormat";
import { useI18n } from "../i18n/i18n";
import { requestOpenSettings } from "../settings/settingsOpenEvents";
import { gib, pillText } from "./statusText";
import { useInferenceStatus } from "./useInferenceStatus";

export function InferenceStatusPills() {
  const { t } = useI18n();
  const list = useInferenceStatus();
  const [open, setOpen] = useState<string | null>(null);
  return (
    <>
      {list.map((s) => {
        const bad = s.state === "unreachable" || s.state === "unauthorized";
        return (
          <span key={s.id} style={{ position: "relative" }}>
            <button
              type="button"
              style={{ ...pill, color: bad ? "#b00020" : "inherit", borderColor: bad ? "#cf4f4f" : "#9db3c8" }}
              aria-expanded={open === s.id}
              onClick={() => setOpen(open === s.id ? null : s.id)}
              data-testid={`statusbar-inference-${s.id}`}
            >
              {pillText(t, s)}
            </button>
            {open === s.id ? (
              <div style={popup} data-testid="statusbar-inference-detail">
                <Row k={t("inference.status.server")} v={s.label} />
                <Row k="GPU" v={s.gpu ? s.gpu.name : t("inference.status.noInfo")} />
                <Row
                  k={t("inference.status.memory")}
                  v={s.gpu ? t("inference.status.memory.value", { used: gib(s.gpu.memoryUsedMiB), total: gib(s.gpu.memoryTotalMiB) }) : t("inference.status.noInfo")}
                />
                <Row
                  k={t("inference.status.utilization")}
                  v={s.gpu && s.gpu.utilizationPercent !== null ? `${s.gpu.utilizationPercent} %` : t("inference.status.noInfo")}
                />
                <Row k={t("inference.status.checkedAt")} v={formatClockTime(s.checkedAt, { seconds: true })} />
                <button
                  type="button"
                  style={{ ...pill, marginTop: 6 }}
                  onClick={() => {
                    setOpen(null);
                    requestOpenSettings("compute");
                  }}
                >
                  {t("inference.status.openSettings")}
                </button>
              </div>
            ) : null}
          </span>
        );
      })}
    </>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div style={{ display: "flex", gap: 10 }}>
      <span style={{ width: 90, color: "#6b7785" }}>{k}</span>
      <span>{v}</span>
    </div>
  );
}

const pill: React.CSSProperties = {
  border: "1px solid #9db3c8", borderRadius: 10, background: "transparent", color: "inherit",
  fontSize: 11, padding: "0 8px", cursor: "pointer", whiteSpace: "nowrap",
};
const popup: React.CSSProperties = {
  position: "absolute", bottom: "calc(100% + 6px)", left: 0, zIndex: 3000, background: "#fff", color: "#222",
  border: "1px solid #cdd5de", borderRadius: 4, padding: "8px 10px", fontSize: 12, whiteSpace: "nowrap",
  boxShadow: "0 4px 16px rgba(0,0,0,0.2)", textAlign: "left",
};
