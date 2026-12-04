/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 3D ポイント段 2 — 座標系（FrameOfReference）の組ごとの位置合わせ変換の表と、点の写像。
 *
 * - 変換は {@link WorldTransform}（fixed の患者座標 → moving の患者座標）。
 * - 順方向（fixed → moving）は常に写せる。逆方向（moving → fixed）は線形（行列）のときだけ
 *   逆行列で戻せる。**変位場（非剛体）には逆が無い**ので、その向きは理由つきで写せないと答える。
 * - 同じ組が複数あれば、位置合わせの記録を SRO より優先し、同じ種類では新しい方を採る
 *   （記録は手動調整が入っていて、利用者が最後に確定した状態に近いため）。
 * - 指紋の合わない記録（stale）は**使わない**。使わなかった組は理由 `stale` として残す。
 *
 * Cornerstone にも通信にも依存しない純ロジック。読み込み（通信）は `crossPointRegistrySource.ts`。
 */
import {
  applyTransform,
  mat4InvertAffine,
  type LinearTransform,
  type Vec3,
  type WorldTransform,
} from "./regTransform";

export type RegSource = "record" | "sro";

export interface RegEntry {
  /** fixed 側の FrameOfReferenceUID（変換の入力側）。 */
  readonly fixedFor: string;
  /** moving 側の FrameOfReferenceUID（変換の出力側）。 */
  readonly movingFor: string;
  /** fixed の患者座標 → moving の患者座標。 */
  readonly transform: WorldTransform;
  readonly source: RegSource;
  /** 新旧の比較用（ISO 8601 など、辞書順で時刻順になる文字列）。 */
  readonly stamp: string;
}

/** 使えなかった組（記録はあるが入力が変わっている）。 */
export interface StalePair {
  readonly fixedFor: string;
  readonly movingFor: string;
}

export type MapResult =
  | { readonly ok: true; readonly p: Vec3; readonly source: RegSource }
  | { readonly ok: false; readonly reason: "none" | "stale" | "noInverse" };

let entries: readonly RegEntry[] = [];
let stales: readonly StalePair[] = [];
const listeners = new Set<() => void>();

function rank(e: RegEntry): number {
  return e.source === "record" ? 1 : 0;
}

/** 同じ（fixedFor, movingFor）の組に残す 1 件を選ぶ: 記録＞SRO、同じ種類なら新しい方。 */
export function chooseEntries(all: readonly RegEntry[]): RegEntry[] {
  const best = new Map<string, RegEntry>();
  for (const e of all) {
    if (!e.fixedFor || !e.movingFor || e.fixedFor === e.movingFor) continue;
    const key = `${e.fixedFor}\u0000${e.movingFor}`;
    const cur = best.get(key);
    if (!cur || rank(e) > rank(cur) || (rank(e) === rank(cur) && e.stamp > cur.stamp)) best.set(key, e);
  }
  return [...best.values()];
}

export function replaceRegistry(next: readonly RegEntry[], nextStale: readonly StalePair[] = []): void {
  entries = chooseEntries(next);
  stales = nextStale.slice();
  for (const l of [...listeners]) {
    try {
      l();
    } catch {
      /* リスナ例外は無視 */
    }
  }
}

export function subscribeRegistry(l: () => void): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export function registryEntries(): readonly RegEntry[] {
  return entries;
}

/** 線形変換（行列）として逆が取れるか。取れれば逆行列（moving → fixed）。変位場を含むものは null。 */
export function inverseLinear(t: WorldTransform): LinearTransform | null {
  if (t.kind === "identity") return null; // 呼び出し側で恒等として扱う
  if (t.kind !== "linear") return null;
  const m = (t as LinearTransform).matrix;
  const inv = mat4InvertAffine(m);
  if (!inv) return null;
  return {
    kind: "linear",
    matrix: inv,
    dof: (t as LinearTransform).dof,
    center: (t as LinearTransform).center,
    mapPoint(x, y, z, out) {
      out[0] = inv[0] * x + inv[1] * y + inv[2] * z + inv[3];
      out[1] = inv[4] * x + inv[5] * y + inv[6] * z + inv[7];
      out[2] = inv[8] * x + inv[9] * y + inv[10] * z + inv[11];
    },
  };
}

/** 点 p（fromFor の患者座標）を toFor の患者座標へ写す。 */
export function mapPointBetween(pIn: readonly [number, number, number], fromFor: string, toFor: string): MapResult {
  const p: Vec3 = [pIn[0], pIn[1], pIn[2]];
  if (!fromFor || !toFor) return { ok: false, reason: "none" };
  const fwd = entries.find((e) => e.fixedFor === fromFor && e.movingFor === toFor);
  if (fwd) return { ok: true, p: applyTransform(fwd.transform, p), source: fwd.source };
  const rev = entries.find((e) => e.fixedFor === toFor && e.movingFor === fromFor);
  if (rev) {
    if (rev.transform.kind === "identity") return { ok: true, p: [p[0], p[1], p[2]], source: rev.source };
    const inv = inverseLinear(rev.transform);
    if (!inv) return { ok: false, reason: "noInverse" };
    return { ok: true, p: applyTransform(inv, p), source: rev.source };
  }
  const st = stales.some(
    (s) => (s.fixedFor === fromFor && s.movingFor === toFor) || (s.fixedFor === toFor && s.movingFor === fromFor),
  );
  return { ok: false, reason: st ? "stale" : "none" };
}

/** テスト用。 */
export function resetRegistryForTest(): void {
  entries = [];
  stales = [];
  listeners.clear();
}
