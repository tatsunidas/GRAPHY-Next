/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * しきい値サーフェスを Web Worker で作る。画素は呼び出し側のコピーを転送する
 * （転送後は触らない＝detach される。`regWorkerClient` と同じ約束）。
 * 中止は Worker の terminate（計算中は postMessage が届かないため）。
 */
import { SurfaceTooManyError, type SurfaceGeom, type SurfaceResult, type ThresholdSurfaceOptions } from "./thresholdSurface";
import type { ThresholdSurfaceRequest, ThresholdSurfaceResponse } from "./thresholdSurfaceProtocol";

let nextRequestId = 1;

export interface SurfaceJob {
  promise: Promise<SurfaceResult | null>;
  abort: () => void;
}

/** 計算の実体（ダイアログと MCP が共用する型。テストでは偽物に差し替える）。 */
export type SurfaceRunner = (
  data: ArrayLike<number>,
  geom: SurfaceGeom,
  opts: ThresholdSurfaceOptions,
  onProgress?: (p: number) => void,
) => SurfaceJob;

export const runSurfaceInWorker: SurfaceRunner = (data, geom, opts, onProgress) => {
  const requestId = nextRequestId++;
  const worker = new Worker(new URL("./thresholdSurfaceWorker.ts", import.meta.url), { type: "module" });
  let settled = false;
  let abortFn = () => {};
  const promise = new Promise<SurfaceResult | null>((resolve, reject) => {
    abortFn = () => {
      if (settled) return;
      settled = true;
      worker.terminate();
      reject(new Error("aborted"));
    };
    worker.onmessage = (ev: MessageEvent<ThresholdSurfaceResponse>) => {
      const msg = ev.data;
      if (msg.requestId !== requestId) return;
      if (msg.type === "progress") {
        onProgress?.(msg.p);
        return;
      }
      settled = true;
      worker.terminate();
      if (msg.type === "error") reject(new Error(msg.message));
      else if (msg.type === "tooMany") reject(new SurfaceTooManyError(msg.triangles));
      else resolve(msg.surface);
    };
    worker.onerror = (e) => {
      if (settled) return;
      settled = true;
      worker.terminate();
      reject(new Error(e.message || "surface worker failed"));
    };
    const req: ThresholdSurfaceRequest = { type: "surface", requestId, data, geom, opts };
    const buf = (data as unknown as { buffer?: ArrayBuffer }).buffer;
    worker.postMessage(req, buf ? [buf] : []);
  });
  return { promise, abort: () => abortFn() };
};
