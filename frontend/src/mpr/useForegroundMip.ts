/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 前景の最大値投影に使う体積を作る（位置と値が変わったときだけ作り直す。保存しない）。 */
import { useEffect, useRef, useState } from "react";
import { log } from "../log";
import { foregroundGrid, resampleForeground } from "../viewer/fusionMipVolume";
import { imageDataFromGeom } from "../viewer/labelVolume";
import type { SectionFusion } from "../viewer/mprFusionLayer";
import { getAppliedVolumeMaxMb, getMax3dTextureSize } from "../viewer/volumeMemory";

export interface ForegroundMip {
  imageData: ReturnType<typeof imageDataFromGeom>;
  dims: [number, number, number];
  max: number;
}
export type ForegroundMipProblem = "too-large" | "failed";

export function useForegroundMip(content: SectionFusion | null, key: string) {
  const [built, setBuilt] = useState<{ key: string; volume: ForegroundMip | null; problem: ForegroundMipProblem | null } | null>(null);
  const contentRef = useRef(content);
  contentRef.current = content;
  const builtRef = useRef(built);
  builtRef.current = built;
  const wanted = content ? key : "";

  useEffect(() => {
    const f = contentRef.current;
    if (!wanted || !f || builtRef.current?.key === wanted) return;
    let stopped = false;
    void (async () => {
      try {
        const geom = foregroundGrid(f.source, f.xf);
        const maxDim = getMax3dTextureSize();
        const tooLarge = geom.dims[0] * geom.dims[1] * geom.dims[2] * Float32Array.BYTES_PER_ELEMENT > getAppliedVolumeMaxMb() * 1024 * 1024
          || (maxDim !== null && geom.dims.some((d) => d > maxDim));
        if (tooLarge) {
          setBuilt({ key: wanted, volume: null, problem: "too-large" });
          return;
        }
        const r = await resampleForeground(f.source, f.xf, f.scale, geom, () => stopped);
        if (r && !stopped) {
          setBuilt({ key: wanted, volume: { imageData: imageDataFromGeom(geom, r.values), dims: geom.dims, max: r.max }, problem: null });
        }
      } catch (e) {
        log.warn("foreground MIP", e);
        if (!stopped) setBuilt({ key: wanted, volume: null, problem: "failed" });
      }
    })();
    return () => {
      stopped = true;
    };
  }, [wanted]);

  const current = built && built.key === wanted ? built : null;
  return { volume: current?.volume ?? null, problem: current?.problem ?? null };
}
