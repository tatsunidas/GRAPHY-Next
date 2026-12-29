/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * シリーズの画素が AI の計算で作られたもの（保存した DICOM に AI の来歴がある派生画像・Parametric Map）かと、その表示。
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { httpGet } from "../http";
import { useI18n } from "../i18n/i18n";

export interface AiOrigin {
  generated: boolean;
  /** モデル名と版（複数なら「、」でつなぐ）。 */
  model: string;
}

const NONE: AiOrigin = { generated: false, model: "" };
const cache = new Map<string, Promise<AiOrigin>>();

export function fetchAiOrigin(seriesUid: string): Promise<AiOrigin> {
  let p = cache.get(seriesUid);
  if (!p) {
    p = httpGet<{ aiGenerated: boolean; algorithms: Array<{ name: string; version: string }> }>(
      `/api/ai-results/series/${encodeURIComponent(seriesUid)}`,
    ).then((r) =>
      r.aiGenerated === true
        ? { generated: true, model: (r.algorithms ?? []).map((a) => `${a.name} ${a.version}`).join(", ") }
        : NONE,
    );
    cache.set(seriesUid, p);
    // 失敗は覚えない（次の表示でもう一度確かめる）
    p.catch(() => cache.delete(seriesUid));
  }
  return p;
}

export function useAiOrigin(seriesUid: string): AiOrigin {
  const [state, setState] = useState<{ uid: string; origin: AiOrigin }>({ uid: "", origin: NONE });
  useEffect(() => {
    let live = true;
    fetchAiOrigin(seriesUid)
      .then((origin) => live && setState({ uid: seriesUid, origin }))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [seriesUid]);
  return state.uid === seriesUid ? state.origin : NONE;
}

/** タイルの画像の上に出す札。{@code data-ai-stamp} は、書き出す画像に帯を入れる目印（`viewer/aiStamp.ts`）。 */
export function AiGeneratedBadge({ seriesUid }: { seriesUid: string }): ReactNode {
  const { generated, model } = useAiOrigin(seriesUid);
  const { t } = useI18n();
  const anchor = useRef<HTMLSpanElement>(null);
  const viewport = useViewportElement(anchor, generated);
  if (!generated) return null;
  const badge = (
    <div data-ai-stamp data-testid="ai-generated-badge" style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: 6 }}>
      {/* 上下の端は方位の文字があるので、その内側に置く */}
      <div style={{ ...tag, top: 30, left: "50%", transform: "translateX(-50%)" }}>{t("inference.ai.badge")}</div>
      <div style={{ ...tag, bottom: 28, left: "50%", transform: "translateX(-50%)", fontWeight: 400 }} data-testid="ai-generated-model">
        {t("inference.ai.model", { model })}
      </div>
    </div>
  );
  // 画像の表示域の上に置く。表示域が無いタイル（動画など）は、タイルの内容の上に置く
  return (
    <>
      <span ref={anchor} style={{ display: "none" }} />
      {viewport ? createPortal(badge, viewport) : badge}
    </>
  );
}

/** 目印と同じ親の中の、画像の表示域。表示域は後から作られ、作り直されることもあるので、間隔をあけて見直す。 */
function useViewportElement(anchor: React.RefObject<HTMLElement>, active: boolean): Element | null {
  const [element, setElement] = useState<Element | null>(null);
  useEffect(() => {
    if (!active) return;
    const find = () => setElement(anchor.current?.parentElement?.querySelector(".viewport-element") ?? null);
    find();
    const timer = window.setInterval(find, 500);
    return () => window.clearInterval(timer);
  }, [anchor, active]);
  return element;
}

export function AiGeneratedThumbMark({ seriesUid }: { seriesUid: string }): ReactNode {
  return useAiOrigin(seriesUid).generated ? <ThumbTag /> : null;
}

function ThumbTag() {
  const { t } = useI18n();
  return (
    <span data-testid="ai-generated-thumb" style={{ ...tag, position: "absolute", left: 0, bottom: 0, fontSize: 9, padding: "0 2px", borderRadius: 2 }}>
      {t("inference.ai.thumb")}
    </span>
  );
}

const tag: React.CSSProperties = {
  position: "absolute", background: "#e8710a", color: "#000", fontWeight: 700, fontSize: 11,
  padding: "1px 6px", borderRadius: 4, whiteSpace: "nowrap",
};
