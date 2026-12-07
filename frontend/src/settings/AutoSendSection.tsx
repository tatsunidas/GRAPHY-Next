/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { useCallback, useEffect, useState } from "react";
import { fetchRemoteAes, type RemoteAe } from "../api";
import { formatDateTime, useDateFormat } from "../i18n/dateFormat";
import { useI18n } from "../i18n/i18n";
import { AUTO_SEND_AE_KEY, clearAutoSend, fetchAutoSendStatus, retryAutoSend } from "./autoSendApi";
import type { AutoSendStatus } from "./autoSendView";
import { saveSettings } from "./settingsApi";

const POLL_MS = 5000;

/**
 * GRAPHY が作った DICOM（SR・GSPS・SEG・派生シリーズなど）を、選んだ送信先へ自動で送る設定と状態。
 * 外部への送信なので既定はオフ。送信先を選ぶとき（オンにする・替える）は確認のチェックを要る。
 * standalone だけ（web では作った DICOM は PACS へ直接書かれる。REST が 404 なら何も出さない）。
 */
export function AutoSendSection() {
  const { t } = useI18n();
  useDateFormat(); // 書式の設定が変わったら再描画する
  const [status, setStatus] = useState<AutoSendStatus | null>(null);
  const [aes, setAes] = useState<RemoteAe[]>([]);
  const [selected, setSelected] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error: boolean } | null>(null);
  const [available, setAvailable] = useState(true);

  const refresh = useCallback(async () => {
    try {
      setStatus(await fetchAutoSendStatus());
    } catch {
      /* 一時的な失敗は次の周期で取り直す */
    }
  }, []);

  useEffect(() => {
    let alive = true;
    Promise.all([fetchAutoSendStatus(), fetchRemoteAes()])
      .then(([s, list]) => {
        if (!alive) return;
        setStatus(s);
        setAes(list);
        setSelected(s.aeTitle);
      })
      .catch(() => { if (alive) setAvailable(false); });
    const id = setInterval(() => void refresh(), POLL_MS);
    return () => { alive = false; clearInterval(id); };
  }, [refresh]);

  if (!available || !status) return null;

  const changed = selected !== status.aeTitle;
  const needConfirm = changed && selected !== "";
  const knownSelected = selected === "" || aes.some((a) => a.aeTitle === selected);

  const save = async () => {
    if (needConfirm && !confirmed) {
      setMsg({ text: t("autoSend.needConfirm"), error: true });
      return;
    }
    setSaving(true);
    setMsg(null);
    try {
      await saveSettings({ [AUTO_SEND_AE_KEY]: selected });
      setConfirmed(false);
      setMsg({ text: t(selected === "" ? "autoSend.savedOff" : "autoSend.saved", { ae: selected }), error: false });
      await refresh();
    } catch (e) {
      setMsg({ text: t("autoSend.saveFail", { error: e instanceof Error ? e.message : String(e) }), error: true });
    } finally {
      setSaving(false);
    }
  };

  const retry = async () => {
    setMsg(null);
    try {
      const r = await retryAutoSend();
      setMsg({ text: t("autoSend.retried", { n: r.requeued }), error: false });
      await refresh();
    } catch (e) {
      setMsg({ text: t("autoSend.saveFail", { error: e instanceof Error ? e.message : String(e) }), error: true });
    }
  };

  const clear = async () => {
    setConfirmClear(false);
    try {
      const r = await clearAutoSend();
      setMsg({ text: t("autoSend.cleared", { n: r.removed }), error: false });
      await refresh();
    } catch (e) {
      setMsg({ text: t("autoSend.saveFail", { error: e instanceof Error ? e.message : String(e) }), error: true });
    }
  };

  const waiting = status.pending + status.rejected;

  return (
    <div data-testid="auto-send-section" style={{ marginTop: 26, borderTop: "1px solid #e6eaee", paddingTop: 16 }}>
      <div style={{ fontSize: 14, fontWeight: 700, color: "#33404d", marginBottom: 4 }}>{t("autoSend.title")}</div>
      <p style={{ fontSize: 12.5, color: "#6b7785", marginTop: 0 }}>{t("autoSend.help")}</p>

      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <label style={{ fontSize: 12.5, color: "#33404d" }}>{t("autoSend.dest")}</label>
        <select data-testid="auto-send-ae" value={selected} onChange={(e) => { setSelected(e.target.value); setConfirmed(false); }}
          style={{ padding: "5px 8px", border: "1px solid #cdd5de", borderRadius: 5, fontSize: 13, minWidth: 220 }}>
          <option value="">{t("autoSend.off")}</option>
          {!knownSelected && <option value={selected}>{selected}</option>}
          {aes.map((a) => (
            <option key={a.aeTitle} value={a.aeTitle}>{`${a.aeTitle} (${a.host}:${a.port})`}</option>
          ))}
        </select>
        <button data-testid="auto-send-save" onClick={() => void save()} disabled={saving || !changed}
          style={{ ...saveBtn, background: saving || !changed ? "#9fb6cf" : "#0b5cad", cursor: saving || !changed ? "default" : "pointer" }}>
          {saving ? t("common.saving") : t("common.save")}
        </button>
      </div>

      {needConfirm && (
        <div style={warnBox}>
          <div>{t("autoSend.confirm.text")}</div>
          <label style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 13, marginTop: 6, cursor: "pointer" }}>
            <input data-testid="auto-send-confirm" type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
            {t("autoSend.confirm.check")}
          </label>
        </div>
      )}

      <div data-testid="auto-send-status" style={{ marginTop: 12, fontSize: 12.5, color: "#33404d" }}>
        {!status.enabled ? (
          <div data-testid="auto-send-off">{t("autoSend.status.off")}</div>
        ) : (
          <>
            <div>
              {t("autoSend.status.counts", { ae: status.aeTitle })}{" "}
              <b data-testid="auto-send-pending">{status.pending}</b>
              {t("autoSend.status.pending")} / <b data-testid="auto-send-rejected">{status.rejected}</b>
              {t("autoSend.status.rejected")}
            </div>
            {status.lastError && waiting > 0 && (
              <div data-testid="auto-send-error" style={{ color: "#8a5a00" }}>{t("autoSend.status.lastError", { error: status.lastError })}</div>
            )}
            {status.lastSentAt > 0 && <div>{t("autoSend.status.lastSent", { at: formatDateTime(status.lastSentAt, { seconds: true }) })}</div>}
          </>
        )}
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 10, flexWrap: "wrap" }}>
        <button data-testid="auto-send-retry" onClick={() => void retry()} disabled={!status.enabled || waiting === 0} style={subBtn}>
          {t("autoSend.retry")}
        </button>
        {!confirmClear ? (
          <button data-testid="auto-send-clear" onClick={() => setConfirmClear(true)} disabled={waiting === 0} style={subBtn}>
            {t("autoSend.clear")}
          </button>
        ) : (
          <span style={{ fontSize: 12.5 }}>
            {t("autoSend.clear.ask", { n: waiting })}{" "}
            <button data-testid="auto-send-clear-ok" onClick={() => void clear()} style={subBtn}>{t("autoSend.clear.ok")}</button>{" "}
            <button onClick={() => setConfirmClear(false)} style={subBtn}>{t("common.cancel")}</button>
          </span>
        )}
        {msg && <span data-testid="auto-send-msg" style={{ fontSize: 12, color: msg.error ? "#b00020" : "#2e5d27" }}>{msg.text}</span>}
      </div>
    </div>
  );
}

const saveBtn: React.CSSProperties = { padding: "6px 16px", border: "none", borderRadius: 6, color: "#fff", fontSize: 13 };
const subBtn: React.CSSProperties = { padding: "6px 14px", border: "1px solid #cdd5de", borderRadius: 6, background: "#fff", fontSize: 13, cursor: "pointer" };
const warnBox: React.CSSProperties = {
  marginTop: 8, padding: "8px 10px", background: "#fff6e0", border: "1px solid #ecd9a6", borderRadius: 6, fontSize: 12.5, color: "#5c4300",
};
