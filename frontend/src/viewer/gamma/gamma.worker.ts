/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { computeGamma, GammaInputError, type GammaSpec } from "./gammaCore";

self.onmessage = (e: MessageEvent<GammaSpec>) => {
  try {
    self.postMessage({ summary: computeGamma(e.data).summary });
  } catch (error) {
    self.postMessage({ error: error instanceof GammaInputError ? error.code : "gamma.failed" });
  }
};
