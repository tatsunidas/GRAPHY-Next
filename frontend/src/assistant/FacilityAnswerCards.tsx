/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 「施設の資料」モードの答え。資料の項目そのもの（題名・メモ・開くリンク）を出す。文章は生成せず、リンクの中身も読まない。
import type { CSSProperties } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { openExternal } from "../help/links";
import { MarkdownPreviewBoundary } from "../report/MarkdownEditor";
import { contactUrl } from "../mainscreen/resourcePanelView";
import type { UiFacilityAnswer, UiFacilityCard } from "./chatState";
import type { FacilityHit } from "./facilityAnswer";
import type { FacilityConfig } from "../settings/facilityView";

const EXCERPT_CHARS = 160;

export function toUiFacilityAnswer(hits: FacilityHit[], config: FacilityConfig | null): UiFacilityAnswer {
  const cards: UiFacilityCard[] = hits.map((h) => {
    const raw = [h.item.note, h.item.body].filter((s): s is string => !!s).join(" ").replace(/\s+/g, " ");
    return {
      id: h.item.id,
      path: h.path,
      title: h.item.title,
      excerpt: raw.length > EXCERPT_CHARS ? `${raw.slice(0, EXCERPT_CHARS)}…` : raw,
      url: h.item.url,
    };
  });
  return { cards, updatedAt: config?.updatedAt ?? null, contact: config?.contact ?? null };
}

export function FacilityAnswerCards({ a, t }: { a: UiFacilityAnswer; t: (k: string, v?: Record<string, string | number>) => string }) {
  const contact = a.contact ? (
    <button type="button" style={linkBtn} data-testid="facility-answer-contact" onClick={() => openExternal(contactUrl(a.contact!, t("resource.contact.subject")))}>
      {t("resource.contact")} ↗
    </button>
  ) : null;
  if (!a.cards.length) {
    return (
      <div data-testid="facility-answer-none">
        <div>{t("assistant.facility.none")}</div>
        {contact}
      </div>
    );
  }
  return (
    <div data-testid="facility-answer">
      <div style={dim}>{t("assistant.facility.found", { n: a.cards.length })}</div>
      {a.cards.map((c) => (
        <div key={c.id} style={card} data-testid={`facility-answer-card-${c.id}`}>
          {c.path.length > 0 && <div style={dim}>{c.path.join(" › ")}</div>}
          <strong>{c.title}</strong>
          {c.excerpt && <div style={{ overflowWrap: "anywhere" }}>{c.excerpt}</div>}
          {c.url && (
            <button type="button" style={linkBtn} title={c.url} data-testid={`facility-answer-open-${c.id}`} onClick={() => openExternal(c.url!)}>
              {t("resource.open")} ↗
            </button>
          )}
        </div>
      ))}
      <div style={dim}>
        {a.updatedAt ? `${t("resource.updated", { date: a.updatedAt })} ` : ""}
        {contact}
      </div>
    </div>
  );
}

const dim: CSSProperties = { color: "#9aa0a6", fontSize: 12, marginTop: 4 };
const card: CSSProperties = { marginTop: 6, padding: "6px 8px", border: "1px solid #3a3b3f", borderRadius: 6, display: "flex", flexDirection: "column", gap: 2, fontSize: 13 };
const linkBtn: CSSProperties = { background: "none", border: "none", color: "#8ab4f8", cursor: "pointer", fontSize: 12, padding: 0, alignSelf: "flex-start" };

/** 要約の本文でリンクにしてよい URL: 今回の項目の URL と連絡先だけ（設定にあるもの）。モデルが作った URL は含まれない。 */
export function allowedUrlsOf(a: UiFacilityAnswer): string[] {
  return Array.from(new Set([...a.cards.map((c) => c.url), a.contact].filter((u): u is string => !!u)));
}

/**
 * AI の要約。🔴 リンクは設定にある URL だけ押せる（それ以外は文字のまま。URL は隠さず括弧で見せる）。
 * 🔴 画像は出さない（モデルが作った外部 URL を読みに行かせない）。
 */
export function FacilitySummary({ text, allowed, t }: { text: string; allowed: string[]; t: (k: string, v?: Record<string, string | number>) => string }) {
  const ok = new Set(allowed);
  return (
    <div data-testid="facility-summary">
      <div className="assistant-md" style={{ marginTop: 8 }}>
        <MarkdownPreviewBoundary source={text}>
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            components={{
              img: () => null,
              a: ({ href, children }) =>
                href && ok.has(href) ? (
                  <button type="button" style={linkBtn} title={href} data-testid="facility-summary-link" onClick={() => openExternal(href)}>
                    {children} ↗
                  </button>
                ) : (
                  <span data-testid="facility-summary-nolink">{children}{href ? ` (${href})` : ""}</span>
                ),
            }}
          >
            {text}
          </ReactMarkdown>
        </MarkdownPreviewBoundary>
      </div>
      <div style={dim}>{t("assistant.facility.summaryNote")}</div>
    </div>
  );
}
