/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** ROI 計測結果の中の「2 つの ROI の比較」欄。対象 A と参照 B の平均から、比・差・コントラストを出す。 */
import { useI18n } from "../i18n/i18n";
import { compareRoiValues, type RoiCompareMetric } from "../viewer/roiCompare";
import { formatNumber, valueUnitLabel } from "../viewer/roiStatsText";
import { compareNoticeKeys, type CompareChoice } from "./roiCompareView";

export function RoiCompareSection({
  choices,
  a,
  b,
  onChange,
}: {
  choices: CompareChoice[];
  a: CompareChoice;
  b: CompareChoice;
  onChange: (next: { a: string; b: string }) => void;
}) {
  const { t } = useI18n();
  const result = compareRoiValues(a.value, b.value);
  const unit = a.value ? valueUnitLabel(a.value.unit, t) : "";
  const mean = (c: CompareChoice) => (c.value ? formatNumber(c.value.mean) : "—");
  const meanWithUnit = (c: CompareChoice) => (c.value ? `${mean(c)} ${valueUnitLabel(c.value.unit, t)}`.trim() : "—");

  const card = (id: string, title: string, metric: RoiCompareMetric, sub: string, digits = 2) => (
    <div style={cardStyle} data-testid={`roi-compare-${id}`}>
      <div>{title}</div>
      {metric.value === null ? (
        <div style={{ ...big, color: "#8a95a1" }} data-testid={`roi-compare-${id}-value`}>{t("roiCompare.na")}</div>
      ) : (
        <div style={big} data-testid={`roi-compare-${id}-value`}>{formatNumber(metric.value, digits)}</div>
      )}
      <div style={dim}>{metric.value === null ? "" : sub}</div>
    </div>
  );

  const select = (value: string, testid: string, onSelect: (uid: string) => void) => (
    <select value={value} onChange={(e) => onSelect(e.target.value)} style={selectStyle} data-testid={testid}>
      {choices.map((c) => (
        <option key={c.uid} value={c.uid}>{`${c.index} ${c.label}`}</option>
      ))}
    </select>
  );

  return (
    <div style={box} data-testid="roi-compare">
      <div style={{ fontWeight: 600 }}>{t("roiCompare.title")}</div>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
        <span>{t("roiCompare.target")}</span>
        {select(a.uid, "roi-compare-a", (uid) => onChange({ a: uid, b: b.uid }))}
        <button style={swap} data-testid="roi-compare-swap" onClick={() => onChange({ a: b.uid, b: a.uid })}>⇄ {t("roiCompare.swap")}</button>
        <span>{t("roiCompare.reference")}</span>
        {select(b.uid, "roi-compare-b", (uid) => onChange({ a: a.uid, b: uid }))}
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 6 }}>
        {card("ratio", t("roiCompare.ratio"), result.ratio, `${mean(a)} ÷ ${mean(b)}`)}
        {card("difference", t("roiCompare.difference"), result.difference, unit)}
        {card("michelson", t("roiCompare.michelson"), result.michelson, "(A − B) ÷ (A + B)", 3)}
        {card("weber", t("roiCompare.weber"), result.weber, "(A − B) ÷ B")}
      </div>
      {compareNoticeKeys(a.value, b.value, result).map((key) => (
        <div key={key} style={{ color: "#b26a00" }} data-testid="roi-compare-warn">⚠ {t(key)}</div>
      ))}
      <div style={dim}>{t("roiCompare.note", { a: meanWithUnit(a), b: meanWithUnit(b) })}</div>
    </div>
  );
}

const box: React.CSSProperties = { padding: "8px 10px", borderTop: "1px solid #e6eaee", display: "flex", flexDirection: "column", gap: 6, color: "#33404d" };
const cardStyle: React.CSSProperties = { border: "1px solid #dde4ea", borderRadius: 5, padding: "4px 8px", minWidth: 0 };
const big: React.CSSProperties = { fontSize: 18, fontWeight: 700, fontVariantNumeric: "tabular-nums", overflowWrap: "anywhere" };
const dim: React.CSSProperties = { color: "#8a95a1" };
const selectStyle: React.CSSProperties = { minWidth: 120, maxWidth: 170, fontSize: 12, padding: "1px 4px" };
const swap: React.CSSProperties = { border: "1px solid #cdd5de", borderRadius: 5, background: "#fff", cursor: "pointer", fontSize: 12, padding: "1px 7px" };
