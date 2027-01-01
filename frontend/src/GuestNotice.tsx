/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { useState } from "react";
import { useI18n, type Locale } from "./i18n/i18n";

/** 製品サイトの GRAPHY-Next のダウンロードページ（OS ごとのインストーラが並ぶ）。 */
export function desktopDownloadUrl(locale: Locale): string {
  return locale === "en" ? "https://graphy.vis-ionary.com/en/next/download/" : "https://graphy.vis-ionary.com/next/download/";
}

/** 公開デモをログインせずに見ているときの知らせ。操作を隠さないよう左下に小さく出し、閉じられる。 */
export function GuestNotice() {
  const { t, locale } = useI18n();
  const [closed, setClosed] = useState(false);
  if (closed) return null;
  return (
    <div data-testid="guest-notice" style={guestNotice}>
      <span>{t("guest.message")}</span>
      <a data-testid="guest-login-link" href="/login?next=/" style={link}>
        {t("guest.login")}
      </a>
      <a data-testid="guest-desktop-link" href={desktopDownloadUrl(locale)} target="_blank" rel="noopener noreferrer" style={link}>
        {t("guest.desktop")}
      </a>
      <button data-testid="guest-notice-close" style={dismiss} onClick={() => setClosed(true)} aria-label={t("common.close")}>
        ✕
      </button>
    </div>
  );
}

const link: React.CSSProperties = { color: "#0b5cad", fontWeight: 600 };

const guestNotice: React.CSSProperties = {
  position: "fixed",
  left: 12,
  bottom: 34,
  zIndex: 1500,
  display: "flex",
  alignItems: "center",
  gap: 10,
  padding: "6px 12px",
  background: "#fff4ce",
  border: "1px solid #e6d8a8",
  borderRadius: 8,
  color: "#5a4b00",
  fontSize: 12,
  fontFamily: "system-ui, sans-serif",
};

const dismiss: React.CSSProperties = {
  marginLeft: "auto",
  border: "none",
  background: "transparent",
  cursor: "pointer",
  color: "#8a7b3a",
  fontSize: 14,
};
