/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 施設の掲示の帯（保守・障害の案内）。時間枠の中だけ出し、手順のリンクを先頭に置く。
 * 本文はテキストのみ（HTML を解釈しない）。患者・検査の情報は参照しない。
 */
import { useMemo, useState, type CSSProperties } from "react";
import { openExternal } from "../help/links";
import { useI18n } from "../i18n/i18n";
import type { FacilityNotice, FacilityResponse } from "../settings/facilityView";
import { activeNotices, formatNoticeTime, isDismissed, loadDismissed, sanitizeNotices, saveDismissed } from "./noticeView";
import { useNoticeClock } from "./useNoticeClock";

/** 帯の地の色。白字とのコントラスト比 4.5 以上（テストで確かめる）。 */
export const NOTICE_COLORS: Record<FacilityNotice["severity"], string> = { outage: "#b00020", maintenance: "#8a5300", info: "#0b5cad" };

export function NoticeBanner({ res }: { res: FacilityResponse | null }) {
  const { t } = useI18n();
  const notices = useMemo(() => sanitizeNotices(res?.config?.notices), [res]);
  const now = useNoticeClock(notices);
  const [dismissed, setDismissed] = useState(loadDismissed);
  const shown = activeNotices(now, notices).filter((n) => !isDismissed(n, dismissed));
  if (!shown.length) return null;

  const close = (n: FacilityNotice) => {
    const next = { ...dismissed, [n.id]: n.endMs };
    setDismissed(next);
    saveDismissed(next);
  };

  return (
    <div data-testid="notice-banner" style={stack}>
      {shown.map((n) => (
        <div key={n.id} data-testid={`notice-banner-${n.id}`} data-severity={n.severity} role={n.severity === "outage" ? "alert" : "status"} style={{ ...bar, background: NOTICE_COLORS[n.severity] }}>
          {n.links.map((l, i) => (
            <button key={i} type="button" data-testid={`notice-banner-link-${n.id}${i ? `-${i}` : ""}`} title={l.url} style={{ ...link, color: NOTICE_COLORS[n.severity] }} onClick={() => openExternal(l.url)}>
              {l.title} ↗
            </button>
          ))}
          <strong>{n.title}</strong>
          {n.body && <span style={{ whiteSpace: "pre-wrap" }}>{n.body}</span>}
          {n.endMs !== null && !n.forced && <span>{t("notice.until", { time: formatNoticeTime(n.endMs) })}</span>}
          {n.severity === "info" && (
            <button type="button" data-testid={`notice-banner-close-${n.id}`} aria-label={t("notice.close")} title={t("notice.close")} style={closeBtn} onClick={() => close(n)}>
              ×
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

const stack: CSSProperties = { maxHeight: "30vh", overflowY: "auto", flexShrink: 0 };
const bar: CSSProperties = { display: "flex", flexWrap: "wrap", alignItems: "center", gap: 12, padding: "6px 12px", color: "#fff", fontSize: 13, borderBottom: "1px solid rgba(255,255,255,0.4)" };
const link: CSSProperties = { background: "#fff", border: 0, borderRadius: 4, padding: "4px 10px", fontWeight: 700, cursor: "pointer", font: "inherit" };
const closeBtn: CSSProperties = { marginLeft: "auto", background: "transparent", border: 0, color: "#fff", fontSize: 18, cursor: "pointer" };
