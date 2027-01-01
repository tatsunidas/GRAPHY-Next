/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 断面に重ねているシリーズの名前・隠すボタン・値・注意（MPR・Slicer・3D 共通）。重ねていなければ何も出さない。 */
import type { CSSProperties } from "react";
import { useI18n } from "../i18n/i18n";
import type { FusionSections } from "./useMprFusion";

export function FusionBar({
  fusion, prefix, value, note,
}: {
  fusion: FusionSections;
  prefix: "mpr" | "slicer" | "viewer3d";
  /** カーソルの位置の前景の値（無ければ null）。 */
  value?: number | null;
  note?: string | null;
}) {
  const { t } = useI18n();
  if (!fusion.shared) return null;
  return (
    <span style={bar} data-testid={`${prefix}-fusion-bar`}>
      <b>{t("mpr.fusion.title")}</b>
      <button
        type="button"
        style={fusion.shown ? on : off}
        aria-pressed={fusion.shown}
        title={t("mpr.fusion.toggleHint")}
        onClick={fusion.toggle}
        data-testid={`${prefix}-fusion-toggle`}
      >
        {t("mpr.fusion.show")}
      </button>
      <span data-testid={`${prefix}-fusion-name`}>{fusion.shared.label}</span>
      {fusion.loading && <span style={sub} data-testid={`${prefix}-fusion-loading`}>{t("mpr.fusion.loading")}</span>}
      {value != null && fusion.shown && (
        <span data-testid={`${prefix}-fusion-value`} data-value={Number.isFinite(value) ? value : ""}>
          {Number.isFinite(value) ? `${Number(value.toPrecision(5))} ${fusion.unit || t("mpr.fusion.unitUnknown")}` : t("mpr.fusion.noValue")}
        </span>
      )}
      {note && <span style={sub} data-testid={`${prefix}-fusion-note`}>{note}</span>}
      {fusion.unconfirmed && <span style={warn} data-testid={`${prefix}-fusion-unconfirmed`}>{t("mpr.fusion.unconfirmed")}</span>}
      {fusion.problem && <span style={warn} data-testid={`${prefix}-fusion-problem`}>{t(`mpr.fusion.problem.${fusion.problem}`)}</span>}
    </span>
  );
}

const bar: CSSProperties = { display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 12 };
const off: CSSProperties = { background: "#1b1f25", color: "#e8eaed", border: "1px solid #3a424d", borderRadius: 5, padding: "1px 10px", cursor: "pointer", fontSize: 12 };
const on: CSSProperties = { ...off, background: "#ff6900", border: "1px solid #ff6900", color: "#111" };
const sub: CSSProperties = { color: "#8b939d" };
const warn: CSSProperties = { color: "#ffd666" };
