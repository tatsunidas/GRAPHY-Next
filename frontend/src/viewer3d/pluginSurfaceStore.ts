/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * プラグインが渡した「頂点ごとの値つきメッシュ」を、プラグインが動くウィンドウから 3D ウィンドウへ運ぶ、メモリ上のストア。
 *
 * <p>メッシュは数十万頂点（数 MB）になりうるので、ctx（localStorage）には載せない。
 * `xaVesselModelStore` と同じく `BroadcastChannel` で窓間を同期し、後から開いた窓は「request」で過去の分を受け取る。
 * 受け取った側が持つので、プラグインの窓を閉じても、常時開いているメイン窓が覚えている。
 * セッションだけの保持（保存しない）。
 */

export interface PluginSurfaceEntry {
  /** プラグインが付けた識別子。同じ key は置き換える。 */
  key: string;
  /** 3D 窓が開いているシリーズ。窓は自分のシリーズ向けのものだけ足す。 */
  seriesUid: string;
  /** x,y,z（LPS mm）の並び。 */
  points: Float32Array;
  /** 3 つ組の頂点番号。 */
  triangles: Uint32Array;
  /** 頂点ごとの値（NaN＝値なし）。"image" は表示中の画像の値を貼る。"none" は単色。 */
  values: Float32Array | "image" | "none";
  color?: [number, number, number];
  opacity?: number;
  /** プラグインが外した印（形は持たない）。窓は同じ key の自分の面を外す。 */
  removed?: boolean;
  range?: [number, number];
  label: string;
  unit: string;
  disclaimer?: string;
  /** プラグインの出自。host がマニフェストから入れる（プラグインの申告ではない）。 */
  producer: { id: string; name: string; version: string };
  /** 置き換えの新旧判定用（単調増加）。 */
  seq: number;
}

const MAX_ENTRIES = 6;
let entries: PluginSurfaceEntry[] = [];
const listeners = new Set<() => void>();

function notify(): void {
  for (const l of [...listeners]) l();
}

export function listPluginSurfaces(): readonly PluginSurfaceEntry[] {
  return entries;
}

export function subscribePluginSurfaces(fn: () => void): () => void {
  listeners.add(fn);
  ensureChannel();
  return () => void listeners.delete(fn);
}

/** 新しいものだけ取り込む。取り込んだら true（通知はするが、再送はしない＝ループを避ける）。 */
function merge(incoming: readonly PluginSurfaceEntry[]): boolean {
  let changed = false;
  let next = entries;
  for (const e of incoming) {
    const cur = next.find((x) => x.key === e.key && x.seriesUid === e.seriesUid);
    if (cur && cur.seq >= e.seq) continue;
    next = [...next.filter((x) => !(x.key === e.key && x.seriesUid === e.seriesUid)), e];
    changed = true;
  }
  if (!changed) return false;
  entries = next.slice(-MAX_ENTRIES);
  return true;
}

let lastSeq = 0;
export function nextPluginSurfaceSeq(now: number = Date.now()): number {
  lastSeq = Math.max(lastSeq + 1, now);
  return lastSeq;
}

/** 登録する（同じシリーズ・同じ key は置き換え）。他の窓へも送る。 */
export function putPluginSurface(entry: PluginSurfaceEntry): void {
  ensureChannel();
  if (merge([entry])) {
    post({ type: "put", entry });
    notify();
  }
}

/* ── ウィンドウ間の同期 ─────────────────────────────────────── */

const CHANNEL = "graphy-plugin-surfaces";
type Msg = { type: "put"; entry: PluginSurfaceEntry } | { type: "request" } | { type: "sync"; entries: PluginSurfaceEntry[] };

let channel: BroadcastChannel | null = null;

function post(msg: Msg): void {
  try {
    channel?.postMessage(msg);
  } catch {
    /* BroadcastChannel 非対応環境では単一ウィンドウとして動く */
  }
}

function ensureChannel(): void {
  if (channel || typeof BroadcastChannel === "undefined") return;
  try {
    channel = new BroadcastChannel(CHANNEL);
  } catch {
    channel = null;
    return;
  }
  // Node（vitest）では開いたチャンネルがプロセスを生かし続ける。
  (channel as unknown as { unref?: () => void }).unref?.();
  channel.onmessage = (e) => {
    const msg = e.data as Msg;
    if (msg.type === "put") {
      if (merge([msg.entry])) notify();
    } else if (msg.type === "sync") {
      if (merge(msg.entries)) notify();
    } else if (msg.type === "request" && entries.length > 0) {
      post({ type: "sync", entries });
    }
  };
  // 後から開いた窓（＝3D 窓）が過去の分を拾えるようにする。
  post({ type: "request" });
}

/** メイン窓から必ず呼ぶ（プラグインの窓が閉じても覚えている役）。 */
export function ensurePluginSurfaceChannel(): void {
  ensureChannel();
}

/** チャンネルから抜けて捨てる（テスト用）。 */
export function closePluginSurfaceChannel(): void {
  try {
    channel?.close();
  } catch {
    /* ignore */
  }
  channel = null;
  entries = [];
  notify();
}
