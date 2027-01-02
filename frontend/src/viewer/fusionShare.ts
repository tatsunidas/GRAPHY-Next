/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 2D ビューアで重ねているシリーズの内容を、ほかの窓（MPR・Slicer）へ渡す（読むだけ・保存しない）。
 * 画素は渡さない。受け手はシリーズを自分で読み、ここで受け取った位置合わせ・色・濃さ・窓を当てる。
 */
import type { LutData } from "../api";
import type { RegistrationResult } from "./regResult";
import type { ManualAdjust } from "./regTransform";
import type { SuvCalibration } from "./suvStore";
import type { ToneRender } from "./toneCurve";
import type { FusionBlend } from "./fusionBlend";

export interface SharedFusion {
  fgStudyUid: string;
  fgSeriesUid: string;
  /** 前景の呼び名（説明かシリーズ番号）。 */
  label: string;
  /** 2D で選んでいるチャンネル・時相。 */
  c: number;
  t: number;
  lut: LutData | null;
  opacity: number;
  blend: FusionBlend;
  /** 2D が描くのに使っている窓（表示の単位。SUV なら SUV）。まだ描いていなければ null。 */
  window: { center: number; width: number } | null;
  tone: ToneRender | null;
  adjust: ManualAdjust;
  registration: RegistrationResult | null;
  /** SUV 校正（無ければ null）。受け手はモダリティ値に 1 回だけ掛ける。 */
  suv: SuvCalibration | null;
  /** 手入力の画素間隔（無ければ null）。 */
  spacing: { col?: number; row?: number } | null;
}

export interface FusionReply {
  windowId: string;
  signature: string;
  /** 最後に内容が変わった時刻（複数あれば新しいものを使う）。 */
  changedAt: number;
  /** 印が受け手の持つものと同じなら null。重ねていなければ signature は空。 */
  fusion: SharedFusion | null;
}

const CHANNEL = "graphy-fusion-bridge";
const selfId = `w-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`;

interface Source {
  bgSeriesUid: string;
  get: () => SharedFusion | null;
  signature: string;
  changedAt: number;
}
const sources = new Map<string, Source>();

type Request = { type: "request"; requestId: string; from: string; bgSeriesUids: string[]; have: Record<string, string> };
type Response = { type: "response"; requestId: string; reply: FusionReply };
type Message = Request | Response;

const sums = new WeakMap<object, number>();
function checksum(values: ArrayLike<number>): number {
  let s = sums.get(values as object);
  if (s === undefined) {
    s = values.length;
    for (let i = 0; i < values.length; i++) s = (Math.imul(s, 31) + Math.round(values[i] * 1000)) | 0;
    sums.set(values as object, s);
  }
  return s;
}

/** 内容の印。大きい配列（表・変位場）は足し合わせた値にする。 */
export function fusionSignature(f: SharedFusion): string {
  const { lut, registration, tone, ...rest } = f;
  return JSON.stringify([
    rest,
    lut ? [lut.name, checksum(lut.r), checksum(lut.g), checksum(lut.b)] : null,
    registration
      ? [registration.matrix, registration.center, registration.dvf
        ? [registration.dvf.dims, registration.dvf.origin, registration.dvf.spacing, checksum(registration.dvf.displacements)]
        : null]
      : null,
    tone ? (tone.kind === "voilut" ? [checksum(tone.lut.values), tone.lut.firstValueMapped, tone.scale] : tone.kind) : null,
  ]);
}

/** この窓で聞かれた背景に重ねている内容（無ければ null）。複数あれば最後に変わったもの。 */
export function localFusion(bgSeriesUids: readonly string[]): { fusion: SharedFusion; signature: string; changedAt: number } | null {
  let best: { fusion: SharedFusion; signature: string; changedAt: number } | null = null;
  for (const s of sources.values()) {
    if (!bgSeriesUids.includes(s.bgSeriesUid)) continue;
    const fusion = s.get();
    if (!fusion) continue;
    const signature = fusionSignature(fusion);
    if (signature !== s.signature) {
      s.signature = signature;
      s.changedAt = Date.now();
    }
    if (!best || s.changedAt > best.changedAt) best = { fusion, signature, changedAt: s.changedAt };
  }
  return best;
}

const pending = new Map<string, (r: FusionReply) => void>();
let channel: BroadcastChannel | null = null;

function ensureChannel(): BroadcastChannel | null {
  if (channel) return channel;
  if (typeof BroadcastChannel === "undefined") return null;
  channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = (ev: MessageEvent<Message>) => {
    const m = ev.data;
    if (m.type === "response") return pending.get(m.requestId)?.(m.reply);
    if (m.from === selfId) return;
    const found = localFusion(m.bgSeriesUids);
    // 重ねたことのある窓は「今は無い」も返す（外したことがすぐ伝わる）。
    if (!found && !(selfId in m.have)) return;
    channel!.postMessage({
      type: "response",
      requestId: m.requestId,
      reply: {
        windowId: selfId,
        signature: found?.signature ?? "",
        changedAt: found?.changedAt ?? 0,
        fusion: found && found.signature !== m.have[selfId] ? found.fusion : null,
      },
    } satisfies Response);
  };
  return channel;
}

/** 2D のタイルが、重ねている内容の取り出し口を登録する。戻り値で外す。 */
export function registerFusionShare(key: string, bgSeriesUid: string, get: () => SharedFusion | null): () => void {
  ensureChannel();
  sources.set(key, { bgSeriesUid, get, signature: "", changedAt: 0 });
  return () => {
    sources.delete(key);
  };
}

/** ほかの窓が重ねている内容を聞く。`have` は前に受け取った印（窓ごと）。 */
export function requestSharedFusion(bgSeriesUids: string[], have: Record<string, string>, timeoutMs = 500): Promise<FusionReply[]> {
  const ch = ensureChannel();
  if (!ch || !bgSeriesUids.length) return Promise.resolve([]);
  const requestId = `${selfId}-${Math.random().toString(36).slice(2)}`;
  const replies: FusionReply[] = [];
  return new Promise((resolve) => {
    pending.set(requestId, (r) => replies.push(r));
    ch.postMessage({ type: "request", requestId, from: selfId, bgSeriesUids, have } satisfies Request);
    setTimeout(() => {
      pending.delete(requestId);
      resolve(replies);
    }, timeoutMs);
  });
}
