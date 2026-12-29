/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 状態バーの推論サーバーの表示。登録が無い・Web 版では何も取りにいかない。
import { useEffect, useState } from "react";
import { desktop, type InferenceGpu } from "../desktopBridge";
import { httpSend } from "../http";

export interface InferenceStatus {
  id: string;
  label: string;
  kind: string;
  state: "idle" | "running" | "unreachable" | "unauthorized";
  gpu: InferenceGpu | null;
  checkedAt: string;
}

const INTERVAL_MS = 15_000;

export function useInferenceStatus(): InferenceStatus[] {
  const [list, setList] = useState<InferenceStatus[]>([]);
  useEffect(() => {
    const d = desktop();
    if (!d?.inferenceServersGet) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      try {
        const registered = (await d.inferenceServersGet!()).servers.length;
        const next = registered > 0 ? await httpSend<InferenceStatus[]>("/api/inference/status", "GET") : [];
        if (!stopped) setList(next);
      } catch {
        if (!stopped) setList([]);
      }
      if (!stopped) timer = setTimeout(() => void tick(), INTERVAL_MS);
    };
    void tick();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, []);
  return list;
}
