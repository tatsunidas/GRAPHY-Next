/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 検出・分類の結果を本体に記録する（`host.findings.record`）。外れた値が 1 つでもあれば、丸めず・捨てず、全部を断る
 * （`inference/inferenceResults.ts` と同じ）。画像は読まず、シリーズの並び（layout）の幾何で範囲を確かめる。
 */
import { announceFindingsChanged } from "../aifinding/api";
import { fetchSeriesLayout, type SeriesLayoutCell, type SeriesLayoutDto } from "../api";
import { HttpError, httpSend } from "../http";
import { tOutsideReact as t } from "../i18n/i18n";
import { checkReport, MAX_NAME_CHARS, MAX_SHAPES, MAX_VALUES, shapesToAnnotations, type Checked } from "../inference/inferenceResults";
import type {
  PluginExportGrid,
  PluginFinding,
  PluginFindingsApi,
  PluginFindingsRequest,
  PluginManifest,
} from "./pluginTypes";

export const MAX_REGION_POINTS = 500;
export const MAX_NOTE_CHARS = 2000;

type Vec3 = [number, number, number];

interface Plane {
  grid: PluginExportGrid;
  cells: SeriesLayoutCell[];
}

export interface FindingsBody {
  studyUid: string;
  seriesUid: string;
  model: { modelId?: string; name: string; version: string; weightsSha256?: string };
  allowedClasses: string[];
  findings: Array<{
    className: string;
    probability: number | null;
    shape: "point" | "box" | "region" | null;
    points: Vec3[];
    sopInstanceUid: string | null;
    frameNumber: number | null;
    needsReview: boolean | null;
    note: string | null;
  }>;
}

const fail = (error: string, index?: number) => ({ ok: false as const, error, index });
const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** スライスごとの面。面の厚みの代わりに、隣の面までの距離（1 枚だけなら画素の大きさ）を使う。 */
function planesOf(layout: SeriesLayoutDto): { planes: Plane[]; normal: number[] } {
  const iop = layout.imageOrientationPatient;
  const { imageWidth: w, imageHeight: h, pixelSpacingCol: dx, pixelSpacingRow: dy } = layout;
  if (!iop || !(w > 0 && h > 0 && dx > 0 && dy > 0) || !layout.zSpatial?.length) return { planes: [], normal: [0, 0, 0] };
  const [r, c] = [iop.slice(0, 3), iop.slice(3, 6)];
  const normal = [r[1] * c[2] - r[2] * c[1], r[2] * c[0] - r[0] * c[2], r[0] * c[1] - r[1] * c[0]];
  const at = layout.zSpatial.map((z) => dot(z.imagePositionPatient, normal));
  const planes = layout.zSpatial.map((z, i) => {
    const gaps = at.map((v) => Math.abs(v - at[i])).filter((g) => g > 1e-3);
    const grid: PluginExportGrid = {
      dims: [w, h, 1],
      spacing: [dx, dy, gaps.length ? Math.min(...gaps) : Math.max(dx, dy)],
      ipp: z.imagePositionPatient,
      iop: [...iop],
      sliceStep: [0, 0, 0],
    };
    return { grid, cells: layout.cells.filter((x) => x.z === z.z) };
  });
  return { planes, normal };
}

/** 宣言した大きさ・名前・確率・位置を確かめ、backend に送る形にする。`index` は最初に外れた所見の番号（0 始まり）。 */
export function checkFindings(
  layout: SeriesLayoutDto,
  req: PluginFindingsRequest,
): Checked<FindingsBody> & { index?: number } {
  const model = req?.model;
  const short = (s: unknown) => typeof s === "string" && s.trim() !== "" && s.length <= 64;
  if (!model || !short(model.name) || !short(model.version) || (model.modelId !== undefined && !short(model.modelId))) return fail("bad-result");
  if (model.weightsSha256 !== undefined && !/^[0-9a-fA-F]{64}$/.test(model.weightsSha256)) return fail("bad-result");
  const allowed = req.allowedClasses ?? [];
  if (!Array.isArray(allowed) || allowed.length > MAX_VALUES
    || !allowed.every((n) => typeof n === "string" && n.trim() !== "" && n.length <= MAX_NAME_CHARS)) return fail("bad-result");
  if (!Array.isArray(req.findings) || req.findings.length > MAX_SHAPES) return fail("bad-result");

  const { planes, normal } = planesOf(layout);
  const loaderFrames = layout.axes?.loaderFrames === true || layout.axes?.stackAxis === "t";
  const frameOf = (cell: SeriesLayoutCell) => (loaderFrames && cell.frame !== undefined && cell.frame >= 0 ? cell.frame + 1 : null);
  const named = (cell: SeriesLayoutCell, f: PluginFinding) =>
    (f.sopInstanceUid === undefined || cell.sopInstanceUid === f.sopInstanceUid)
    && (f.frame === undefined || f.frame === (frameOf(cell) ?? 1));

  const body: FindingsBody = {
    studyUid: req.series.studyUid,
    seriesUid: req.series.seriesUid,
    model: { modelId: model.modelId, name: model.name, version: model.version, weightsSha256: model.weightsSha256 },
    allowedClasses: allowed,
    findings: [],
  };
  for (const [index, f] of req.findings.entries()) {
    if (!f || typeof f !== "object") return fail("bad-result", index);
    const report = checkReport({ allowedClasses: allowed, classes: [{ name: f.className, probability: f.probability }] });
    if (!report.ok) return fail(report.error, index);
    if (f.needsReview !== undefined && typeof f.needsReview !== "boolean") return fail("bad-result", index);
    if (f.note !== undefined && (typeof f.note !== "string" || f.note.length > MAX_NOTE_CHARS)) return fail("bad-result", index);
    if (f.frame !== undefined && (f.sopInstanceUid === undefined || !Number.isInteger(f.frame) || f.frame < 1)) return fail("bad-result", index);
    if ([f.point, f.box, f.region].filter((s) => s !== undefined).length > 1) return fail("bad-result", index);

    const shape = f.point ? "point" : f.box ? "box" : f.region ? "region" : null;
    let points: Vec3[] = [];
    let cell: SeriesLayoutCell | undefined;
    if (shape === null) {
      // 位置の無い所見（検査全体の分類など）。画像だけの指定は、そのシリーズにあることを確かめる
      if (f.point !== undefined || f.box !== undefined || f.region !== undefined) return fail("bad-result", index);
      if (f.sopInstanceUid !== undefined) {
        cell = layout.cells.find((x) => named(x, f));
        if (!cell) return fail("unknown-image", index);
      }
    } else {
      if (!planes.length) return fail("no-geometry", index);
      const region = f.region?.points;
      if (shape === "region" && (!Array.isArray(region) || region.length < 3 || region.length > MAX_REGION_POINTS)) {
        return fail("bad-result", index);
      }
      points = shape === "point" ? [f.point!.lps] : shape === "box" ? [f.box!.fromLps, f.box!.toLps] : region!;
      const shapes = shape === "box"
        ? { boxes: [{ fromLps: points[0], toLps: points[1] }] }
        : { points: points.map((lps) => ({ lps })) };
      let error = "point-outside";
      let best: { distance: number; plane: Plane } | null = null;
      for (const plane of planes) {
        const r = shapesToAnnotations(plane.grid, [plane.cells[0]?.sopInstanceUid ?? null], shapes);
        if (!r.ok) {
          if (r.error !== "point-outside") error = r.error;
          continue;
        }
        if (!plane.cells.some((x) => named(x, f))) {
          error = "unknown-image";
          continue;
        }
        const distance = Math.abs(dot([0, 1, 2].map((q) => points[0][q] - plane.grid.ipp[q]), normal));
        if (!best || distance < best.distance) best = { distance, plane };
      }
      if (!best) return fail(error, index);
      cell = best.plane.cells.find((x) => named(x, f));
    }
    body.findings.push({
      className: f.className,
      probability: f.probability ?? null,
      shape,
      points,
      sopInstanceUid: cell?.sopInstanceUid ?? null,
      frameNumber: cell ? frameOf(cell) : null,
      needsReview: f.needsReview ?? null,
      note: f.note ?? null,
    });
  }
  return { ok: true, value: body };
}

function failure(code: string, index?: number, detail = code) {
  const key = `findings.err.${code}`;
  const msg = t(key, { detail });
  const message = msg === key ? t("findings.err.request-failed", { detail }) : msg;
  return { ok: false as const, error: code, message, ...(index === undefined ? {} : { index }) };
}

export function pluginFindingsApi(m: PluginManifest): PluginFindingsApi {
  return {
    async record(req) {
      const { studyUid, seriesUid } = req?.series ?? {};
      if (!studyUid || !seriesUid) return failure("bad-result");
      try {
        const checked = checkFindings(await fetchSeriesLayout(studyUid, seriesUid), req);
        if (!checked.ok) return failure(checked.error, checked.index);
        const r = await httpSend<{ runId: number; count: number }>(
          `/api/plugins/${encodeURIComponent(m.id)}/findings`, "POST", checked.value);
        announceFindingsChanged();
        return { ok: true, runId: r.runId, count: r.count };
      } catch (e) {
        return failure("request-failed", undefined, e instanceof HttpError ? e.message : String(e));
      }
    },
  };
}
