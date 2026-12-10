/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** しきい値サーフェスを作る Web Worker（`regWorker.ts` と同じ作法。中止はクライアント側の terminate）。 */
import { buildThresholdSurface, SurfaceTooManyError } from "./thresholdSurface";
import type { ThresholdSurfaceRequest, ThresholdSurfaceResponse } from "./thresholdSurfaceProtocol";

self.onmessage = (ev: MessageEvent<ThresholdSurfaceRequest>) => {
  const req = ev.data;
  const post = (msg: ThresholdSurfaceResponse, transfer: Transferable[] = []) =>
    (self as unknown as Worker).postMessage(msg, transfer);
  try {
    const out = buildThresholdSurface(req.data, req.geom, req.opts, (p) => post({ type: "progress", requestId: req.requestId, p }));
    if (!out) {
      post({ type: "done", requestId: req.requestId, surface: null });
      return;
    }
    post({ type: "done", requestId: req.requestId, surface: out }, [out.points.buffer, out.tris.buffer]);
  } catch (e) {
    if (e instanceof SurfaceTooManyError) {
      post({ type: "tooMany", requestId: req.requestId, triangles: e.triangles });
      return;
    }
    post({ type: "error", requestId: req.requestId, message: e instanceof Error ? e.message : String(e) });
  }
};
