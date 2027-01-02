/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * マスクから経路を作るダイアログ。候補は、同じスタディの DICOM SEG のセグメントと、2D ビューアでこのシリーズに描いた ROI（塗り・形）。
 * 選ぶと、マスクの中心線を新しい経路として足す（今の経路は変えない）。
 */
import { useEffect, useState } from "react";
import { fetchSeries, listDicomSegInstances, readDicomSeg, readDicomSegSegments } from "../api";
import { useI18n } from "../i18n/i18n";
import { requestRemoteMaskFrames, requestRemoteRois } from "../viewer/maskBridge";
import { placeMaskFrames, type VolumePlacement } from "../viewer/maskFrames";
import { emptyRejectCounts, totalRejected } from "../viewer/segFramePlacement";
import { rejectReasons } from "../viewer/segImport";
import { regridText, segReasonText } from "../viewer2d/SegImportDialogs";
import type { LoadedVolume } from "./loadVolume";
import { labelVolumeToPath } from "./maskPath";
import { addPath, updatePaths } from "./pathStore";

interface Source {
  key: string;
  origin: "seg" | "roi";
  label: string;
  color: [number, number, number] | null;
  /** マスクを、この窓の体積の格子へ載せる。載らなければ null。 */
  load: () => Promise<VolumePlacement | null>;
}
type Outcome =
  | { kind: "added"; name: string; n: number; mm: number; note?: string }
  | { kind: "error"; key: "mismatch" | "noCenterline" | "failed"; name: string; reasons?: string };

async function listSources(v: LoadedVolume): Promise<Source[]> {
  const seriesUid = v.series.seriesInstanceUid;
  const out: Source[] = [];
  const segSeries = (await fetchSeries(v.studyUid).catch(() => [])).filter((s) => (s.modality ?? "").toUpperCase() === "SEG");
  for (const s of segSeries) {
    const instances = await listDicomSegInstances(v.studyUid, s.seriesInstanceUid).catch(() => []);
    for (const { sopInstanceUid: sop, name } of instances) {
      const head = await readDicomSegSegments(v.studyUid, s.seriesInstanceUid, sop).catch(() => null);
      for (const seg of head?.segments ?? []) {
        const label = seg.label || seg.description || `Segment ${seg.number}`;
        out.push({
          key: `seg:${sop}:${seg.number}`,
          origin: "seg",
          label: instances.length > 1 ? `${label} (${name})` : label,
          color: seg.color,
          load: async () => {
            const r = await readDicomSeg(v.studyUid, s.seriesInstanceUid, [seg.number], sop);
            return placeMaskFrames(r, v.geom, { segmentIndex: seg.number, sopToK: v.sopToK, imageFrameOfReferenceUid: v.frameOfReferenceUid });
          },
        });
      }
    }
  }
  for (const e of await requestRemoteRois({ studyUid: v.studyUid, seriesUid, c: v.c, t: v.t })) {
    if (e.kind === "sphere") continue; // 球は管の形ではない
    out.push({
      key: e.kind === "shape" ? `roi:${e.windowId}:${e.annotationUid}` : `roi:${e.windowId}:${e.segmentationId}:${e.segmentIndex}`,
      origin: "roi",
      label: e.label,
      color: e.color,
      load: async () => {
        const frames = e.kind === "shape" ? await requestRemoteMaskFrames(e.windowId, "", undefined, 8000, e.annotationUid) : await requestRemoteMaskFrames(e.windowId, e.segmentationId, e.segmentIndex);
        return frames ? placeMaskFrames(frames, v.geom, { segmentIndex: e.kind === "shape" ? 1 : e.segmentIndex, sopToK: v.sopToK, imageFrameOfReferenceUid: v.frameOfReferenceUid }) : null;
      },
    });
  }
  return out;
}

export function MaskPathDialog({ loaded, onClose }: { loaded: LoadedVolume; onClose: () => void }) {
  const { t } = useI18n();
  const [sources, setSources] = useState<Source[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  useEffect(() => {
    let alive = true;
    void listSources(loaded).then((s) => alive && setSources(s));
    return () => {
      alive = false;
    };
  }, [loaded]);

  const run = async (src: Source) => {
    setBusy(src.key);
    setOutcome(null);
    await new Promise((r) => setTimeout(r, 16)); // 「処理中」を先に描いてから、重い計算に入る
    let result: Outcome;
    try {
      const placed = await src.load();
      const rejected = placed?.rejected ?? emptyRejectCounts();
      // 一部の面が載らないマスクから中心線を作ると、欠けた経路になる。使わずに理由を出す
      const lv = totalRejected(rejected) > 0 ? null : (placed?.lv ?? null);
      if (!lv) {
        const onlySize = totalRejected(rejected) === rejected.sizeMismatch;
        const reasons = onlySize ? undefined : rejectReasons(rejected, placed?.offset).map((r) => segReasonText(t, r)).join(" ");
        result = { kind: "error", key: "mismatch", name: src.label, ...(reasons ? { reasons } : {}) };
      } else {
        const p = labelVolumeToPath(lv);
        if (!p.ok) result = { kind: "error", key: "noCenterline", name: src.label };
        else {
          updatePaths((s) => addPath(s, p.points, src.label.slice(0, 40)));
          const note = placed?.regrid ? t("roiMgr.regrid.toast", { detail: regridText(t, placed.regrid) }) : undefined;
          result = { kind: "added", name: src.label, n: p.points.length, mm: p.lengthMm, ...(note ? { note } : {}) };
        }
      }
    } catch {
      result = { kind: "error", key: "failed", name: src.label };
    }
    setOutcome(result);
    setBusy(null);
  };

  const state = sources === null ? "listing" : busy ? "busy" : outcome ? outcome.kind : sources.length === 0 ? "empty" : "ready";
  return (
    <div style={backdrop} data-testid="ve-mask-dialog" data-state={state} role="dialog" aria-modal="true" aria-label={t("virtualEndo.mask.title")}>
      <div style={box}>
        <strong>{t("virtualEndo.mask.title")}</strong>
        <div style={hint}>{t("virtualEndo.mask.lead")}</div>
        {sources === null ? (
          <div style={hint} role="status">
            {t("virtualEndo.mask.listing")}
          </div>
        ) : sources.length === 0 ? (
          <div style={note} data-testid="ve-mask-empty">
            {t("virtualEndo.mask.empty")}
          </div>
        ) : (
          <div style={list}>
            {sources.map((s, i) => (
              <button key={s.key} style={row} disabled={busy !== null} onClick={() => void run(s)} data-testid={`ve-mask-row-${i}`} data-origin={s.origin}>
                <span style={{ width: 10, height: 10, borderRadius: 2, flex: "none", background: s.color ? `rgb(${s.color.join(",")})` : "#667" }} />
                <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", textAlign: "left" }}>{s.label}</span>
                <span style={{ color: "#8b96a1" }}>{busy === s.key ? t("virtualEndo.mask.busy") : t(`virtualEndo.mask.origin.${s.origin}`)}</span>
              </button>
            ))}
          </div>
        )}
        {outcome && (
          <div style={outcome.kind === "added" ? okNote : note} role={outcome.kind === "added" ? "status" : "alert"} data-testid="ve-mask-message" data-kind={outcome.kind === "added" ? "added" : outcome.key}>
            {outcome.kind === "added"
              ? [t("virtualEndo.mask.added", { name: outcome.name, n: outcome.n, mm: outcome.mm.toFixed(1) }), outcome.note].filter(Boolean).join("\n")
              : outcome.reasons
                ? `${t("virtualEndo.mask.refused", { name: outcome.name })}\n${outcome.reasons}`
                : t(`virtualEndo.mask.${outcome.key}`, { name: outcome.name })}
          </div>
        )}
        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <button style={btn} onClick={onClose} disabled={busy !== null} data-testid="ve-mask-close">
            {t("virtualEndo.mask.close")}
          </button>
        </div>
      </div>
    </div>
  );
}

const backdrop: React.CSSProperties = { position: "fixed", inset: 0, background: "rgba(0,0,0,0.55)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 50 };
const box: React.CSSProperties = { width: 420, maxWidth: "90vw", display: "flex", flexDirection: "column", gap: 10, padding: 16, background: "#14181c", border: "1px solid #3a444e", borderRadius: 8, color: "#e6eaee", fontSize: 13 };
const hint: React.CSSProperties = { fontSize: 12, color: "#8b96a1", lineHeight: 1.5 };
const note: React.CSSProperties = { fontSize: 12, lineHeight: 1.6, padding: 8, border: "1px solid #5a4a1e", borderRadius: 5, color: "#e3c27a", whiteSpace: "pre-line" };
const okNote: React.CSSProperties = { ...note, border: "1px solid #2f5a3a", color: "#9fd8ae" };
const list: React.CSSProperties = { maxHeight: 260, overflowY: "auto", display: "flex", flexDirection: "column", border: "1px solid #23292f", borderRadius: 4 };
const row: React.CSSProperties = { display: "flex", alignItems: "center", gap: 8, padding: "5px 8px", background: "transparent", color: "#e6eaee", border: "none", borderBottom: "1px solid #1c2228", cursor: "pointer", fontSize: 12 };
const btn: React.CSSProperties = { background: "#1c2228", color: "#e6eaee", border: "1px solid #3a444e", borderRadius: 5, padding: "4px 12px", cursor: "pointer", fontSize: 12 };
