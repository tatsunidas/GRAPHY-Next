/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** ROI マネージャ ▸ 値で絞る…: 塗りのうち値が範囲に入る画素だけの、新しいマスクを作る。元の塗りは変えない。 */
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { useI18n } from "../i18n/i18n";
import { formatNumber } from "../viewer/roiStatsText";
import { roiHistogram } from "../viewer/roiStats";
import { createMaskFromSelection, loadMaskRangeSource, type MaskRangeSource } from "../viewer/roi3d";
import { isValidRange, selectByValueRange } from "../viewer/maskValueRange";

interface Props {
  maskId: string;
  segmentIndex?: number;
  name: string;
  onClose: () => void;
}

/** 空欄は「その側は制限なし」、数でない入力は NaN（実行できない）。 */
export function parseBound(text: string): number | null {
  const s = text.trim();
  return s === "" ? null : Number(s);
}

export function rangeMaskName(name: string, lo: number | null, hi: number | null, unit: string): string {
  return `${name} [${lo ?? ""}, ${hi ?? ""}]${unit ? ` ${unit}` : ""}`;
}

export function MaskRangeDialog({ maskId, segmentIndex, name, onClose }: Props) {
  const { t } = useI18n();
  const [source, setSource] = useState<MaskRangeSource | null>(null);
  const [failed, setFailed] = useState(false);
  const [loText, setLoText] = useState("");
  const [hiText, setHiText] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void loadMaskRangeSource(maskId, segmentIndex).then((s) => {
      if (!alive) return;
      if (s) setSource(s);
      else setFailed(true);
    });
    return () => void (alive = false);
  }, [maskId, segmentIndex]);

  const lo = parseBound(loText);
  const hi = parseBound(hiText);
  const valid = isValidRange(lo, hi);
  const selection = useMemo(() => {
    if (!source || !isValidRange(lo, hi)) return null;
    const res = selectByValueRange(source.inputs, lo, hi, segmentIndex, source.excludePadding);
    return res.ok ? { ...res, volumeMl: source.volumeMlOf(res.slices) } : null;
  }, [source, lo, hi, segmentIndex]);
  const histogram = useMemo(() => (source ? roiHistogram(source.values, source.unit, 48) : null), [source]);

  const run = async () => {
    if (!source || !selection?.selected) return;
    setBusy(true);
    try {
      const id = await createMaskFromSelection(maskId, source.sourceIds, selection.slices, rangeMaskName(name, lo, hi, source.unit));
      if (id) onClose();
      else setMsg(t("roiMgr.range.failed"));
    } catch {
      setMsg(t("roiMgr.range.failed"));
    } finally {
      setBusy(false);
    }
  };

  const unit = source?.unit ?? "";
  const max = histogram ? Math.max(...histogram.counts, 1) : 1;
  return (
    <div style={backdrop} role="dialog" data-testid="mask-range-dialog">
      <div style={panel}>
        <strong>{t("roiMgr.range.title", { name })}</strong>
        <div style={row}>
          <label style={row}>{t("roiMgr.range.lower")}<input data-testid="mask-range-lo" style={input} value={loText} inputMode="decimal" onChange={(e) => setLoText(e.target.value)} /></label>
          <label style={row}>{t("roiMgr.range.upper")}<input data-testid="mask-range-hi" style={input} value={hiText} inputMode="decimal" onChange={(e) => setHiText(e.target.value)} /></label>
          <span>{unit}</span>
        </div>
        <div style={dim}>{t("roiMgr.range.hint")}</div>
        {!source && <div style={failed ? error : dim} data-testid="mask-range-status">{t(failed ? "roiMgr.range.noPixels" : "roiMgr.range.loading")}</div>}
        {histogram && (
          <div data-testid="mask-range-histogram">
            <div style={{ display: "flex", alignItems: "flex-end", gap: 1, height: 90 }}>
              {histogram.counts.map((c, i) => {
                const mid = histogram.binStart + (i + 0.5) * histogram.binWidth;
                const inside = valid && !((lo !== null && mid < lo) || (hi !== null && mid > hi));
                return <div key={i} style={{ flex: 1, height: `${(c / max) * 100}%`, background: inside ? "#22c55e" : "#5a6370" }} />;
              })}
            </div>
            <div style={{ ...dim, display: "flex", justifyContent: "space-between" }}>
              <span>{formatNumber(histogram.binStart)}</span>
              <span>{formatNumber(histogram.binStart + histogram.counts.length * histogram.binWidth)} {unit}</span>
            </div>
          </div>
        )}
        {(loText.trim() || hiText.trim()) && !valid && <div style={error} data-testid="mask-range-invalid">{t("roiMgr.range.invalid")}</div>}
        {selection && (
          <div data-testid="mask-range-preview">
            {t("roiMgr.range.preview", {
              percent: formatNumber((100 * selection.selected) / selection.total),
              voxels: String(selection.selected),
              volume: selection.volumeMl === undefined ? "—" : formatNumber(selection.volumeMl),
            })}
          </div>
        )}
        <div style={dim}>{t("roiMgr.range.output")}</div>
        {msg && <div style={error}>{msg}</div>}
        <div style={{ ...row, justifyContent: "flex-end" }}>
          <button data-testid="mask-range-cancel" style={button} onClick={onClose}>{t("roiMgr.range.cancel")}</button>
          <button data-testid="mask-range-run" style={button} disabled={busy || !selection?.selected} onClick={() => void run()}>{t("roiMgr.range.run")}</button>
        </div>
      </div>
    </div>
  );
}

const backdrop: CSSProperties = { position: "fixed", inset: 0, background: "rgba(0,0,0,0.35)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000 };
const panel: CSSProperties = { background: "#fff", color: "#1f2933", border: "1px solid #c4ccd4", borderRadius: 8, padding: 16, width: 420, maxWidth: "92vw", display: "flex", flexDirection: "column", gap: 8, fontSize: 13, boxShadow: "0 8px 30px rgba(0,0,0,0.3)" };
const row: CSSProperties = { display: "flex", gap: 8, alignItems: "center" };
const input: CSSProperties = { width: 90, padding: "2px 6px" };
const button: CSSProperties = { padding: "4px 12px" };
const dim: CSSProperties = { fontSize: 11, opacity: 0.7 };
const error: CSSProperties = { fontSize: 12, color: "#c62828" };
