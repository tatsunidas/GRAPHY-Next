/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 背景画像に RT Dose を重ねる（色の重ね・等線量線・凡例・カーソルの線量）。
 * 患者座標で対応づける。基準座標系が違う背景には重ねず、理由を出す。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { imageLoader, metaData } from "@cornerstonejs/core";
import { useI18n } from "../i18n/i18n";
import { doseUnreadableReason, loadDose, type DoseVolume } from "./doseLoader";
import { doseColor, doseRgba, levelColor, sampleDoseOnSlice, type DoseViewSettings } from "./doseOverlay";
import type { BackgroundSliceMeta } from "./fusionEngine";
import { registerFusionProbe, setFusionProbeData, unregisterFusionProbe } from "./fusionProbe";
import { extractIsolines, isolinesToPath } from "./isoline";
import { overlayPlacement, type ImageRect } from "./overlayPlacement";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyObj = Record<string, any>;

export type DoseState =
  | { status: "loading" }
  | { status: "ready"; unit: "Gy" | "relative"; maxDose: number }
  | { status: "error"; reason: string };

const LEGEND_STEPS = [1, 0.75, 0.5, 0.25, 0];

const cache = new Map<string, Promise<DoseVolume>>();

function doseOf(studyUid: string, seriesUid: string, sop: string | undefined): Promise<DoseVolume> {
  const key = `${studyUid}|${seriesUid}|${sop ?? ""}`;
  let p = cache.get(key);
  if (!p) {
    p = loadDose(studyUid, seriesUid, sop);
    cache.set(key, p);
    p.catch(() => cache.delete(key));
    // 線量格子は大きいので、直近の 2 本だけ持つ。
    while (cache.size > 2) cache.delete(cache.keys().next().value as string);
  }
  return p;
}

async function backgroundOf(imageId: string): Promise<{ meta: BackgroundSliceMeta; frameOfReference: string } | null> {
  if (!(metaData.get("imagePlaneModule", imageId) as AnyObj | undefined)?.imagePositionPatient) {
    await imageLoader.loadAndCacheImage(imageId);
  }
  const plane: AnyObj = metaData.get("imagePlaneModule", imageId) ?? {};
  const pixel: AnyObj = metaData.get("imagePixelModule", imageId) ?? {};
  const { imageOrientationPatient: iop, imagePositionPatient: ipp } = plane;
  const cols = plane.columns ?? pixel.columns;
  const rows = plane.rows ?? pixel.rows;
  if (!Array.isArray(iop) || !Array.isArray(ipp) || !cols || !rows) return null;
  return {
    meta: {
      iop: iop as BackgroundSliceMeta["iop"],
      ipp: [Number(ipp[0]), Number(ipp[1]), Number(ipp[2])],
      pixelSpacingCol: plane.columnPixelSpacing ?? 1,
      pixelSpacingRow: plane.rowPixelSpacing ?? 1,
      cols,
      rows,
    },
    frameOfReference: plane.frameOfReferenceUID ?? "",
  };
}

export function DoseOverlayViewer({
  studyUid,
  seriesUid,
  sopInstanceUid,
  rect,
  baseImageId,
  viewportId,
  opacity,
  view,
  onState,
}: {
  studyUid: string;
  seriesUid: string;
  sopInstanceUid?: string;
  rect: ImageRect;
  baseImageId: string;
  viewportId: string;
  opacity: number;
  view: DoseViewSettings;
  onState?: (state: DoseState) => void;
}) {
  const { t } = useI18n();
  const [dose, setDose] = useState<DoseVolume | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [grid, setGrid] = useState<{ values: Float32Array; cols: number; rows: number; baseImageId: string } | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const onStateRef = useRef(onState);
  onStateRef.current = onState;

  useEffect(() => {
    registerFusionProbe(viewportId);
    return () => unregisterFusionProbe(viewportId);
  }, [viewportId]);

  useEffect(() => {
    let alive = true;
    setDose(null);
    setError(null);
    onStateRef.current?.({ status: "loading" });
    doseOf(studyUid, seriesUid, sopInstanceUid)
      .then((d) => {
        if (!alive) return;
        setDose(d);
        onStateRef.current?.({ status: "ready", unit: d.unit, maxDose: d.maxDose });
      })
      .catch((e) => {
        if (!alive) return;
        const reason = doseUnreadableReason(e) ?? "rtdose.failed";
        setError(reason);
        onStateRef.current?.({ status: "error", reason });
      });
    return () => { alive = false; };
  }, [studyUid, seriesUid, sopInstanceUid]);

  const [mismatch, setMismatch] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const clear = () => {
      setGrid(null);
      setFusionProbeData(viewportId, null);
    };
    if (!dose || !baseImageId) {
      clear();
      return;
    }
    backgroundOf(baseImageId)
      .then((bg) => {
        if (!alive) return;
        // 基準座標系が確かめられないときは重ねない（位置が合っているように見えるのが最も危ない）。
        if (!bg || bg.frameOfReference !== dose.frameOfReferenceUid) {
          setMismatch(bg ? "rtdose.frameOfReferenceMismatch" : "rtdose.noGeometry");
          clear();
          return;
        }
        setMismatch(null);
        setGrid({ values: sampleDoseOnSlice(dose.volume, bg.meta), cols: bg.meta.cols, rows: bg.meta.rows, baseImageId });
      })
      .catch(() => { if (alive) clear(); });
    return () => { alive = false; };
  }, [dose, baseImageId, viewportId]);

  const reference = view.reference ?? dose?.maxDose ?? 0;

  useEffect(() => {
    if (!grid || !dose) return;
    setFusionProbeData(viewportId, {
      values: grid.values,
      cols: grid.cols,
      rows: grid.rows,
      unit: dose.unit === "Gy" ? "Gy" : t("rtdose.relative"),
      scale: 1,
      suv: false,
      reference,
      baseImageId: grid.baseImageId,
    });
  }, [grid, dose, reference, viewportId, t]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !grid) return;
    canvas.width = grid.cols;
    canvas.height = grid.rows;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const image = ctx.createImageData(grid.cols, grid.rows);
    image.data.set(doseRgba(grid.values, reference, view.cutoffPercent));
    ctx.putImageData(image, 0, 0);
  }, [grid, reference, view.cutoffPercent, view.wash]);

  const lines = useMemo(() => {
    if (!grid || !(reference > 0)) return [];
    return view.levels
      .filter((l) => !view.hidden.includes(l))
      .map((level) => ({
        level,
        d: isolinesToPath(extractIsolines(grid.values, grid.cols, grid.rows, (reference * level) / 100)),
      }));
  }, [grid, reference, view.levels, view.hidden]);

  const message = error ?? mismatch;
  if (message) {
    return (
      <div data-testid="dose-overlay-message" data-reason={message} style={messageBox}>
        {t(message)}
      </div>
    );
  }
  if (!grid || !dose) return null;

  // 色の帯と数字は同じ目盛り（上が基準の 100%、下が 0）。
  const gradient = LEGEND_STEPS.map((v) => `rgb(${doseColor(v).join(",")})`).join(",");
  const unit = dose.unit === "Gy" ? "Gy" : t("rtdose.relative");
  return (
    <>
      {view.wash && (
        <canvas ref={canvasRef} data-testid="dose-wash" style={{ ...overlayPlacement(rect), opacity, pointerEvents: "none" }} />
      )}
      <svg
        data-testid="dose-isodose"
        viewBox={`-0.5 -0.5 ${grid.cols} ${grid.rows}`}
        preserveAspectRatio="none"
        style={{ ...overlayPlacement(rect), pointerEvents: "none", overflow: "visible" }}
      >
        {lines.map((l) => (
          <path key={l.level} data-level={l.level} d={l.d} fill="none" stroke={levelColor(l.level)} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
        ))}
      </svg>
      <div data-testid="dose-legend" style={legend}>
        <strong>{unit}</strong>
        <div style={{ display: "flex", gap: 6, height: 120 }}>
          <div style={{ width: 12, background: `linear-gradient(${gradient})` }} />
          <div style={{ display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
            {LEGEND_STEPS.map((v) => <span key={v}>{(reference * v).toFixed(1)}</span>)}
          </div>
        </div>
        <span>{t("rtdose.legend.reference", { v: reference.toFixed(1) })}</span>
      </div>
    </>
  );
}

const legend: React.CSSProperties = {
  position: "absolute", right: 8, top: 52, display: "flex", flexDirection: "column", alignItems: "center", gap: 4,
  padding: "6px 8px", borderRadius: 4, background: "rgba(0,0,0,0.75)", color: "#fff", fontSize: 11, pointerEvents: "none",
};
const messageBox: React.CSSProperties = {
  position: "absolute", left: "50%", bottom: 40, transform: "translateX(-50%)", maxWidth: "80%", padding: "6px 12px",
  borderRadius: 4, background: "rgba(0,0,0,0.85)", color: "#ffd400", fontSize: 13, pointerEvents: "none",
};
