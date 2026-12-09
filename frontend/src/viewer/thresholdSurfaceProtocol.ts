/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import type { SurfaceArrays, SurfaceGeom, ThresholdSurfaceOptions } from "./thresholdSurface";

export interface ThresholdSurfaceRequest {
  type: "surface";
  requestId: number;
  /** 画素のコピー（転送される）。 */
  data: ArrayLike<number>;
  geom: SurfaceGeom;
  opts: ThresholdSurfaceOptions;
}

export type ThresholdSurfaceResponse =
  | { type: "progress"; requestId: number; p: number }
  | { type: "done"; requestId: number; surface: SurfaceArrays | null }
  | { type: "error"; requestId: number; message: string };
