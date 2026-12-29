/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 新しい格子のボリュームと、枠・矢印・文字の保存要求を検査して組み立てる純関数。
 * 通らない要求は確認の窓を出す前にここで断る。
 */
import { framePixelsBase64, hasNonFinite } from "../viewer/derivedSeriesEncode";
import { encodeForSave } from "../viewer/pixelQuantity";
import { floatFramePixelsBase64 } from "../viewer/derivedVolumeSave";
import type { PluginAnnotationItem, PluginAnnotationStateRequest, PluginVolumeSeriesRequest } from "./pluginTypes";

export type Built<T> = ({ ok: true } & T) | { ok: false; error: string };

const fail = (error: string) => ({ ok: false as const, error });
const finiteAll = (v: ArrayLike<number> | undefined, n: number) =>
  !!v && v.length === n && Array.from(v).every((x) => Number.isFinite(x));
const MODALITIES = ["CT", "MR", "PT", "NM", "OT"];

export interface VolumeSeriesBody {
  modality: string | null;
  sameFrameOfReference: boolean;
  series: Record<string, unknown> & { frames: Array<{ instanceNumber: number; imagePositionPatient: number[]; pixels: string }> };
}

/** `sourceModality` は参照シリーズのもの（参照が無ければ null）。 */
export function buildVolumeSeriesBody(req: PluginVolumeSeriesRequest, sourceModality: string | null): Built<{ body: VolumeSeriesBody; modality: string }> {
  if (!req?.seriesDescription?.trim()) return fail("seriesDescription is required");
  const g = req.grid;
  if (!g || !finiteAll(g.dims, 3) || !g.dims.every((n) => Number.isInteger(n) && n > 0)) return fail("grid.dims must be 3 positive integers");
  const [nx, ny, nz] = g.dims;
  if (!finiteAll(g.spacing, 3) || !g.spacing.every((v) => v > 0)) return fail("grid.spacing must be 3 positive numbers");
  if (!finiteAll(g.ipp, 3) || !finiteAll(g.iop, 6) || !finiteAll(g.sliceStep, 3)) return fail("grid.ipp / iop / sliceStep must be finite");
  const [a, b, c, d, e, f] = g.iop;
  const tol = 1e-4;
  if (Math.abs(a * a + b * b + c * c - 1) > tol || Math.abs(d * d + e * e + f * f - 1) > tol || Math.abs(a * d + b * e + c * f) > tol) {
    return fail("grid.iop must be two orthogonal unit vectors");
  }
  const normal = [b * f - c * e, c * d - a * f, a * e - b * d];
  const along = Math.abs(g.sliceStep[0] * normal[0] + g.sliceStep[1] * normal[1] + g.sliceStep[2] * normal[2]);
  if (nz > 1 && !(along > 0)) return fail("grid.sliceStep must move along the slice normal");
  const spacingZ = nz > 1 ? along : g.spacing[2];
  if (!(req.data instanceof Float32Array) || req.data.length !== nx * ny * nz) return fail("data must be a Float32Array of dims[0]*dims[1]*dims[2] values");

  if (req.modality !== undefined && !MODALITIES.includes(req.modality)) return fail(`modality must be one of ${MODALITIES.join(" / ")}`);
  const pm = req.parametricMap;
  const modality = pm ? "OT" : (req.modality ?? sourceModality);
  if (!modality) return fail("modality is required when there is no reference");
  if (!req.reference && req.sameFrameOfReference) return fail("sameFrameOfReference needs a reference");
  if (!req.reference && modality === "PT") return fail("PT needs a reference series with the quantitative attributes");
  // PT / NM の定量の属性は PT / NM のシリーズにしか無い
  if (req.reference && (modality === "PT" || modality === "NM") && sourceModality !== "PT" && sourceModality !== "NM") {
    return fail(`${modality} needs a PT or NM reference series`);
  }
  if (!pm && (modality === "PT" || modality === "NM") && !req.unit?.trim()) return fail(`unit is required for ${modality}`);

  if (pm) {
    const bad = (v: unknown, max: number) => typeof v !== "string" || !v.trim() || v.trim().length > max;
    if (bad(pm.label, 16) || bad(pm.explanation, 64) || bad(pm.unitCode, 16) || bad(pm.unitMeaning, 64)) {
      return fail("parametricMap needs label (<=16), explanation (<=64), unitCode (<=16) and unitMeaning (<=64)");
    }
  }
  if (req.window && !(Number.isFinite(req.window.center) && Number.isFinite(req.window.width) && req.window.width > 0)) {
    return fail("window must have a finite center and a positive width");
  }

  const len = nx * ny;
  const slices = Array.from({ length: nz }, (_, k) => req.data.subarray(k * len, (k + 1) * len));
  if (!pm && !Number.isFinite(req.background) && hasNonFinite(slices)) return fail("data has NaN or Infinity; specify `background`");
  // PET の単位の綴りは DICOM の Units に揃える（違う綴りだと「別の量」として Units=NONE になる）
  const unit = req.unit?.trim() ? (/^bq\s*\/\s*ml$/i.test(req.unit.trim()) ? "BQML" : req.unit.trim()) : null;
  const encoded = pm ? null : encodeForSave(slices, { unit: unit ?? "" }, { background: req.background });
  const frames = slices.map((s, k) => ({
    instanceNumber: k + 1,
    imagePositionPatient: [0, 1, 2].map((q) => g.ipp[q] + g.sliceStep[q] * k),
    pixels: encoded ? framePixelsBase64(encoded.frames[k]) : floatFramePixelsBase64(s),
  }));
  return {
    ok: true,
    modality,
    body: {
      modality: req.modality ?? null,
      sameFrameOfReference: !!req.sameFrameOfReference,
      series: {
        studyInstanceUid: req.reference?.studyUid ?? null,
        seriesInstanceUid: req.reference?.seriesUid ?? null,
        seriesDescription: req.seriesDescription.trim(),
        seriesNumber: null,
        rows: ny,
        columns: nx,
        pixelSpacing: [g.spacing[1], g.spacing[0]],
        sliceThickness: spacingZ,
        spacingBetweenSlices: spacingZ,
        imageOrientationPatient: [...g.iop],
        derivationDescription: req.derivationDescription ?? null,
        rescaleSlope: encoded ? encoded.rescaleSlope : null,
        rescaleIntercept: encoded ? encoded.rescaleIntercept : null,
        rescaleType: encoded ? encoded.rescaleType : null,
        pixelPaddingValue: encoded ? encoded.pixelPaddingValue : null,
        windowCenter: pm ? null : (req.window?.center ?? null),
        windowWidth: pm ? null : (req.window?.width ?? null),
        parametricMap: pm ?? null,
        frames,
      },
    },
  };
}

export interface GspsBody {
  graphics: Array<{ sopInstanceUid: string; frameNumber: number | null; type: "POINT" | "POLYLINE"; points: number[] }>;
  texts: Array<{ sopInstanceUid: string; frameNumber: number | null; text: string; anchorX: number; anchorY: number }>;
}

/** `sops` は参照シリーズの SOPInstanceUID。そこに無い画像には書かない（別の患者の画像を指させない）。 */
export function buildGspsBody(req: PluginAnnotationStateRequest, sops: ReadonlySet<string>): Built<{ body: GspsBody; shapes: number; images: number }> {
  const items: PluginAnnotationItem[] = Array.isArray(req?.items) ? req.items : [];
  if (!items.length) return fail("items is empty");
  const body: GspsBody = { graphics: [], texts: [] };
  const images = new Set<string>();
  const isPoint = (p: unknown): p is [number, number] => Array.isArray(p) && p.length === 2 && p.every((v) => Number.isFinite(v));
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const at = `items[${i}]`;
    if (!sops.has(it.sopInstanceUid)) return fail(`${at}: sopInstanceUid is not in the reference series`);
    const frameNumber = it.frameNumber ?? null;
    if (frameNumber !== null && !(Number.isInteger(frameNumber) && frameNumber >= 1)) return fail(`${at}: frameNumber must be 1 or more`);
    images.add(`${it.sopInstanceUid}#${frameNumber ?? 0}`);
    const add = (type: "POINT" | "POLYLINE", pts: Array<[number, number]>) =>
      body.graphics.push({ sopInstanceUid: it.sopInstanceUid, frameNumber, type, points: pts.flat() });
    if (it.type === "box" || it.type === "arrow") {
      if (!isPoint(it.from) || !isPoint(it.to)) return fail(`${at}: from / to must be [column, row]`);
      const [x0, y0] = it.from;
      const [x1, y1] = it.to;
      if (it.type === "box") {
        if (x0 === x1 || y0 === y1) return fail(`${at}: box has no area`);
        add("POLYLINE", [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]);
      } else {
        const length = Math.hypot(x1 - x0, y1 - y0);
        if (!(length > 0)) return fail(`${at}: arrow has no length`);
        // 矢じりは先端（to）から 25 度で開く 2 本。長さは軸の 2 割
        const back = Math.atan2(y0 - y1, x0 - x1);
        const head = (d: number): [number, number] => [x1 + 0.2 * length * Math.cos(back + d), y1 + 0.2 * length * Math.sin(back + d)];
        add("POLYLINE", [it.from, it.to]);
        add("POLYLINE", [head(Math.PI * (25 / 180)), it.to, head(-Math.PI * (25 / 180))]);
      }
    } else if (it.type === "polyline") {
      if (!Array.isArray(it.points) || it.points.length < 2 || !it.points.every(isPoint)) return fail(`${at}: polyline needs 2 or more points`);
      add("POLYLINE", it.closed ? [...it.points, it.points[0]] : [...it.points]);
    } else if (it.type === "point") {
      if (!isPoint(it.at)) return fail(`${at}: at must be [column, row]`);
      add("POINT", [it.at]);
    } else if (it.type === "text") {
      if (!isPoint(it.at)) return fail(`${at}: at must be [column, row]`);
      if (typeof it.text !== "string" || !it.text.trim() || it.text.length > 1024) return fail(`${at}: text must be 1 to 1024 characters`);
      body.texts.push({ sopInstanceUid: it.sopInstanceUid, frameNumber, text: it.text, anchorX: it.at[0], anchorY: it.at[1] });
    } else {
      return fail(`${at}: unknown type`);
    }
  }
  return { ok: true, body, shapes: items.filter((x) => x.type !== "text").length, images: images.size };
}
