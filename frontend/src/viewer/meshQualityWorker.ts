/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 面の間引き・平滑化の Web Worker（`thresholdSurfaceWorker.ts` と同じ作法。中止はクライアント側の terminate）。 */
import { processMesh } from "./meshQuality";
import type { MeshQualityRequest, MeshQualityResponse } from "./meshQualityClient";

self.onmessage = (ev: MessageEvent<MeshQualityRequest>) => {
  const req = ev.data;
  const post = (msg: MeshQualityResponse, transfer: Transferable[] = []) =>
    (self as unknown as Worker).postMessage(msg, transfer);
  processMesh(req.mesh, req.opts, (p) => post({ type: "progress", p }))
    .then((out) => post({ type: "done", result: out }, out ? [out.points.buffer, out.tris.buffer] : []))
    .catch((e) => post({ type: "error", message: e instanceof Error ? e.message : String(e) }));
};
