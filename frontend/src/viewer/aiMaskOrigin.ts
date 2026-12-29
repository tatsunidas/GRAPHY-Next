/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 塗り ROI に持たせる「AI の計算で作った」という来歴（{@code custom} の {@code ai.*}）。 */

export interface AiMaskOrigin {
  type: "AUTOMATIC" | "SEMIAUTOMATIC";
  name: string;
  version: string;
  environment?: string;
}

const KEY = "ai.";

/** DICOM に書ける形（64 文字まで・`\` なし）。 */
const clean = (s: string, max: number) => s.replace(/\\/g, "/").trim().slice(0, max);

export function aiCustomOf(o: AiMaskOrigin): Record<string, string> {
  return {
    [`${KEY}type`]: o.type,
    [`${KEY}name`]: clean(o.name, 64) || "unknown",
    [`${KEY}version`]: clean(o.version, 64) || "unknown",
    ...(o.environment ? { [`${KEY}environment`]: clean(o.environment, 512) } : {}),
  };
}

/** 塗り ROI に持たせた来歴。AI で作ったものでなければ undefined。 */
export function aiOriginOfCustom(custom: Record<string, string> | undefined): AiMaskOrigin | undefined {
  const type = custom?.[`${KEY}type`];
  if (type !== "AUTOMATIC" && type !== "SEMIAUTOMATIC") return undefined;
  return {
    type,
    name: custom![`${KEY}name`] ?? "unknown",
    version: custom![`${KEY}version`] ?? "unknown",
    ...(custom![`${KEY}environment`] ? { environment: custom![`${KEY}environment`] } : {}),
  };
}
