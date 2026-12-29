/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 塗り ROI の行の「⋯」: 複製・反転・中身を消す・位置をずらす。どれも取り消せる。 */
import { useState } from "react";
import { useI18n } from "../i18n/i18n";
import { clearMask, duplicateMask, invertMaskRoi, shiftMaskRoi } from "../viewer/maskRowOps";

interface Props {
  maskId: string;
  /** 読む値（無ければ非 0 すべて）と、行の番号。 */
  segIndex?: number;
  writeIndex: number;
  name: string;
  locked: boolean;
  viewportIds: () => string[];
  onDone: (madeId: string | null) => void;
}

export default function PaintedRowMenu({ maskId, segIndex, writeIndex, name, locked, viewportIds, onDone }: Props) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [shifting, setShifting] = useState(false);
  const [mm, setMm] = useState({ right: "0", down: "0", next: "0" });
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const operand = { kind: "painted" as const, maskId, segIndex, writeIndex };

  const run = async (job: () => Promise<{ made?: string | null; note?: string; failed?: boolean }>) => {
    setBusy(true);
    setNote(null);
    try {
      const r = await job();
      if (r.failed) setNote(r.note ?? t("roiOps.failed"));
      else {
        setNote(r.note ?? null);
        if (!r.note) setOpen(false);
        onDone(r.made ?? null);
      }
    } catch (e) {
      console.warn("[roi row ops]", e);
      setNote(t("roiOps.failed"));
    } finally {
      setBusy(false);
    }
  };
  const made = (id: string | null) => (id ? { made: id } : { failed: true });

  const item = (key: string, job: () => void, disabled = false) => (
    <button
      type="button" data-testid={`roi-row-op-${key}`} disabled={busy || disabled} onClick={job}
      title={disabled ? t("roiOps.lockedHint") : undefined}
      style={{ display: "block", width: "100%", textAlign: "left", border: "none", background: "transparent", padding: "3px 8px", cursor: disabled ? "default" : "pointer", fontSize: 12, color: disabled ? "#aab3bc" : "#222" }}
    >
      {t(`roiOps.${key}`)}
    </button>
  );

  return (
    <span style={{ position: "relative" }}>
      <button
        type="button" data-testid="roi-row-menu" aria-expanded={open} title={t("roiOps.menu")} aria-label={t("roiOps.menu")}
        onClick={() => { setOpen((v) => !v); setShifting(false); setNote(null); }}
        style={{ border: "1px solid #cdd5de", borderRadius: 5, background: "#fff", cursor: "pointer", fontSize: 12, padding: "1px 6px" }}
      >
        ⋯
      </button>
      {open && (
        <div
          data-testid="roi-row-ops"
          style={{ position: "absolute", right: 0, top: "100%", zIndex: 20, width: 200, background: "#fff", border: "1px solid #cfd8e2", borderRadius: 6, boxShadow: "0 6px 20px rgba(0,0,0,.18)", padding: "4px 0" }}
        >
          {item("duplicate", () => void run(async () => made(await duplicateMask(operand, t("roiOps.copyName", { name }), viewportIds()))))}
          {item("invert", () => void run(async () => made(await invertMaskRoi(operand, t("roiOps.invertName", { name }), viewportIds()))))}
          {item("clear", () => void run(async () => ({ failed: !(await clearMask(operand)) })), locked)}
          {item("shift", () => setShifting((v) => !v), locked)}
          {shifting && (
            <div style={{ padding: "4px 8px", borderTop: "1px solid #e3e8ee", fontSize: 12 }}>
              {(["right", "down", "next"] as const).map((k) => (
                <label key={k} style={{ display: "flex", justifyContent: "space-between", gap: 6, padding: "1px 0" }}>
                  {t(`roiOps.shift.${k}`)}
                  <input type="number" step="any" style={{ width: 70 }} value={mm[k]} data-testid={`roi-shift-${k}`} onChange={(e) => setMm({ ...mm, [k]: e.target.value })} />
                </label>
              ))}
              <button
                type="button" data-testid="roi-shift-run" disabled={busy}
                onClick={() => void run(async () => {
                  const v = { right: Number(mm.right) || 0, down: Number(mm.down) || 0, next: Number(mm.next) || 0 };
                  const r = await shiftMaskRoi(operand, v);
                  if (r === null) return { failed: true };
                  if (r === "empty") return { failed: true, note: t("roiOps.shiftEmpty") };
                  if (r === "noSlice") return { failed: true, note: t("roiOps.shiftNoSlice") };
                  return r.lost ? { note: t("roiOps.shiftLost", { n: r.lost }) } : {};
                })}
              >
                {t("roiOps.run")}
              </button>
            </div>
          )}
          {busy && <div style={{ padding: "2px 8px", color: "#6b7682", fontSize: 11 }}>{t("roiOps.busy")}</div>}
          {note && <div role="alert" data-testid="roi-row-ops-note" style={{ padding: "2px 8px", color: "#b3261e", fontSize: 11 }}>{note}</div>}
        </div>
      )}
    </span>
  );
}
