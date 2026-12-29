/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 2D の面の ROI（注釈。画素の上に描いた形）を、患者座標 LPS（mm）の平面多角形にする。
 * 多角形は ROI 統計と同じ形の作り方（`buildRoiMesh`）なので、描いたシリーズに当てれば画像の上の統計と同じ画素を拾う。
 */
import { metaData } from "@cornerstonejs/core";
import { annotation as csAnnotation } from "@cornerstonejs/tools";
import { imageToWorldCoords, worldSpacingOf, worldToImageCoords } from "../viewer/imageCoords";
import { planeHasGeometry, roiPointsPx, type PointPx } from "../viewer/roiRead";
import { getRoiMaskMeta } from "../viewer/roiMaskStore";
import { buildRoiMesh, meshAreaMm2, pickSampleKind } from "../viewer/roiStats";

type Vec3 = [number, number, number];

export interface RoiSource {
  uid: string;
  /** 表の列の名前（ROI の名前。無ければツール名。同じ名前は番号で区別する）。 */
  name: string;
  studyUid: string | null;
  seriesUid: string | null;
  /** 描いたスライス（1 始まり）。分からなければ null。 */
  slice: number | null;
  c: number;
  t: number;
  /** 当てられない理由。あるときは verticesLps は空。 */
  problem: "not-area" | "no-geometry" | null;
  frameOfReferenceUid: string;
  verticesLps: Vec3[];
  /** 元の ROI の面積 mm²（どのシリーズに当てても同じ）。画素間隔が無ければ null。 */
  areaMm2: number | null;
}

/** 面の ROI（uid の並び順）を読む。読めない uid は落とす。 */
export function readRoiSources(uids: readonly string[]): RoiSource[] {
  const out: RoiSource[] = [];
  const used = new Set<string>();
  for (const uid of uids) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const ann = (csAnnotation.state as any).getAnnotation(uid);
    const tool = ann?.metadata?.toolName as string | undefined;
    const refId = ann?.metadata?.referencedImageId as string | undefined;
    if (!tool || !refId) continue;
    const meta = getRoiMaskMeta(uid);
    const base = meta?.label?.trim() || tool;
    let name = base;
    for (let i = 2; used.has(name); i++) name = `${base} (${i})`;
    used.add(name);

    const scope = meta?.scope;
    const series = metaData.get("generalSeriesModule", refId) as { seriesInstanceUID?: string } | undefined;
    const source: RoiSource = {
      uid,
      name,
      studyUid: scope?.studyUid ?? null,
      seriesUid: scope?.seriesUid ?? series?.seriesInstanceUID ?? null,
      slice: typeof scope?.z === "number" ? scope.z + 1 : null,
      c: typeof scope?.c === "number" ? scope.c : 0,
      t: typeof scope?.t === "number" ? scope.t : 0,
      problem: null,
      frameOfReferenceUid: "",
      verticesLps: [],
      areaMm2: null,
    };
    out.push(source);

    const closed = ann.data?.contour?.closed as boolean | undefined;
    if (pickSampleKind(tool, closed) !== "area") {
      source.problem = "not-area";
      continue;
    }
    const plane = metaData.get("imagePlaneModule", refId) as
      | (Parameters<typeof planeHasGeometry>[0] & { frameOfReferenceUID?: string })
      | undefined;
    const world = (ann.data?.contour?.polyline ?? ann.data?.handles?.points ?? []) as number[][];
    if (!plane || !planeHasGeometry(plane) || !plane.frameOfReferenceUID || !world.length) {
      source.problem = "no-geometry";
      continue;
    }
    const basis = worldSpacingOf(refId);
    const pointsPx = roiPointsPx(world, (w) => worldToImageCoords(refId, w as Vec3) as PointPx, basis.col, basis.row);
    const mesh = buildRoiMesh(tool, pointsPx, closed, undefined, { col: basis.col, row: basis.row });
    if (!mesh?.closed || mesh.pointsPx.length < 3) {
      source.problem = "not-area";
      continue;
    }
    source.frameOfReferenceUid = plane.frameOfReferenceUID;
    source.verticesLps = mesh.pointsPx.map((p) => imageToWorldCoords(refId, p));
    source.areaMm2 = meshAreaMm2(mesh, basis.col, basis.row);
  }
  return out;
}
