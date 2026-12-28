/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** ガンマ解析を Web Worker で走らせる（画面を固めない）。 */
import type { GammaSpec, GammaSummary } from "./gammaCore";

export function runGamma(spec: GammaSpec): Promise<GammaSummary> {
  const worker = new Worker(new URL("./gamma.worker.ts", import.meta.url), { type: "module" });
  return new Promise<GammaSummary>((resolve, reject) => {
    worker.onmessage = (e: MessageEvent<{ summary?: GammaSummary; error?: string }>) => {
      if (e.data.summary) resolve(e.data.summary);
      else reject(new Error(e.data.error ?? "gamma.failed"));
    };
    worker.onerror = () => reject(new Error("gamma.failed"));
    worker.postMessage(spec);
  }).finally(() => worker.terminate());
}
