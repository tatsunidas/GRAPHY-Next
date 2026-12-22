/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * しきい値サーフェスの作成（ダイアログと外部 AI クライアント（MCP）が共用）。
 *
 * - 面は「全行を作り終えてから」まとめてシーンへ足す（途中で中止すれば物体は増えない）。
 * - 画素はコピーして Worker へ渡す（元の画素・切り取り・計測は触らない）。
 * - 返すのは数値・真偽・id・固定の語だけ（名前や患者情報は返さない）。
 */
import { downsampledGeom, polyFromArrays, surfaceFits, SurfaceTooManyError, SURFACE_RESOLUTIONS, SURFACE_TRIANGLES_MAX } from "../viewer/thresholdSurface";
import type { SurfaceGeom, SurfaceResolution, SurfaceResult } from "../viewer/thresholdSurface";
import type { SurfaceJob, SurfaceRunner } from "../viewer/thresholdSurfaceClient";
import { SURFACE_SMOOTH_ITERATIONS } from "../viewer/thresholdSurface";
import type { SceneObject } from "./scene3dStore";

type V3 = [number, number, number];
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 1 回に作れる面の数（要件）と、threshold 由来の面の総数の上限（MCP の連打対策）。 */
export const SURFACE_ROWS_MAX = 2;
export const SURFACE_OBJECTS_MAX = 4;

export interface SurfaceSource {
  /** 3D の画素（表示単位に換算済み。切り取り済み）。読むだけ。 */
  data: ArrayLike<number> & { slice(): ArrayLike<number> };
  geom: SurfaceGeom;
  unit: string;
  /** 画素の最小・最大。 */
  range: [number, number];
}

export interface SurfaceRowSpec {
  threshold: number;
  color: V3;
  opacity: number;
  largestOnly: boolean;
}

export type SurfaceRowResult =
  | { status: "ok"; objectId: string; triangles: number; areaMm2: number; closed: boolean }
  | { status: "empty" };

export interface CreateDeps {
  getSource: () => SurfaceSource | null;
  runner: SurfaceRunner;
  budgetMb: number;
  addMesh: (polydata: Any, opts: { name: string; color: V3; opacity: number; closed: boolean; source: NonNullable<SceneObject["source"]> }) => string | null;
}

export type CreateOutcome =
  | { ok: true; results: SurfaceRowResult[] }
  | { ok: false; error: "no-volume" | "surface-unavailable" | "busy" | "aborted" | "bad-param" | "failed" | "too-many-triangles"; neededMb?: number; triangles?: number; maxTriangles?: number };

let current: SurfaceJob | null = null;
let busy = false;

export function isSurfaceBusy(): boolean {
  return busy;
}

/** 計算中の面作成を中止する（terminate）。なければ何もしない。 */
export function abortSurfaceCreation(): void {
  current?.abort();
}

export async function createThresholdSurfaces(
  deps: CreateDeps,
  rows: SurfaceRowSpec[],
  opts: { smooth: boolean; resolution?: SurfaceResolution },
  onProgress?: (p: number) => void,
): Promise<CreateOutcome> {
  if (rows.length === 0 || rows.length > SURFACE_ROWS_MAX) return { ok: false, error: "bad-param" };
  if (busy) return { ok: false, error: "busy" };
  const src = deps.getSource();
  if (!src) return { ok: false, error: "no-volume" };
  const bpe = (src.data as unknown as { BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT ?? 4;
  const resolution = opts.resolution ?? 1;
  // 縮めた画素（Float32）は、Worker の中で元の画素と同時に持つ。
  const extra = resolution === 1 ? 0 : downsampledGeom(src.geom, resolution).dims.reduce((a, n) => a * n, 4);
  const fit = surfaceFits(src.data.length, bpe, deps.budgetMb, extra);
  if (!fit.fits) return { ok: false, error: "surface-unavailable", neededMb: fit.neededMb };

  busy = true;
  const built: (SurfaceResult | null)[] = [];
  try {
    for (let i = 0; i < rows.length; i++) {
      const job = deps.runner(
        src.data.slice(),
        src.geom,
        { threshold: rows[i].threshold, smoothIterations: opts.smooth ? SURFACE_SMOOTH_ITERATIONS : 0, largestOnly: rows[i].largestOnly, resolution },
        (p) => onProgress?.((i + p) / rows.length),
      );
      current = job;
      built.push(await job.promise);
    }
  } catch (e) {
    if (e instanceof SurfaceTooManyError) return { ok: false, error: "too-many-triangles", triangles: e.triangles, maxTriangles: SURFACE_TRIANGLES_MAX };
    return { ok: false, error: e instanceof Error && e.message === "aborted" ? "aborted" : "failed" };
  } finally {
    current = null;
    busy = false;
  }

  const results: SurfaceRowResult[] = [];
  for (let i = 0; i < rows.length; i++) {
    const s = built[i];
    if (!s) {
      results.push({ status: "empty" });
      continue;
    }
    const pd = polyFromArrays(s);
    const id = deps.addMesh(pd, {
      name: `Surface ${formatThreshold(rows[i].threshold)} ${src.unit}`.trim() + (resolution === 1 ? "" : ` (1/${resolution})`),
      color: rows[i].color,
      opacity: rows[i].opacity,
      closed: s.closed,
      source: {
        origin: "threshold",
        threshold: { value: rows[i].threshold, unit: src.unit, smoothIterations: opts.smooth ? SURFACE_SMOOTH_ITERATIONS : 0, largestOnly: rows[i].largestOnly, resolution },
      },
    });
    if (!id) {
      results.push({ status: "empty" });
      continue;
    }
    results.push({
      status: "ok",
      objectId: id,
      triangles: s.tris.length / 3,
      areaMm2: s.areaMm2,
      closed: s.closed,
    });
  }
  return { ok: true, results };
}

function formatThreshold(v: number): string {
  return Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100);
}

// ── MCP ────────────────────────────────────────────────

export interface ThresholdCommandDeps extends CreateDeps {
  listObjects: () => SceneObject[];
  removeObject: (id: string) => void;
}

const in01 = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;

export async function executeThresholdSurfaceCommand(
  deps: ThresholdCommandDeps,
  cmd: { kind: string; params?: unknown },
): Promise<{ ok: boolean; data?: Record<string, unknown>; error?: string }> {
  const p = (cmd.params ?? {}) as Record<string, unknown>;
  if (cmd.kind === "remove3dThresholdSurface") {
    if (typeof p.objectId !== "string") return { ok: false, error: "bad-param:objectId" };
    const obj = deps.listObjects().find((o) => o.id === p.objectId);
    if (!obj) return { ok: false, error: "not-found" };
    if (obj.source?.origin !== "threshold") return { ok: false, error: "not-threshold-surface" };
    deps.removeObject(obj.id);
    return { ok: true, data: { removed: true } };
  }
  if (cmd.kind !== "create3dThresholdSurface") return { ok: false, error: "bad-command" };

  if (typeof p.threshold !== "number" || !Number.isFinite(p.threshold)) return { ok: false, error: "bad-param:threshold" };
  let color: V3 = [0.95, 0.78, 0.65];
  if (p.color !== undefined) {
    if (!Array.isArray(p.color) || p.color.length !== 3 || !p.color.every(in01)) return { ok: false, error: "bad-param:color" };
    color = [p.color[0], p.color[1], p.color[2]];
  }
  if (p.opacity !== undefined && !in01(p.opacity)) return { ok: false, error: "bad-param:opacity" };
  if (p.largestOnly !== undefined && typeof p.largestOnly !== "boolean") return { ok: false, error: "bad-param:largestOnly" };
  if (p.smooth !== undefined && typeof p.smooth !== "boolean") return { ok: false, error: "bad-param:smooth" };
  if (p.resolution !== undefined && !SURFACE_RESOLUTIONS.includes(p.resolution as SurfaceResolution)) return { ok: false, error: "bad-param:resolution" };

  if (deps.listObjects().filter((o) => o.source?.origin === "threshold").length >= SURFACE_OBJECTS_MAX) return { ok: false, error: "limit" };
  const out = await createThresholdSurfaces(
    deps,
    [{ threshold: p.threshold, color, opacity: (p.opacity as number | undefined) ?? 1, largestOnly: p.largestOnly === true }],
    { smooth: p.smooth !== false, resolution: (p.resolution as SurfaceResolution | undefined) ?? 1 },
  );
  if (!out.ok) {
    const map: Record<string, string> = { "no-volume": "no-volume", "surface-unavailable": "surface-unavailable", busy: "busy", aborted: "aborted", "bad-param": "bad-param", failed: "failed", "too-many-triangles": "too-many-triangles" };
    return { ok: false, error: map[out.error] };
  }
  const r = out.results[0];
  if (r.status !== "ok") return { ok: false, error: "empty-surface" };
  return { ok: true, data: { objectId: r.objectId, triangles: r.triangles, areaMm2: r.areaMm2, closed: r.closed } };
}
