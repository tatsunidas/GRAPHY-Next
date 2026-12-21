/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * プラグインが渡した「線の束」（線維の追跡結果など）を、プラグインが動くウィンドウから 3D ウィンドウへ運ぶ、メモリ上のストア。
 *
 * <p>`pluginSurfaceStore` と同じ方式（`BroadcastChannel` で窓間を同期し、後から開いた窓は「request」で過去の分を受け取る）。
 * 点は数百万（数十 MB）になりうるので、持つ数を絞る。セッションだけの保持（保存しない）。
 */
export interface PluginLinesEntry {
  /** プラグインが付けた識別子。同じ key は置き換える。 */
  key: string;
  /** 3D 窓が開いているシリーズ。窓は自分のシリーズ向けのものだけ足す。 */
  seriesUid: string;
  /** x,y,z（LPS mm）の並び。 */
  points: Float32Array;
  /** 線 l の点は [offsets[l], offsets[l+1])。長さ = 本数 + 1。 */
  offsets: Uint32Array;
  /** 点ごとの RGB（0〜255）。長さ = 点数 × 3。 */
  colors: Uint8Array;
  /** 色の決め方（"direction" は本体が線の向きから計算した）。 */
  colorSource: "direction" | "plugin";
  /** 初めて足すときに 3D 窓を切り替える表示。 */
  view: "ortho" | "objects";
  label: string;
  disclaimer?: string;
  /** プラグインの出自。host がマニフェストから入れる（プラグインの申告ではない）。 */
  producer: { id: string; name: string; version: string };
  /** 置き換えの新旧判定用（単調増加）。 */
  seq: number;
}

const MAX_ENTRIES = 3;
let entries: PluginLinesEntry[] = [];
const listeners = new Set<() => void>();

function notify(): void {
  for (const l of [...listeners]) l();
}

export function listPluginLines(): readonly PluginLinesEntry[] {
  return entries;
}

export function subscribePluginLines(fn: () => void): () => void {
  listeners.add(fn);
  ensureChannel();
  return () => void listeners.delete(fn);
}

/** 新しいものだけ取り込む。取り込んだら true（通知はするが、再送はしない＝ループを避ける）。 */
function merge(incoming: readonly PluginLinesEntry[]): boolean {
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
export function nextPluginLinesSeq(now: number = Date.now()): number {
  lastSeq = Math.max(lastSeq + 1, now);
  return lastSeq;
}

/** 登録する（同じシリーズ・同じ key は置き換え）。他の窓へも送る。 */
export function putPluginLines(entry: PluginLinesEntry): void {
  ensureChannel();
  if (merge([entry])) {
    post({ type: "put", entry });
    notify();
  }
}

/* ── ウィンドウ間の同期 ─────────────────────────────────────── */

const CHANNEL = "graphy-plugin-lines";
type Msg = { type: "put"; entry: PluginLinesEntry } | { type: "request" } | { type: "sync"; entries: PluginLinesEntry[] };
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
export function ensurePluginLinesChannel(): void {
  ensureChannel();
}

/** チャンネルから抜けて捨てる（テスト用）。 */
export function closePluginLinesChannel(): void {
  try {
    channel?.close();
  } catch {
    /* ignore */
  }
  channel = null;
  entries = [];
  notify();
}
