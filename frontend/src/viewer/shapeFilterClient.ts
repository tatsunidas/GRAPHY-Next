/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import type { Islands } from "./islands";
import type { ShapeFilterRequest } from "./shapeFilterWorker";

/** 1 回の計算ごとに Worker を作る。`cancel` は途中でも止める。 */
export function runShapeFilter(req: ShapeFilterRequest): { result: Promise<Islands | Uint8Array>; cancel: () => void } {
  const worker = new Worker(new URL("./shapeFilterWorker.ts", import.meta.url), { type: "module" });
  const result = new Promise<Islands | Uint8Array>((resolve, reject) => {
    worker.onmessage = (e: MessageEvent<Islands | Uint8Array>) => {
      worker.terminate();
      resolve(e.data);
    };
    worker.onerror = (e) => {
      worker.terminate();
      reject(new Error(e.message || "worker failed"));
    };
    worker.postMessage(req);
  });
  return { result, cancel: () => worker.terminate() };
}
