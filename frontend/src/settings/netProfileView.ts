/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import type { NetProfile } from "../api";

/** backend の DicomNetProfile と同じ範囲。相手の機器に負荷をかけすぎない上限を置く。 */
export const NET_LIMITS = {
  connectTimeoutMs: { min: 1_000, max: 120_000 },
  responseTimeoutMs: { min: 1_000, max: 600_000 },
  maxPduLength: { min: 4_096, max: 1_048_576 },
  retries: { min: 0, max: 5 },
} as const;

export type NetField = keyof typeof NET_LIMITS;
export const NET_FIELDS: NetField[] = ["connectTimeoutMs", "responseTimeoutMs", "maxPduLength", "retries"];

/** 入力欄の文字列（空＝既定のまま）。 */
export type NetInput = Partial<Record<NetField, string>>;

export function inputOf(n: NetProfile | null | undefined): NetInput {
  const out: NetInput = {};
  for (const f of NET_FIELDS) {
    const v = n?.[f];
    if (v != null) out[f] = String(v);
  }
  return out;
}

/** 範囲外・整数でない項目。空は問題にしない（既定のまま）。 */
export function netProblems(input: NetInput): NetField[] {
  const bad: NetField[] = [];
  for (const f of NET_FIELDS) {
    const raw = (input[f] ?? "").trim();
    if (raw === "") continue;
    const n = Number(raw);
    const { min, max } = NET_LIMITS[f];
    if (!/^\d+$/.test(raw) || n < min || n > max) bad.push(f);
  }
  return bad;
}

/** 保存する値。何も指定が無ければ null（＝既定のまま。保存しない）。範囲外が残っているなら呼ばない。 */
export function profileOf(input: NetInput): NetProfile | null {
  const out: NetProfile = {};
  for (const f of NET_FIELDS) {
    const raw = (input[f] ?? "").trim();
    if (raw !== "") out[f] = Number(raw);
  }
  return Object.keys(out).length === 0 ? null : out;
}

export function isDefaultNet(n: NetProfile | null | undefined): boolean {
  return !n || NET_FIELDS.every((f) => n[f] == null);
}
