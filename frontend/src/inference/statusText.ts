/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import type { InferenceStatus } from "./useInferenceStatus";

export const gib = (mib: number) => (mib / 1024).toFixed(1).replace(/\.0$/, "");

export function pillText(t: (k: string, v?: Record<string, string | number>) => string, s: InferenceStatus): string {
  if (s.state === "unreachable") return `${s.label}: ${t("inference.status.unreachable")}`;
  if (s.state === "unauthorized") return `${s.label}: ${t("inference.status.unauthorized")}`;
  const state = t(s.state === "running" ? "inference.status.running" : "inference.status.idle");
  if (!s.gpu) return `${s.label}: ${t("inference.status.gpuNoInfo")}・${state}`;
  return `${s.label}: ${s.gpu.name.replace(/^NVIDIA /, "")}・${gib(s.gpu.memoryUsedMiB)} / ${gib(s.gpu.memoryTotalMiB)} GB・${state}`;
}
