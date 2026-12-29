/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 島の番号付けと平滑化を、画面を止めずに計算する。 */
import { labelIslands, type Connectivity, type IslandInput, type Islands } from "./islands";
import { smoothLabels, type SmoothInput, type SmoothMethod } from "./smoothing";

export type ShapeFilterRequest =
  | { kind: "islands"; src: IslandInput; dim: "2d" | "3d"; conn: Connectivity; voxelSizes: number[] }
  | { kind: "smooth"; src: SmoothInput; method: SmoothMethod; size: number };

self.onmessage = (e: MessageEvent<ShapeFilterRequest>) => {
  const req = e.data;
  const res: Islands | Uint8Array = req.kind === "islands"
    ? labelIslands(req.src, req.dim, req.conn, (s) => req.voxelSizes[s])
    : smoothLabels(req.src, req.method, req.size);
  const buffer = res instanceof Uint8Array ? res.buffer : res.labels.buffer;
  (self as unknown as Worker).postMessage(res, [buffer as ArrayBuffer]);
};
