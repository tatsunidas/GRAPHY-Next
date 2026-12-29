/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 3D ポイント — 指した 1 点（患者座標 LPS・mm）を、同じ患者・同じ座標系の全 2D タイルへ示す。
 *
 * - 保持するのは**患者 LPS の 1 点だけ**（一時的な表示用。ROI ではなく、保存・Undo・統計には載らない）。
 * - 各タイルは**そのシリーズ自身の法線**へ点を射影して最近傍のスライスを求める。向きが違う組
 *   （軸位×冠状×矢状）でも成り立つ（{@link ./sliceSync} の座標同期は法線が平行な組だけ）。
 * - **Sync の ON/OFF に関係なく**全タイルに印を出す。スライスを動かすのは Sync ON のタイルだけ。
 * - 座標系（FrameOfReferenceUID）が違う、または不明のタイルには出さない（違う座標系で数値が一致しても
 *   別の場所を指す偽の一致になるため）。患者が違うタイルにも出さない。
 *
 * 画面（canvas）の座標はここに持ち込まない。画面への写像は各タイルの描画層（Viewer2D）が行う。
 * Cornerstone に依存しない純ロジックなので、そのまま単体テストできる。
 */
import type { SliceSyncState } from "./sliceSync";
import { mapPointBetween, subscribeRegistry, type RegSource } from "./crossPointRegistry";
import { refreshRegistryFor } from "./crossPointRegistrySource";
import { linkBetween, subscribePriorLinks } from "./priorLink";

/** 印が何に基づくか。manual は利用者が指した 2 点の平行移動。 */
export type CrossPointVia = RegSource | "manual";

export type Vec3 = readonly [number, number, number];

export interface CrossPoint {
  /** 患者座標 LPS（mm）。 */
  readonly p: Vec3;
  /** 点を指したタイルの FrameOfReferenceUID と患者の鍵。 */
  readonly forUid: string;
  readonly patientKey: string;
  /** 点を指したタイル。 */
  readonly sourceId: string;
  /** 点を指したシリーズ（分かるときだけ）。 */
  readonly studyUid?: string;
  readonly seriesUid?: string;
}

/** タイルの参加登録。Sync の ON/OFF に関係なく、空間スタックのタイルは全部参加する。 */
export interface CrossPointTile {
  id: string;
  /** 患者の鍵（{@link ./sliceSync} の group と同じ）。 */
  group: string;
  /** FrameOfReferenceUID。不明は空文字。 */
  forUid: string;
  getState: () => SliceSyncState;
  /** スライスを動かす（Sync ON のタイルでだけ呼ばれる）。 */
  applyIndex: (z: number) => void;
  /** 今、シリーズ Sync が ON か。 */
  syncOn: () => boolean;
  /** 位置合わせ（段 2）の記録・SRO を引くための識別子。無ければ座標系をまたぐ写像は使わない。 */
  studyUid?: string;
  seriesUid?: string;
}

export interface NearestSlice {
  /** 点に最も近いスライスの z。 */
  z: number;
  /** その面から点までの距離（mm、絶対値）。 */
  distMm: number;
  /** 範囲内か。端のスライスから隣までの間隔の半分を超えて外にあれば false。 */
  inRange: boolean;
}

/** 面と同一とみなす許容（mm）。スライスが 1 枚だけのシリーズで、隣が無く範囲を決められないときだけ使う。 */
const SINGLE_SLICE_EPS_MM = 1e-3;

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/**
 * 点 p に最も近いスライスを、そのシリーズ自身の法線で求める。
 * IPP が 1 つも無い・法線が無いなら null（幾何なし＝動画・投影像など）。
 *
 * 範囲の判定: 最近傍のスライスが両端のとき、点が端から隣までの間隔の半分より外ならば範囲外。
 * 間隔が不等でも、各スライスは自分の両隣までの間隔の半分を担当するとみなす。
 */
export function nearestSliceForPoint(st: SliceSyncState, p: Vec3): NearestSlice | null {
  const n = st.normal;
  if (!n) return null;
  const target = dot(p, n);
  const pos: (number | null)[] = st.ipps.map((q) => (q ? dot(q, n) : null));
  let best = -1;
  let bestD = Infinity;
  for (let z = 0; z < pos.length; z++) {
    const s = pos[z];
    if (s == null) continue;
    const d = Math.abs(s - target);
    if (d < bestD) {
      bestD = d;
      best = z;
    }
  }
  if (best < 0) return null;
  // 担当範囲 = 両隣（IPP のあるもの）までの間隔の半分のうち大きい方。端は片側だけ。
  const s0 = pos[best] as number;
  const gaps: number[] = [];
  for (const nz of [best - 1, best + 1]) {
    const s = pos[nz];
    if (s != null) gaps.push(Math.abs(s - s0));
  }
  const half = gaps.length > 0 ? Math.max(...gaps) / 2 : null;
  const inRange = half == null ? bestD <= SINGLE_SLICE_EPS_MM : bestD <= half + 1e-9;
  return { z: best, distMm: bestD, inRange };
}

/** 点 p を、いま表示中のスライスの面へ垂直に落とした点（自前の幾何で確定する。表示系の座標は使わない）。 */
export function projectOntoSlice(st: SliceSyncState, p: Vec3): Vec3 | null {
  const n = st.normal;
  const ipp = st.ipps[st.index] ?? null;
  if (!n || !ipp) return null;
  const off = dot(p, n) - dot(ipp, n);
  return [p[0] - off * n[0], p[1] - off * n[1], p[2] - off * n[2]];
}

/** 座標系をまたぐ印で、何に基づくか（位置合わせの記録 or SRO）。同じ座標系なら付かない。 */
export type TileStatus =
  | { kind: "none" } // 点が無い
  | { kind: "on"; via?: CrossPointVia } // 表示中のスライスが点を含む
  | { kind: "off"; distMm: number; via?: CrossPointVia } // 面外（表示中の面から点までの距離）
  | { kind: "out"; via?: CrossPointVia } // シリーズの範囲外
  // 別の患者／座標系が違い写せない。reason: none＝位置合わせが無い、stale＝記録が古い、noInverse＝非剛体の逆向き
  | { kind: "foreign"; samePatient: boolean; reason?: "none" | "stale" | "noInverse" }
  | { kind: "nogeom" }; // 幾何が無い（動画・投影像など）

const tiles = new Map<string, CrossPointTile>();
const viewportToTile = new Map<string, string>();
const listeners = new Set<() => void>();
let current: CrossPoint | null = null;

let refreshTimer: ReturnType<typeof setTimeout> | null = null;
/** タイルの並びが変わったら、位置合わせの表を作り直す（段 2）。識別子を持つタイルが 2 枚以上あるときだけ。 */
function scheduleRegistryRefresh(): void {
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    const list = [...tiles.values()].filter((t) => t.studyUid && t.seriesUid && t.forUid);
    if (list.length < 2) return;
    void refreshRegistryFor(
      list.map((t) => ({ studyUid: t.studyUid as string, seriesUid: t.seriesUid as string, group: t.group, forUid: t.forUid })),
    );
  }, 0);
}
// 表が更新されたら、印を描き直す。
subscribeRegistry(() => {
  if (current) notify();
});
subscribePriorLinks(() => {
  if (current) notify();
});

/** 位置合わせの記録を足した・消したあとに、表を作り直す。 */
export function refreshCrossPointRegistry(): void {
  scheduleRegistryRefresh();
}

function notify(): void {
  for (const l of [...listeners]) {
    try {
      l();
    } catch {
      /* リスナ例外は無視 */
    }
  }
}

export function registerCrossPointTile(t: CrossPointTile): () => void {
  tiles.set(t.id, t);
  scheduleRegistryRefresh();
  notify();
  return () => {
    // 別のタイルが同じ id で登録し直した後に、古い解除で消さない。
    if (tiles.get(t.id) === t) tiles.delete(t.id);
    if (current?.sourceId === t.id) current = null;
    scheduleRegistryRefresh();
    notify();
  };
}

/** Cornerstone のビューポート ID とタイルの結び付け（ツールはビューポート ID しか知らない）。 */
export function bindCrossPointViewport(viewportId: string, tileId: string): () => void {
  viewportToTile.set(viewportId, tileId);
  return () => {
    if (viewportToTile.get(viewportId) === tileId) viewportToTile.delete(viewportId);
  };
}

export function subscribeCrossPoint(l: () => void): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

/** 表示中スライスなどが変わったことを、各タイルの再描画のために知らせる。 */
export function bumpCrossPoint(): void {
  if (current) notify();
}

export function getCrossPoint(): CrossPoint | null {
  return current;
}

export function clearCrossPoint(): void {
  if (!current) return;
  current = null;
  notify();
}

/** このタイルで使う点（そのタイルの座標系の患者座標）。同じ座標系はそのまま、違えば位置合わせで写す。 */
type PointForTile =
  | { kind: "ok"; p: Vec3; via?: CrossPointVia }
  | { kind: "foreign"; samePatient: boolean; reason?: "none" | "stale" | "noInverse" };

function pointForTile(t: CrossPointTile, cp: CrossPoint): PointForTile {
  if (t.group !== cp.patientKey) return { kind: "foreign", samePatient: false };
  // 今回と前回の対応は、座標系の一致や保存した記録より先に使う。
  if (cp.seriesUid && t.seriesUid) {
    const linked = linkBetween(
      { studyUid: cp.studyUid ?? "", seriesUid: cp.seriesUid, forUid: cp.forUid },
      { studyUid: t.studyUid ?? "", seriesUid: t.seriesUid, forUid: t.forUid },
    );
    if (linked) {
      const q = linked.map([cp.p[0], cp.p[1], cp.p[2]]);
      return { kind: "ok", p: q, via: linked.link.kind === "manual" ? "manual" : "record" };
    }
  }
  if (t.forUid === cp.forUid) return { kind: "ok", p: cp.p };
  const r = mapPointBetween(cp.p, cp.forUid, t.forUid);
  if (!r.ok) return { kind: "foreign", samePatient: true, reason: r.reason };
  return { kind: "ok", p: r.p, via: r.source };
}

/**
 * ビューポート上で指した点（そのタイルの画像面上の世界座標）を確定し、他のタイルへ伝える。
 * 点はそのタイルの表示中のスライスの面へ落として（自前の幾何）確定する。
 * タイルが空間スタックでない・FoR が不明なら何もしない（false）。
 */
export function pickCrossPoint(viewportId: string, world: Vec3): boolean {
  const tileId = viewportToTile.get(viewportId);
  const src = tileId ? tiles.get(tileId) : undefined;
  if (!src || src.forUid === "") return false;
  let st: SliceSyncState;
  try {
    st = src.getState();
  } catch {
    return false;
  }
  const p = projectOntoSlice(st, world);
  if (!p) return false;
  current = { p, forUid: src.forUid, patientKey: src.group, sourceId: src.id, studyUid: src.studyUid, seriesUid: src.seriesUid };
  // スライスを動かす: 同じ患者・同じ座標系で、Sync ON のタイルだけ。範囲外は動かさない。
  for (const t of tiles.values()) {
    if (t.id === src.id || !t.syncOn()) continue;
    const pt = pointForTile(t, current);
    if (pt.kind !== "ok") continue;
    let ts: SliceSyncState;
    try {
      ts = t.getState();
    } catch {
      continue;
    }
    const r = nearestSliceForPoint(ts, pt.p);
    if (!r || !r.inRange || r.z === ts.index) continue;
    try {
      t.applyIndex(r.z);
    } catch {
      /* ビューポート破棄途中などは無視 */
    }
  }
  notify();
  return true;
}

/**
 * 患者座標の点へ移る（起点のタイルが無い版。3D ビューアや一覧から）。印は全タイルに出し、
 * スライスを動かすのは、その点のシリーズを出しているタイルと Sync ON のタイル。範囲外は動かさない。
 */
export function jumpToWorld(p: Vec3, forUid: string, patientKey: string, seriesUid: string): { moved: number; restore: () => void } {
  const undo: (() => void)[] = [];
  const result = () => ({
    moved: undo.length,
    restore: () => {
      for (const u of undo) {
        try {
          u();
        } catch {
          /* 閉じたタイルは戻せない */
        }
      }
      clearCrossPoint();
    },
  });
  if (!forUid || !patientKey) return result();
  current = { p, forUid, patientKey, sourceId: "", seriesUid };
  for (const t of tiles.values()) {
    if (!t.syncOn() && t.seriesUid !== seriesUid) continue;
    const pt = pointForTile(t, current);
    if (pt.kind !== "ok") continue;
    try {
      const st = t.getState();
      const r = nearestSliceForPoint(st, pt.p);
      if (r && r.inRange && r.z !== st.index) {
        const from = st.index;
        t.applyIndex(r.z);
        undo.push(() => t.applyIndex(from));
      }
    } catch {
      /* ビューポート破棄途中などは無視 */
    }
  }
  notify();
  return result();
}

/** そのシリーズのタイルが、スライス位置を読める状態か（開いた直後はまだ幾何が無い）。 */
export function isSeriesTileReady(seriesUid: string): boolean {
  return [...tiles.values()].some((t) => {
    if (t.seriesUid !== seriesUid) return false;
    const st = t.getState();
    return !!st.normal && !!st.ipps[st.index];
  });
}

/** このタイルの座標系での点（患者座標 mm）。写せない・点が無いなら null。印の画面位置はこれから求める。 */
export function crossPointForTile(tileId: string): Vec3 | null {
  const cp = current;
  const t = tiles.get(tileId);
  if (!cp || !t) return null;
  const pt = pointForTile(t, cp);
  return pt.kind === "ok" ? pt.p : null;
}

/** このタイルの印の状態。 */
export function tileStatusFor(tileId: string): TileStatus {
  const cp = current;
  if (!cp) return { kind: "none" };
  const t = tiles.get(tileId);
  if (!t) return { kind: "none" };
  const pt = pointForTile(t, cp);
  if (pt.kind !== "ok") return { kind: "foreign", samePatient: pt.samePatient, ...(pt.reason ? { reason: pt.reason } : {}) };
  const via = pt.via ? { via: pt.via } : {};
  let st: SliceSyncState;
  try {
    st = t.getState();
  } catch {
    return { kind: "nogeom" };
  }
  const r = nearestSliceForPoint(st, pt.p);
  if (!r) return { kind: "nogeom" };
  if (!r.inRange) return { kind: "out", ...via };
  if (r.z === st.index) return { kind: "on", ...via };
  const n = st.normal as Vec3;
  const here = st.ipps[st.index];
  if (!here) return { kind: "nogeom" };
  return { kind: "off", distMm: Math.abs(dot(here, n) - dot(pt.p, n)), ...via };
}

/** 診断用（自動検査が各タイルの幾何を読む）: 登録済みタイルの状態と、いまの点に対する判定。 */
export function debugCrossPointTiles(): {
  id: string;
  group: string;
  forUid: string;
  nZ: number;
  index: number;
  normal: Vec3 | null;
  firstIpp: Vec3 | null;
  lastIpp: Vec3 | null;
  nullIpps: number;
  nearest: NearestSlice | null;
  status: TileStatus;
}[] {
  return [...tiles.values()].map((t) => {
    const st = t.getState();
    const ipps = st.ipps.filter((q): q is Vec3 => q != null);
    return {
      id: t.id,
      group: t.group,
      forUid: t.forUid,
      nZ: st.nZ,
      index: st.index,
      normal: st.normal,
      firstIpp: ipps[0] ?? null,
      lastIpp: ipps[ipps.length - 1] ?? null,
      nullIpps: st.ipps.length - ipps.length,
      nearest: (() => {
        const q = crossPointForTile(t.id);
        return q ? nearestSliceForPoint(st, q) : null;
      })(),
      status: tileStatusFor(t.id),
    };
  });
}

/** テスト用: 登録簿と点を空にする。 */
export function resetCrossPointForTest(): void {
  tiles.clear();
  viewportToTile.clear();
  listeners.clear();
  current = null;
}
