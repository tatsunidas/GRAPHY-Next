/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * ボクセルごとのガンマ値を Web Worker で求める（画面を固めない）。
 * 中止は Worker ごと止める。中止した後は進捗も結果も返さず、`gamma.aborted` で失敗にする。
 */
import type { GammaResult, GammaSpec } from "./gammaCore";

interface Message {
  progress?: number;
  result?: GammaResult;
  error?: string;
}

export function runGammaVolume(spec: GammaSpec, onProgress?: (fraction: number) => void, signal?: AbortSignal): Promise<GammaResult> {
  if (signal?.aborted) return Promise.reject(new Error("gamma.aborted"));
  const worker = new Worker(new URL("./gammaVolume.worker.ts", import.meta.url), { type: "module" });
  let abort = () => {};
  return new Promise<GammaResult>((resolve, reject) => {
    abort = () => {
      worker.terminate();
      reject(new Error("gamma.aborted"));
    };
    signal?.addEventListener("abort", abort, { once: true });
    worker.onmessage = (e: MessageEvent<Message>) => {
      // 中止の前に届いていた通知も捨てる
      if (signal?.aborted) return;
      const { progress, result, error } = e.data;
      if (result) resolve(result);
      else if (progress === undefined) reject(new Error(error ?? "gamma.failed"));
      else {
        try {
          onProgress?.(progress);
        } catch (thrown) {
          reject(thrown);
        }
      }
    };
    worker.onerror = () => reject(new Error("gamma.failed"));
    worker.postMessage(spec);
  }).finally(() => {
    signal?.removeEventListener("abort", abort);
    worker.terminate();
  });
}
