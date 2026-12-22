/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 外部（main の中継）からの「ROI の色で体積を塗る」の読み取り・切替。画面のチェック・［元のまま］［消す］と
 * 同じ store（scene3dStore）を使う。返すのは真偽値・固定の語・数だけ（ROI の名前は患者情報になりうるので返さない）。
 */
import type { LabelColoring, LabelColoringStatus, LabelOutside } from "./scene3dStore";

export interface LabelColoringDeps {
  get: () => LabelColoring;
  set: (patch: Partial<LabelColoring>) => void;
  status: () => LabelColoringStatus;
  /** 色を付けられる ROI（3D に取り込み済みの ROI）の件数。 */
  roiCount: () => number;
  /** シネマティックがオンで、モードが VR か（画面の「シネマティックモードで効きます」の条件）。 */
  effective: () => boolean;
}

export interface LabelColoringSnapshot {
  enabled: boolean;
  outside: LabelOutside;
  effective: boolean;
  state: LabelColoringStatus["state"];
  /** 状態が ok のときだけ。塗っている ROI の件数。 */
  labelCount?: number;
  /** 状態が ok のときだけ。ラベルのテクスチャのバイト数。 */
  textureBytes?: number;
}

export function labelColoringSnapshot(deps: LabelColoringDeps): LabelColoringSnapshot {
  const c = deps.get();
  const st = deps.status();
  return {
    enabled: c.enabled,
    outside: c.outside,
    effective: deps.effective(),
    state: st.state,
    ...(st.state === "ok" ? { labelCount: st.count, textureBytes: st.bytes } : {}),
  };
}

export function executeLabelColoringCommand(
  deps: LabelColoringDeps,
  cmd: { params?: unknown },
): { ok: boolean; data?: Record<string, unknown>; error?: string } {
  const p = (cmd.params ?? {}) as { enabled?: unknown; outside?: unknown };
  if (p.enabled !== undefined && typeof p.enabled !== "boolean") return { ok: false, error: "bad-param:enabled" };
  if (p.outside !== undefined && p.outside !== "keep" && p.outside !== "hide") return { ok: false, error: "bad-param:outside" };
  if (p.enabled === undefined && p.outside === undefined) return { ok: false, error: "bad-param:none" };
  if (p.enabled === true && deps.roiCount() === 0) return { ok: false, error: "no-rois" };
  const before = deps.get();
  deps.set({
    ...(p.enabled !== undefined ? { enabled: p.enabled } : {}),
    ...(p.outside !== undefined ? { outside: p.outside as LabelOutside } : {}),
  });
  const after = deps.get();
  return {
    ok: true,
    data: { enabled: after.enabled, outside: after.outside, effective: deps.effective(), previousEnabled: before.enabled, previousOutside: before.outside },
  };
}
