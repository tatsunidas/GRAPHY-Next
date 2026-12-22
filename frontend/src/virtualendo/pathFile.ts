/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 経路の一式の、保存とファイルの形（スキーマの正本）。座標は患者座標（LPS mm）の制御点。
 * 経路は「そのシリーズの画像の上で引いた線」なので、別のシリーズ・別の座標系（FrameOfReferenceUID）のものは読み込まない。
 */
import type { Vec3 } from "../viewer/reslice";
import type { PathSeed } from "./pathStore";

export const PATH_DOC_KIND = "graphy-virtual-endo-paths";
export const PATH_DOC_SCHEMA = 1;

export interface PathDocTarget {
  seriesUid: string;
  /** 分からなければ null（照合しない）。 */
  frameOfReferenceUid: string | null;
}
export interface PathDoc extends PathDocTarget {
  kind: typeof PATH_DOC_KIND;
  schema: number;
  updatedAt: string;
  paths: PathSeed[];
}

export function buildPathDoc(paths: PathSeed[], target: PathDocTarget, now: Date = new Date()): PathDoc {
  return { kind: PATH_DOC_KIND, schema: PATH_DOC_SCHEMA, seriesUid: target.seriesUid, frameOfReferenceUid: target.frameOfReferenceUid, updatedAt: now.toISOString(), paths };
}

export type ParseFailure = "broken" | "kind" | "schema";
const isPoint = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((c) => typeof c === "number" && Number.isFinite(c));

/** 文字列を経路の一式として読む。形が違えば理由を返す（部分的には読まない）。 */
export function parsePathDoc(text: string): { ok: true; doc: PathDoc } | { ok: false; reason: ParseFailure } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, reason: "broken" };
  }
  if (!raw || typeof raw !== "object") return { ok: false, reason: "broken" };
  const o = raw as Record<string, unknown>;
  if (o.kind !== PATH_DOC_KIND) return { ok: false, reason: "kind" };
  if (o.schema !== PATH_DOC_SCHEMA) return { ok: false, reason: "schema" };
  if (typeof o.seriesUid !== "string" || !Array.isArray(o.paths)) return { ok: false, reason: "broken" };
  const paths: PathSeed[] = [];
  for (const item of o.paths) {
    const p = item as Record<string, unknown> | null;
    if (!p || !Array.isArray(p.points) || !p.points.every(isPoint)) return { ok: false, reason: "broken" };
    if (typeof p.color !== "string" || !/^#[0-9a-f]{6}$/i.test(p.color)) return { ok: false, reason: "broken" };
    paths.push({
      name: typeof p.name === "string" ? p.name.slice(0, 40) : "",
      color: p.color,
      visible: p.visible !== false,
      points: (p.points as Vec3[]).map((q) => [q[0], q[1], q[2]] as Vec3),
    });
  }
  return {
    ok: true,
    doc: {
      kind: PATH_DOC_KIND,
      schema: PATH_DOC_SCHEMA,
      seriesUid: o.seriesUid,
      frameOfReferenceUid: typeof o.frameOfReferenceUid === "string" && o.frameOfReferenceUid ? o.frameOfReferenceUid : null,
      updatedAt: typeof o.updatedAt === "string" ? o.updatedAt : "",
      paths,
    },
  };
}

/** このシリーズへ読み込めない理由（読み込めるなら null）。座標系は、両方で分かっているときだけ照合する。 */
export function refuseReason(doc: PathDocTarget, target: PathDocTarget): "series" | "frame" | null {
  if (doc.seriesUid !== target.seriesUid) return "series";
  if (doc.frameOfReferenceUid && target.frameOfReferenceUid && doc.frameOfReferenceUid !== target.frameOfReferenceUid) return "frame";
  return null;
}
