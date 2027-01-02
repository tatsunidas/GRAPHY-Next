/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 断面に出している塗りの一覧と、まとめて隠すボタン（MPR・Slicer 共通）。塗りも理由も無ければ何も出さない。 */
import type { CSSProperties } from "react";
import { useI18n } from "../i18n/i18n";
import type { MaskSections } from "./useMprMasks";

const MAX_NAMES = 6;

export function MaskBar({ masks, prefix, note }: { masks: MaskSections; prefix: "mpr" | "slicer"; note?: string | null }) {
  const { t } = useI18n();
  const n = masks.items.length;
  if (!n && !masks.problem) return null;
  return (
    <span style={bar} data-testid={`${prefix}-mask-bar`}>
      <b>{t("mpr.mask.title")}</b>
      {n > 0 && (
        <>
          <button
            type="button"
            style={masks.shown ? on : off}
            aria-pressed={masks.shown}
            title={t("mpr.mask.toggleHint")}
            onClick={masks.toggle}
            data-testid={`${prefix}-mask-toggle`}
          >
            {t("mpr.mask.show")}
          </button>
          {masks.items.slice(0, MAX_NAMES).map((s) => (
            <span key={`${s.label}${s.color.join(",")}`} style={name} data-testid={`${prefix}-mask-item`}>
              <span style={{ ...dot, background: `rgb(${s.color.join(",")})` }} />
              {s.label}
            </span>
          ))}
          <span style={sub} data-testid={`${prefix}-mask-count`}>{t("mpr.mask.count", { n })}</span>
          {note && <span style={sub} data-testid={`${prefix}-mask-note`}>{note}</span>}
        </>
      )}
      {masks.problem && <span style={warn} data-testid={`${prefix}-mask-problem`}>{t(`mpr.mask.problem.${masks.problem}`)}</span>}
    </span>
  );
}

const bar: CSSProperties = { display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 12 };
const off: CSSProperties = { background: "#1b1f25", color: "#e8eaed", border: "1px solid #3a424d", borderRadius: 5, padding: "1px 10px", cursor: "pointer", fontSize: 12 };
const on: CSSProperties = { ...off, background: "#ff6900", border: "1px solid #ff6900", color: "#111" };
const name: CSSProperties = { display: "inline-flex", alignItems: "center", gap: 4 };
const dot: CSSProperties = { width: 10, height: 10, borderRadius: 5, display: "inline-block" };
const sub: CSSProperties = { color: "#8b939d" };
const warn: CSSProperties = { color: "#ffd666" };
