/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 表示中の画像を Secondary Capture として保存する要求（`POST /api/series/secondary-capture`）。
import { fetchStatus, type Instance } from "../api";
import { apiBase } from "../apiBase";
import { fetchAutoSendStatus } from "../settings/autoSendApi";
import type { KeyImageRef } from "../viewer/keyImageStore";

export const DEFAULT_SC_DESCRIPTION = "GRAPHY SC";

export interface ScreenCaptureMeta {
  studyInstanceUid: string;
  seriesInstanceUid: string;
  seriesDescription: string;
  derivationDescription: string;
  containsPatientText: boolean;
  /** [縦, 横] mm/画素。書いてよいと分かっているときだけ。 */
  pixelSpacing?: [number, number];
  sourceSopClassUid?: string;
  sourceSopInstanceUid?: string;
  sourceFrameNumber?: number;
}

export interface ScreenCaptureResult {
  seriesInstanceUid: string;
  sopInstanceUid: string;
  seriesNumber: number;
}

/**
 * 保存の指定を組み立てる。元画像の参照は、表示中の画像を特定でき（`ref`）、SOP Class が分かるときだけ付ける。
 * `containsPatientText` は四隅の文字を画像に入れたときだけ true（患者情報が画素に残る）。
 */
export function screenCaptureMeta(args: {
  studyInstanceUid: string;
  seriesInstanceUid: string;
  description: string;
  ref: Pick<KeyImageRef, "sopInstanceUid" | "seriesInstanceUid" | "frame0"> | null;
  instances: readonly Pick<Instance, "sopInstanceUid" | "sopClassUid">[];
  containsPatientText?: boolean;
  pixelSpacing?: [number, number] | null;
}): ScreenCaptureMeta {
  const meta: ScreenCaptureMeta = {
    studyInstanceUid: args.studyInstanceUid,
    seriesInstanceUid: args.seriesInstanceUid,
    seriesDescription: args.description.trim() || DEFAULT_SC_DESCRIPTION,
    derivationDescription: "Screen capture of the 2D view (GRAPHY-Next)",
    containsPatientText: args.containsPatientText ?? false,
  };
  if (args.pixelSpacing) meta.pixelSpacing = args.pixelSpacing;
  const ref = args.ref;
  if (!ref || ref.seriesInstanceUid !== args.seriesInstanceUid) return meta;
  const sopClass = args.instances.find((i) => i.sopInstanceUid === ref.sopInstanceUid)?.sopClassUid;
  if (!sopClass) return meta;
  meta.sourceSopClassUid = sopClass;
  meta.sourceSopInstanceUid = ref.sopInstanceUid;
  if (ref.frame0 != null) meta.sourceFrameNumber = ref.frame0 + 1;
  return meta;
}

/** `data:image/png;base64,…` を Blob にする（CSP に依存しないよう fetch は使わない）。 */
export function pngBlob(dataUrl: string): Blob {
  const bin = atob(dataUrl.slice(dataUrl.indexOf(",") + 1));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: "image/png" });
}

export async function postScreenCapture(meta: ScreenCaptureMeta, pngDataUrl: string): Promise<ScreenCaptureResult> {
  const form = new FormData();
  form.append("meta", new Blob([JSON.stringify(meta)], { type: "application/json" }), "meta.json");
  form.append("image", pngBlob(pngDataUrl), "view.png");
  const res = await fetch(`${apiBase()}/api/series/secondary-capture`, { method: "POST", body: form });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(body?.message || `HTTP ${res.status}`);
  }
  return res.json();
}

/** 保存した画像がどこへ行くか。`unknown` は設定を読めなかった（送られないとは言えない）。 */
export type ScreenCaptureDestination =
  | { kind: "local" }
  | { kind: "auto-send"; aeTitle: string }
  | { kind: "web" }
  | { kind: "unknown" };

export async function screenCaptureDestination(): Promise<ScreenCaptureDestination> {
  try {
    if ((await fetchStatus()).mode === "web") return { kind: "web" };
    const s = await fetchAutoSendStatus();
    return s.enabled ? { kind: "auto-send", aeTitle: s.aeTitle } : { kind: "local" };
  } catch {
    return { kind: "unknown" };
  }
}
