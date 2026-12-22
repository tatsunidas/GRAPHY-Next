/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 環境設定 ＞ 使用状況。機能ごとの使用回数を、この端末の中だけに日別で記録する（既定はオフ・外へは送らない）。
 * 設定と記録は main の userData（backend に載せない）。読み書きできるのはメインの窓だけ（他の窓では getUsage() が null）。
 */
import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { desktop, type UsageState } from "../desktopBridge";
import { useI18n } from "../i18n/i18n";
import { usageBars } from "./usageView";

type Load = "loading" | "unsupported" | "forbidden" | "ready";

export function UsagePanel() {
  const { t } = useI18n();
  const [load, setLoad] = useState<Load>("loading");
  const [state, setState] = useState<UsageState | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  const refresh = useCallback(async () => {
    const d = desktop();
    if (!d?.getUsage) return setLoad("unsupported");
    const s = await d.getUsage().catch(() => null);
    if (!s) return setLoad("forbidden");
    setState(s);
    setLoad("ready");
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (load === "loading") return null;
  if (load !== "ready" || !state) {
    return <p data-testid="usage-unavailable">{t(load === "forbidden" ? "usage.mainWindowOnly" : "usage.desktopOnly")}</p>;
  }

  const apply = async (call: Promise<{ ok: boolean; state?: UsageState }> | undefined) => {
    setMessage(null);
    const r = await call?.catch(() => ({ ok: false as const, state: undefined }));
    if (r?.state) setState(r.state);
    if (!r?.ok) setMessage(t("usage.failed"));
  };

  const exportCsv = async () => {
    setMessage(null);
    const r = await desktop()?.exportUsage?.().catch(() => ({ ok: false, error: "failed" }));
    if (r?.ok) setMessage(t("usage.exported"));
    else if (r?.error !== "cancelled") setMessage(t("usage.failed"));
  };

  const rows = usageBars(state.rows);
  return (
    <div data-testid="usage-panel">
      <label style={row}>
        <input type="checkbox" checked={state.enabled} onChange={(e) => void apply(desktop()?.setUsage?.({ enabled: e.target.checked }))} data-testid="usage-toggle" />
        <span>{t("usage.enable")}</span>
      </label>
      <p style={note}>{t("usage.note")}</p>
      <p style={note}>{t("usage.scope")}</p>
      {state.prefsError && <p style={warn}>{t("usage.prefsError")}</p>}
      {state.statsError && <p style={warn} data-testid="usage-stats-error">{t("usage.statsError")}</p>}

      <h4>{t("usage.last30")}</h4>
      {rows.length === 0 ? (
        <p style={note} data-testid="usage-empty">{t("usage.empty")}</p>
      ) : (
        <div>
          {rows.map((r) => (
            <div key={r.id} style={barRow} data-testid={`usage-row-${r.id}`}>
              <span style={barName}>{r.id}</span>
              <span style={barTrack}>
                <span style={{ ...bar, width: `${r.percent}%` }} />
              </span>
              <span style={barCount}>{r.count}</span>
            </div>
          ))}
        </div>
      )}

      <div style={row}>
        <button onClick={() => void exportCsv()} data-testid="usage-export">{t("usage.export")}</button>
        {confirming ? (
          <>
            <span>{t("usage.clearConfirm")}</span>
            <button
              onClick={() => {
                setConfirming(false);
                void apply(desktop()?.clearUsage?.());
              }}
              data-testid="usage-clear-ok"
            >
              {t("usage.clearOk")}
            </button>
            <button onClick={() => setConfirming(false)} data-testid="usage-clear-cancel">{t("usage.clearCancel")}</button>
          </>
        ) : (
          <button onClick={() => setConfirming(true)} data-testid="usage-clear">{t("usage.clear")}</button>
        )}
        <button onClick={() => void refresh()} data-testid="usage-refresh">{t("usage.refresh")}</button>
      </div>
      {message && <p style={note} data-testid="usage-message">{message}</p>}
      <p style={note}>{t("usage.file", { path: state.file })}</p>
    </div>
  );
}

const row: CSSProperties = { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", margin: "8px 0" };
const note: CSSProperties = { fontSize: 12, opacity: 0.8, margin: "4px 0", wordBreak: "break-all" };
const warn: CSSProperties = { fontSize: 12, color: "#e0a030", margin: "4px 0" };
const barRow: CSSProperties = { display: "grid", gridTemplateColumns: "minmax(140px, 40%) 1fr 48px", alignItems: "center", gap: 8, fontSize: 12, margin: "2px 0" };
const barName: CSSProperties = { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };
const barTrack: CSSProperties = { height: 8 };
const bar: CSSProperties = { display: "block", height: "100%", background: "#FF6900", borderRadius: 2 };
const barCount: CSSProperties = { textAlign: "right" };
