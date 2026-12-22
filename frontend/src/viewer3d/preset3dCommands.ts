/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 外部（main の中継）からの 3D プリセット（色・不透明度・陰影）の一覧・適用。適用は表示だけで、保存した内容は変えない。
 * 名前・グループ名を外へ出すかは main 側（`mcpTools.js` の射影）が患者情報の設定で決める。
 */
import { fetchSettings } from "../settings/settingsApi";
import { presetsForModality } from "../viewer/transferFunction";
import type { Preset3d } from "./preset3d";
import { extractPresets3d } from "./preset3dStore";

export interface Preset3dCommandDeps {
  /** ボリュームが開いていないときは false。 */
  ready: boolean;
  mode: string;
  modality: string | null;
  /** 画面の選択欄で選ぶのと同じ処理。自作は preset を渡す。戻り値は値域への丸めの有無。 */
  select: (value: string, preset?: Preset3d) => boolean;
  load?: () => Promise<{ items: Preset3d[]; broken: unknown[] }>;
}

export async function executePreset3dCommand(
  deps: Preset3dCommandDeps,
  cmd: { kind: string; params?: unknown },
): Promise<{ ok: boolean; data?: Record<string, unknown>; error?: string }> {
  let store: { items: Preset3d[]; broken: unknown[] };
  try {
    store = await (deps.load ?? (async () => extractPresets3d(await fetchSettings())))();
  } catch {
    return { ok: false, error: "viewer-failed" };
  }
  const builtin: readonly string[] = presetsForModality(deps.modality);
  if (cmd.kind === "list3dPresets") {
    return {
      ok: true,
      data: {
        builtin: [...builtin],
        presets: store.items.map((p) => ({ id: p.id, name: p.name, groupName: p.group, modality: p.modality })),
        broken: store.broken.length,
      },
    };
  }
  if (cmd.kind !== "apply3dPreset") return { ok: false, error: "bad-command" };
  const p = (cmd.params ?? {}) as { id?: unknown; name?: unknown };
  const byId = typeof p.id === "string";
  if (byId === (typeof p.name === "string")) return { ok: false, error: "bad-param:id" };
  if (!deps.ready) return { ok: false, error: "no-volume" };
  if (deps.mode !== "VR") return { ok: false, error: "not-vr-mode" };
  if (byId && (p.id === "none" || builtin.includes(p.id as string))) {
    deps.select(p.id as string);
    return { ok: true, data: { applied: p.id, clamped: false } };
  }
  const hits = store.items.filter((x) => (byId ? x.id === p.id : x.name === (p.name as string).trim()));
  if (hits.length === 0) return { ok: false, error: "preset-not-found" };
  if (hits.length > 1) return { ok: false, error: "preset-ambiguous" };
  const clamped = deps.select(`user:${hits[0].id}`, hits[0]);
  return { ok: true, data: { applied: hits[0].id, clamped } };
}
