/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 自動返送で送れていない DICOM があるときの知らせ（standalone のみ）。5 分以上滞っている、または相手に拒否された
 * ものがあるとき出す。閉じても、件数や送信先が変わればまた出す。
 */
import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { useI18n } from "../i18n/i18n";
import { fetchAutoSendStatus } from "../settings/autoSendApi";
import { needsNotice, noticeSignature, type AutoSendStatus } from "../settings/autoSendView";
import { requestOpenSettings } from "../settings/settingsOpenEvents";

const POLL_MS = 60_000;

export function AutoSendNotice() {
  const { t } = useI18n();
  const [st, setSt] = useState<AutoSendStatus | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);

  const poll = useCallback(async () => {
    try {
      setSt(await fetchAutoSendStatus());
    } catch {
      // web モード・古い backend には無い。知らせることが無いだけなので黙る
    }
  }, []);

  useEffect(() => {
    void poll();
    const id = setInterval(() => void poll(), POLL_MS);
    return () => clearInterval(id);
  }, [poll]);

  if (!st || !needsNotice(st) || dismissed === noticeSignature(st)) return null;
  return (
    <div data-testid="auto-send-notice" style={box}>
      <div style={{ fontWeight: 600, marginBottom: 4 }}>
        {t("autoSend.notice", { n: st.pending + st.rejected, ae: st.aeTitle })}
      </div>
      {st.lastError && <div style={{ fontSize: 12, color: "#8a5a00" }}>{st.lastError}</div>}
      <div style={{ textAlign: "right", marginTop: 6, display: "flex", gap: 8, justifyContent: "flex-end" }}>
        <button data-testid="auto-send-notice-open" onClick={() => requestOpenSettings("dicomSend")} style={{ fontSize: 12 }}>
          {t("autoSend.notice.open")}
        </button>
        <button data-testid="auto-send-notice-close" onClick={() => setDismissed(noticeSignature(st))} style={{ fontSize: 12 }}>
          {t("common.close")}
        </button>
      </div>
    </div>
  );
}

const box: CSSProperties = {
  position: "fixed",
  right: 16,
  bottom: 160,
  zIndex: 1050,
  maxWidth: 520,
  background: "#fffbe6",
  border: "1px solid #e6d27a",
  borderRadius: 6,
  padding: "10px 12px",
  boxShadow: "0 4px 16px rgba(0,0,0,0.15)",
  fontFamily: "system-ui, sans-serif",
};
