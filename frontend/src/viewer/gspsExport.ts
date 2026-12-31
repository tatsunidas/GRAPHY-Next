/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 2D の ROI・注釈 → DICOM GSPS（Grayscale Softcopy Presentation State・11.1）書き出しリクエストの組み立て。
 *
 * <p>全ツールが対象（面・線・点・計測・文字・矢印）。図形は POINT と POLYLINE だけで表す
 * （円・楕円・矩形は頂点列の多角形。閉じる図形は先頭点を末尾にも置く）。文字は TextObject。
 * 座標は**画素座標**（DICOM の PIXEL の規約＝左上隅が (0,0)）で、backend は**そのまま書く**。
 * `worldToImageCoords` が返す値はすでにこの規約なので、半画素を足さない（`roiRead.roiPointsPx` が
 * 幾何の無いシリーズの換算も同じ規約に揃える）。
 */
import { isUnacceptedRoi } from "./roiProposalWatch";
import { homeImageIdOf } from "./phaseRoi";
import { metaData } from "@cornerstonejs/core";
import { annotation as csAnnotation } from "@cornerstonejs/tools";
import { tOutsideReact } from "../i18n/i18n";
import { exportDicomGsps, type GspsExportRequest, type GspsGraphic, type GspsText, type SegExportResult } from "../api";
import { frameOfImageId } from "./imageId";
import { worldSpacingOf, worldToImageCoords } from "./imageCoords";
import { ARROW_ONLY_MARK, roiKindOf } from "./roiKind";
import { roiPointsPx } from "./roiRead";
import { getRoiMaskMeta } from "./roiMaskStore";
import { getRoiStats } from "./roiStatsStore";
import { roiStatsSummary } from "./roiStatsText";
import { circlePolygon, ellipsePolygon, rectPolygon, sopOf } from "./rtstructExport";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyObj = Record<string, any>;
type V3 = [number, number, number];
type P2 = [number, number];

/** 変換の入力（Cornerstone の注釈から取り出した、画像 1 枚ぶんの 1 件）。 */
export interface GspsAnnotationInput {
  tool: string;
  /** 閉じた輪郭か（自由曲線・スプラインの判別）。 */
  closed?: boolean;
  /** world（患者座標 mm、または幾何の無いシリーズの擬似座標）。 */
  handles: V3[];
  polyline: V3[];
  /** 円・矩形の多角形化に使う面内基底。 */
  rowCos: V3;
  colCos: V3;
  /** world → 画素座標（左上隅が (0,0)）。変換できない頂点は落とす。 */
  toPx: (world: V3[]) => P2[];
  /** 矢印・ラベルの文字。 */
  ownText?: string;
  /** ROI マネージャで付けた名前。 */
  label?: string;
  /** 統計の要約（取れたときだけ）。 */
  statsText?: string;
}

export interface GspsPieces {
  graphics: Omit<GspsGraphic, "sopInstanceUid" | "frameNumber">[];
  texts: Omit<GspsText, "sopInstanceUid" | "frameNumber">[];
}

/** 矢じりの翼の開き（見た目だけの値。計測には使わない）。 */
const ARROW_WING_ANGLE = (25 * Math.PI) / 180;
/** 矢じりの翼の長さ＝矢の長さの割合と上限（画素。見た目だけ）。 */
const ARROW_WING_RATIO = 0.25;
const ARROW_WING_MAX_PX = 12;

const flat = (pts: P2[]): number[] => pts.flatMap((p) => [p[0], p[1]]);
const closeRing = (pts: P2[]): P2[] => (pts.length > 0 ? [...pts, pts[0]] : pts);
const midpoint = (a: P2, b: P2): P2 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

/** 矢じり（先端を挟む 3 点）。先端 tip から尾 tail の向きへ翼を開く。長さ 0 なら null。 */
export function arrowHead(tip: P2, tail: P2): P2[] | null {
  const dx = tail[0] - tip[0];
  const dy = tail[1] - tip[1];
  const len = Math.hypot(dx, dy);
  if (!(len > 0)) return null;
  const wing = Math.min(len * ARROW_WING_RATIO, ARROW_WING_MAX_PX);
  const ux = dx / len;
  const uy = dy / len;
  const rot = (a: number): P2 => [
    tip[0] + wing * (ux * Math.cos(a) - uy * Math.sin(a)),
    tip[1] + wing * (ux * Math.sin(a) + uy * Math.cos(a)),
  ];
  return [rot(ARROW_WING_ANGLE), tip, rot(-ARROW_WING_ANGLE)];
}

/** 矢印・ラベルが持つ文字。空白だけ・文字なしの矢の目印は「文字なし」。 */
export function ownTextOf(raw: unknown): string {
  const s = typeof raw === "string" ? raw.split(ARROW_ONLY_MARK).join("") : "";
  return s.trim() ? s : "";
}

/**
 * 注釈 1 件 → GSPS の図形と文字（純関数）。変換できなければ空（呼び出し側が「省いた件数」に数える）。
 * 文字は、矢印・ラベルは自分の文字（無ければ ROI 名）、それ以外は「ROI 名」と「統計の要約」を改行でつなぐ。
 */
export function annotationToGsps(a: GspsAnnotationInput): GspsPieces {
  const out: GspsPieces = { graphics: [], texts: [] };
  const tool = a.tool.trim().toLowerCase();
  const h = a.toPx(a.handles);
  const pl = a.toPx(a.polyline);
  const poly = (pts: P2[], close = false) => {
    const p = close ? closeRing(pts) : pts;
    if (p.length >= 2) out.graphics.push({ type: "POLYLINE", points: flat(p) });
  };
  const text = (t: string, at: P2 | undefined) => {
    if (t.trim() && at) out.texts.push({ text: t, anchorX: at[0], anchorY: at[1] });
  };
  const caption = [a.label?.trim(), a.statsText?.trim()].filter((s): s is string => !!s).join("\n");

  switch (tool) {
    case "arrowannotate": {
      // 先端（矢が指す所）= handles[0]、尾（文字が付く所）= handles[1]。
      if (h.length < 2) return out;
      poly([h[0], h[1]]);
      const head = arrowHead(h[0], h[1]);
      if (head) poly(head);
      text(a.ownText || a.label?.trim() || "", h[1]);
      return out;
    }
    case "label":
      if (h.length < 1) return out;
      text(a.ownText || a.label?.trim() || "", h[0]);
      return out;
    case "length":
      if (h.length < 2) return out;
      poly([h[0], h[1]]);
      text(caption, midpoint(h[0], h[1]));
      return out;
    case "bidirectional":
      if (h.length < 4) return out;
      poly([h[0], h[1]]);
      poly([h[2], h[3]]);
      text(caption, midpoint(h[0], h[1]));
      return out;
    case "angle":
      if (h.length < 3) return out;
      poly([h[0], h[1], h[2]]);
      text(caption, h[1]);
      return out;
    case "cobbangle":
      if (h.length < 4) return out;
      poly([h[0], h[1]]);
      poly([h[2], h[3]]);
      text(caption, h[1]);
      return out;
    case "probe":
    case "dragprobe":
    case "graphypointroi":
      if (h.length < 1) return out;
      out.graphics.push({ type: "POINT", points: [h[0][0], h[0][1]] });
      text(caption, h[0]);
      return out;
    case "ellipticalroi": {
      if (a.handles.length < 4) return out;
      const ring = a.toPx(ellipsePolygon(a.handles));
      poly(ring, true);
      text(caption, ring[0]);
      return out;
    }
    case "circleroi": {
      if (a.handles.length < 2) return out;
      const ring = a.toPx(circlePolygon(a.handles, a.rowCos, a.colCos));
      poly(ring, true);
      text(caption, ring[0]);
      return out;
    }
    default:
      break;
  }
  if (/^rectangleroi/.test(tool)) {
    if (a.handles.length < 3) return out;
    const ring = a.toPx(rectPolygon(a.handles, a.rowCos, a.colCos));
    poly(ring, true);
    text(caption, ring[0]);
    return out;
  }
  // 自由曲線・多角形・スプライン・折れ線: 輪郭（無ければハンドル）をそのまま。
  const pts = pl.length >= 2 ? pl : h;
  poly(pts, roiKindOf(a.tool, a.closed) !== "line");
  text(caption, pts[0]);
  return out;
}

export interface GspsExportOutcome {
  /** 保存した PR シリーズ（参照シリーズごとに 1 つ）。 */
  results: SegExportResult[];
  /** 書いた注釈の数。 */
  written: number;
  /** 参照画像が分からないなどで省いた注釈の数。 */
  skipped: number;
}

/**
 * 注釈（Cornerstone の UID）を GSPS として保存する。参照シリーズごとに PR シリーズを 1 つ作る。
 * 書ける注釈が 0 件なら何も保存せず null。省いた件数は結果に入れる（黙って落とさない）。
 */
export async function exportRoisAsGsps(uids: string[]): Promise<GspsExportOutcome | null> {
  interface Group { studyUid: string; seriesUid: string; graphics: GspsGraphic[]; texts: GspsText[]; written: number }
  const groups = new Map<string, Group>();
  let skipped = 0;

  for (const uid of uids.filter((u) => !isUnacceptedRoi(u))) {
    const ann = (csAnnotation.state as AnyObj).getAnnotation?.(uid) as AnyObj | undefined;
    const refId = homeImageIdOf(ann);
    if (!ann || !refId) { skipped++; continue; }
    const sop = sopOf(refId);
    const gsm = (metaData.get("generalSeriesModule", refId) as AnyObj) ?? {};
    const meta = getRoiMaskMeta(uid);
    const studyUid = (meta?.scope?.studyUid ?? gsm.studyInstanceUID) as string | undefined;
    const seriesUid = (meta?.scope?.seriesUid ?? gsm.seriesInstanceUID) as string | undefined;
    if (!sop || !studyUid || !seriesUid) { skipped++; continue; }

    const plane = (metaData.get("imagePlaneModule", refId) as AnyObj) ?? {};
    const iop = plane.imageOrientationPatient as number[] | undefined;
    const rowCos: V3 = iop && iop.length >= 6 ? [iop[0], iop[1], iop[2]] : [1, 0, 0];
    const colCos: V3 = iop && iop.length >= 6 ? [iop[3], iop[4], iop[5]] : [0, 1, 0];
    const basis = worldSpacingOf(refId);
    const toPx = (world: V3[]): P2[] =>
      roiPointsPx(world, (w) => worldToImageCoords(refId, w) as [number, number], basis.col, basis.row).map((p) => [p[0], p[1]] as P2);

    const tool = String(ann.metadata?.toolName ?? "");
    const stats = getRoiStats(uid);
    const pieces = annotationToGsps({
      tool,
      closed: ann.data?.contour?.closed as boolean | undefined,
      handles: (ann.data?.handles?.points as V3[] | undefined) ?? [],
      polyline: (ann.data?.contour?.polyline as V3[] | undefined) ?? [],
      rowCos,
      colCos,
      toPx,
      ownText: ownTextOf(ann.data?.text),
      label: meta?.label,
      statsText: roiStatsSummary(stats, tOutsideReact) || undefined,
    });
    if (!pieces.graphics.length && !pieces.texts.length) { skipped++; continue; }

    const f0 = frameOfImageId(refId); // 0 始まり or null
    const frameNumber = f0 === null ? null : f0 + 1; // DICOM は 1 始まり
    const g = groups.get(seriesUid) ?? { studyUid, seriesUid, graphics: [], texts: [], written: 0 };
    for (const x of pieces.graphics) g.graphics.push({ sopInstanceUid: sop, frameNumber, ...x });
    for (const x of pieces.texts) g.texts.push({ sopInstanceUid: sop, frameNumber, ...x });
    g.written++;
    groups.set(seriesUid, g);
  }

  if (groups.size === 0) return null;
  const results: SegExportResult[] = [];
  let written = 0;
  for (const g of groups.values()) {
    const req: GspsExportRequest = {
      studyInstanceUid: g.studyUid,
      seriesInstanceUid: g.seriesUid,
      label: "ROI",
      graphics: g.graphics,
      texts: g.texts,
    };
    results.push(await exportDicomGsps(req));
    written += g.written;
  }
  return { results, written, skipped };
}
