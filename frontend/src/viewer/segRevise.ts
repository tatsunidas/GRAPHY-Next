/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 「修正して採用」の窓と 2D ビューアの窓の間の受け渡し。依頼は localStorage（開いている窓にも、これから開く窓にも
 * 届く）、結果は BroadcastChannel。
 */

export const SEG_REVISE_KEY = "graphy-seg-revise";
const CHANNEL = "graphy-seg-revise";

export interface SegReviseRequest {
  id: string;
  ts: number;
  studyUid: string;
  /** AI の結果の元の画像のシリーズ。 */
  sourceSeriesUid: string;
  /** AI の結果の SEG のシリーズ（読むだけ）。 */
  segSeriesUid: string;
  patientId: string;
  model: { name: string; version: string };
}

export interface SegReviseSaved {
  id: string;
  revisedSeriesUid: string;
}

export function requestSegRevise(req: SegReviseRequest): void {
  localStorage.setItem(SEG_REVISE_KEY, JSON.stringify(req));
}

/** 依頼を 1 回だけ受け取る（受け取ったら消す）。古いもの・壊れたものは捨てる。 */
export function takeSegRevise(now = Date.now()): SegReviseRequest | null {
  const raw = localStorage.getItem(SEG_REVISE_KEY);
  if (!raw) return null;
  localStorage.removeItem(SEG_REVISE_KEY);
  try {
    const r = JSON.parse(raw) as SegReviseRequest;
    return r.id && r.studyUid && r.sourceSeriesUid && r.segSeriesUid && now - r.ts < 10 * 60_000 ? r : null;
  } catch {
    return null;
  }
}

export function announceSegReviseSaved(m: SegReviseSaved): void {
  if (typeof BroadcastChannel === "undefined") return;
  const bc = new BroadcastChannel(CHANNEL);
  bc.postMessage(m);
  bc.close();
}

export function onSegReviseSaved(handler: (m: SegReviseSaved) => void): () => void {
  if (typeof BroadcastChannel === "undefined") return () => {};
  const bc = new BroadcastChannel(CHANNEL);
  bc.onmessage = (e: MessageEvent<SegReviseSaved>) => handler(e.data);
  return () => bc.close();
}
