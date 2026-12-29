/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** ボクセルごとのガンマ値と要約を、参照のスライスごとの進捗つきで返す Web Worker。 */
import { computeGamma, GammaInputError, type GammaSpec } from "./gammaCore";

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<GammaSpec>) => void) | null;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
};

scope.onmessage = (e) => {
  try {
    const result = computeGamma(e.data, (progress) => scope.postMessage({ progress }));
    scope.postMessage({ result }, [result.gamma.buffer]);
  } catch (error) {
    scope.postMessage({ error: error instanceof GammaInputError ? error.code : "gamma.failed" });
  }
};
