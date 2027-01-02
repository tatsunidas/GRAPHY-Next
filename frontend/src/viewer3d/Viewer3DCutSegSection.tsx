/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 「切り取り（ボリューム）」の欄の、DICOM SEG での保存と、保存済みの SEG の適用。 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { Series } from "../api";
import { useI18n } from "../i18n/i18n";
import { regridText, segReasonText } from "../viewer2d/SegImportDialogs";
import type { SegImportReason } from "../viewer/segImport";
import { saveCutSeg, type CutSegFail, type CutSegSource } from "./cutSegExport";
import { listCutSegCandidates, loadCutSegMask, type CutSegApplyFail } from "./cutSegImport";
import type { VolumeCutController } from "./volumeCutController";

export interface CutSegContext extends CutSegSource {
  /** SOP → 体積の格子番号。 */
  sopToK: ReadonlyMap<string, number>;
  /** 体積の元画像の Frame of Reference UID。 */
  frameOfReferenceUid?: string | null;
}

export function failKey(reason: CutSegFail | "save-failed"): string {
  return reason === "no-cuts" ? "cutseg.noCuts"
    : reason === "empty" ? "cutseg.fail.empty"
    : reason === "no-reference" ? "cutseg.fail.noReference"
    : reason === "grid-mismatch" ? "cutseg.fail.mismatch"
    : reason === "no-spacing" ? "cutseg.fail.noSpacing"
    : reason === "cancelled" ? "cutseg.fail.cancelled"
    : "cutseg.fail.failed";
}

const applyKey = (r: Exclude<CutSegApplyFail, "placement">): string =>
  r === "multi-segment" ? "cutseg.applyFail.multi" : r === "grid" ? "cutseg.applyFail.grid" : r === "frames-outside" ? "cutseg.applyFail.outside" : "cutseg.applyFail.empty";

export function Viewer3DCutSegSection({ controller, seg, busy }: { controller: VolumeCutController; seg: CutSegContext | undefined; busy: boolean }) {
  const { t } = useI18n();
  const [list, setList] = useState<Series[] | null>(null);
  const [message, setMessage] = useState("");
  const [progress, setProgress] = useState<number | null>(null);
  const cancelled = useRef(false);
  const working = progress !== null;
  const studyUid = seg?.studyUid;

  const refresh = useCallback(async () => {
    if (!studyUid) return;
    try {
      setList(await listCutSegCandidates(studyUid));
    } catch {
      setList([]);
    }
  }, [studyUid]);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (!seg) return <div style={note}>{t("cutseg.unsupported")}</div>;

  const save = async () => {
    cancelled.current = false;
    setMessage("");
    setProgress(0);
    try {
      const r = await saveCutSeg(seg, controller, (p) => setProgress(p), () => cancelled.current);
      if (r.ok) {
        setMessage(t("cutseg.saved", { fg: r.foregroundVoxels.toLocaleString(), n: r.slices }));
        void refresh();
      } else setMessage(t(failKey(r.reason), { d: r.detail ?? "" }));
    } finally {
      setProgress(null);
    }
  };

  const apply = async (s: Series) => {
    setMessage("");
    try {
      const m = await loadCutSegMask(seg.studyUid, s.seriesInstanceUid, controller.geom, seg.sopToK, seg.frameOfReferenceUid);
      if (!m.ok) {
        return setMessage(
          m.reason === "placement"
            ? `${t("cutseg.applyFail.placement")} ${segReasonText(t, { kind: m.why!, frames: m.frames!, offset: m.offset ?? [0, 0] } as SegImportReason)}`
            : t(applyKey(m.reason), { d: m.detail ?? "" }),
        );
      }
      const regrid = m.regrid ? ` ${t("roiMgr.regrid.toast", { detail: regridText(t, m.regrid) })}` : "";
      const n = await controller.cutMask(m.mask, "inside", "seg");
      setMessage(n === null ? t("cutseg.applyFail.failed") : n === 0 ? t("cut.none") : t("vcut.removed", { n: n.toLocaleString() }) + regrid);
    } catch {
      setMessage(t("cutseg.applyFail.failed"));
    }
  };

  const noCuts = controller.getOpsCount() === 0;
  return (
    <div data-testid="viewer3d-vcut-seg" style={{ marginTop: 6 }}>
      <div style={{ display: "flex", gap: 4, flexWrap: "wrap", alignItems: "center" }}>
        <button style={btn} disabled={noCuts || busy || working} onClick={() => void save()} data-testid="viewer3d-vcut-saveseg">
          {t("cutseg.save")}
        </button>
        {working && (
          <button style={btn} onClick={() => (cancelled.current = true)} data-testid="viewer3d-vcut-saveseg-cancel">
            {t("cutseg.cancel")}
          </button>
        )}
      </div>
      {noCuts && <div style={note} data-testid="viewer3d-vcut-saveseg-why">{t("cutseg.noCuts")}</div>}
      {working && <div style={note}>{t("cutseg.progress", { pct: Math.round((progress ?? 0) * 100) })}</div>}
      <div style={{ ...note, display: "flex", gap: 6, alignItems: "center" }}>
        <span>{t("cutseg.title")}</span>
        <button style={btn} onClick={() => void refresh()} data-testid="viewer3d-vcut-seg-refresh">{t("cutseg.refresh")}</button>
      </div>
      {list && list.length === 0 && <div style={note}>{t("cutseg.none")}</div>}
      {list?.map((s, n) => (
        <div key={s.seriesInstanceUid} style={{ display: "flex", gap: 4, alignItems: "center", marginTop: 3 }} data-testid={`viewer3d-vcut-seg-row-${n}`} data-series={s.seriesInstanceUid}>
          <span style={{ fontSize: 11, color: "#c7d0d8", flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{s.seriesDescription ?? s.seriesInstanceUid}</span>
          <button style={btn} disabled={busy || working} onClick={() => void apply(s)} data-testid={`viewer3d-vcut-seg-apply-${n}`}>
            {t("cutseg.apply")}
          </button>
        </div>
      ))}
      {message && <div style={note} data-testid="viewer3d-vcut-seg-msg">{message}</div>}
      <div style={note}>{t("cutseg.note")}</div>
    </div>
  );
}

const btn: React.CSSProperties = { padding: "4px 8px", background: "#1b2126", color: "#c7d0d8", border: "1px solid #2c343b", borderRadius: 5, cursor: "pointer", fontSize: 11 };
const note: React.CSSProperties = { fontSize: 10, color: "#8b97a2", marginTop: 4, lineHeight: 1.4 };
