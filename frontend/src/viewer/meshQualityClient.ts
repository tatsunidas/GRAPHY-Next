/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 面の間引き・平滑化を Web Worker で行う。配列は呼び出し側のコピーを転送する。中止は Worker の terminate。 */
import type { MeshQualityOptions, MeshQualityResult } from "./meshQuality";
import type { SurfaceArrays } from "./thresholdSurface";

export interface MeshQualityRequest {
  mesh: SurfaceArrays;
  opts: MeshQualityOptions;
}

export type MeshQualityResponse =
  | { type: "progress"; p: number }
  | { type: "done"; result: MeshQualityResult | null }
  | { type: "error"; message: string };

export interface MeshQualityJob {
  promise: Promise<MeshQualityResult | null>;
  abort: () => void;
}

/** 計算の実体（ダイアログと MCP が共用。テストでは偽物に差し替える）。 */
export type MeshQualityRunner = (mesh: SurfaceArrays, opts: MeshQualityOptions, onProgress?: (p: number) => void) => MeshQualityJob;

export const runMeshQualityInWorker: MeshQualityRunner = (mesh, opts, onProgress) => {
  const worker = new Worker(new URL("./meshQualityWorker.ts", import.meta.url), { type: "module" });
  let settled = false;
  let abortFn = () => {};
  const promise = new Promise<MeshQualityResult | null>((resolve, reject) => {
    const finish = () => {
      settled = true;
      worker.terminate();
    };
    abortFn = () => {
      if (settled) return;
      finish();
      reject(new Error("aborted"));
    };
    worker.onmessage = (ev: MessageEvent<MeshQualityResponse>) => {
      const msg = ev.data;
      if (msg.type === "progress") {
        onProgress?.(msg.p);
        return;
      }
      finish();
      if (msg.type === "error") reject(new Error(msg.message));
      else resolve(msg.result);
    };
    worker.onerror = (e) => {
      if (settled) return;
      finish();
      reject(new Error(e.message || "mesh worker failed"));
    };
    const req: MeshQualityRequest = { mesh, opts };
    worker.postMessage(req, [mesh.points.buffer, mesh.tris.buffer]);
  });
  return { promise, abort: () => abortFn() };
};
