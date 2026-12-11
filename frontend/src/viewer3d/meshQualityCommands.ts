/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 面の間引き・平滑化（ダイアログと外部 AI クライアント（MCP）が共用）。
 *
 * - 元の面は変えない。結果は新しい面として足す。
 * - MCP へ返すのは id と数値・真偽だけ（面の名前は返さない。STL のファイル名が入りうる）。
 */
import { polyFromArrays } from "../viewer/thresholdSurface";
import { DEFAULT_KEEP_PERCENT, MESH_SMOOTHINGS, type MeshQualityOptions, type MeshQualityResult, type MeshSmoothing } from "../viewer/meshQuality";
import type { MeshQualityJob, MeshQualityRunner } from "../viewer/meshQualityClient";
import { getMeshArrays } from "../viewer/mesh3d";
import type { SceneObject } from "./scene3dStore";

type V3 = [number, number, number];
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 後処理で足せる面の数の上限（MCP の連打対策）。 */
export const QUALITY_OBJECTS_MAX = 4;

export interface MeshQualityDeps {
  listObjects: () => SceneObject[];
  getPolyData: (id: string) => Any | null;
  addMesh: (polydata: Any, opts: { name: string; color: V3; opacity: number; closed: boolean; source: NonNullable<SceneObject["source"]> }) => string | null;
  runner: MeshQualityRunner;
}

export type MeshQualityOutcome =
  | { ok: true; result: MeshQualityResult }
  | { ok: false; error: "not-found" | "not-mesh" | "busy" | "aborted" | "empty-surface" | "failed" };

let current: MeshQualityJob | null = null;

/** 計算中なら中止する（terminate）。 */
export function abortMeshQuality(): void {
  current?.abort();
}

export async function computeMeshQuality(
  deps: MeshQualityDeps,
  objectId: string,
  opts: MeshQualityOptions,
  onProgress?: (p: number) => void,
): Promise<MeshQualityOutcome> {
  if (current) return { ok: false, error: "busy" };
  const obj = deps.listObjects().find((o) => o.id === objectId);
  if (!obj) return { ok: false, error: "not-found" };
  if (obj.kind !== "mesh") return { ok: false, error: "not-mesh" };
  const pd = deps.getPolyData(objectId);
  if (!pd) return { ok: false, error: "not-found" };
  const { points, tris } = getMeshArrays(pd);
  try {
    current = deps.runner({ points: Float32Array.from(points), tris }, opts, onProgress);
    const result = await current.promise;
    return result ? { ok: true, result } : { ok: false, error: "empty-surface" };
  } catch (e) {
    return { ok: false, error: e instanceof Error && e.message === "aborted" ? "aborted" : "failed" };
  } finally {
    current = null;
  }
}

/** 計算の結果を、元と同じ色・透明度の新しい面として足す。元の面が消えていれば null。 */
export function addQualityMesh(deps: MeshQualityDeps, objectId: string, result: MeshQualityResult, opts: MeshQualityOptions): string | null {
  const obj = deps.listObjects().find((o) => o.id === objectId);
  if (!obj) return null;
  return deps.addMesh(polyFromArrays(result), {
    name: `${obj.name} (${opts.keepPercent}%)`,
    color: obj.color,
    opacity: obj.opacity,
    closed: result.after.closed,
    source: { origin: "quality" },
  });
}

export async function executeMeshQualityCommand(
  deps: MeshQualityDeps,
  cmd: { kind: string; params?: unknown },
): Promise<{ ok: boolean; data?: Record<string, unknown>; error?: string }> {
  if (cmd.kind !== "simplify3dSurface") return { ok: false, error: "bad-command" };
  const p = (cmd.params ?? {}) as Record<string, unknown>;
  if (typeof p.objectId !== "string") return { ok: false, error: "bad-param:objectId" };
  const keepPercent = p.keepPercent ?? DEFAULT_KEEP_PERCENT;
  if (typeof keepPercent !== "number" || !Number.isInteger(keepPercent) || keepPercent < 1 || keepPercent > 100) return { ok: false, error: "bad-param:keepPercent" };
  const smoothing = (p.smoothing ?? "none") as MeshSmoothing;
  if (!MESH_SMOOTHINGS.includes(smoothing)) return { ok: false, error: "bad-param:smoothing" };
  if (deps.listObjects().filter((o) => o.source?.origin === "quality").length >= QUALITY_OBJECTS_MAX) return { ok: false, error: "limit" };

  const opts = { keepPercent, smoothing };
  const out = await computeMeshQuality(deps, p.objectId, opts);
  if (!out.ok) return { ok: false, error: out.error };
  const id = addQualityMesh(deps, p.objectId, out.result, opts);
  if (!id) return { ok: false, error: "not-found" };
  const { before, after } = out.result;
  return {
    ok: true,
    data: {
      objectId: id,
      trianglesBefore: before.triangles,
      triangles: after.triangles,
      areaMm2Before: before.areaMm2,
      areaMm2: after.areaMm2,
      closed: after.closed,
      ...(before.volumeMm3 !== undefined ? { volumeMm3Before: before.volumeMm3 } : {}),
      ...(after.volumeMm3 !== undefined ? { volumeMm3: after.volumeMm3 } : {}),
    },
  };
}
