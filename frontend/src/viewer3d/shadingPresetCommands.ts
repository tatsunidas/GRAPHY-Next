/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 外部（main の中継）からの 3D の陰影（Cinematic）プリセットの一覧・適用。適用は表示だけで、保存済みプリセットは変えない。
 * 返すのは数値・真偽・利用者が付けた名前と固定の語だけ。
 */
import { clampPresetToRange, presetLook, type CinematicPreset } from "../viewer/cinematicPreset";
import { setCinematicLook } from "../viewer/cinematicLook";
import { loadCinematicPresets, emitShadingApplied } from "../viewer/cinematicPresetStore";
import type { VtkCinematicParams } from "../viewer/vtkVolumeView";

export interface ShadingView {
  setCinematic(p: VtkCinematicParams): void;
  getScalarRange(): [number, number];
}

export interface ShadingCommandDeps {
  view: ShadingView | null;
  load?: () => Promise<{ items: CinematicPreset[]; broken: unknown[]; defaultId?: string }>;
}

export interface ShadingCommand {
  kind: string;
  params?: unknown;
}

export async function executeShadingCommand(
  deps: ShadingCommandDeps,
  cmd: ShadingCommand,
): Promise<{ ok: boolean; data?: Record<string, unknown>; error?: string }> {
  const load = deps.load ?? loadCinematicPresets;
  let store: { items: CinematicPreset[]; broken: unknown[]; defaultId?: string };
  try {
    store = await load();
  } catch {
    return { ok: false, error: "viewer-failed" };
  }
  if (cmd.kind === "list3dShading") {
    return {
      ok: true,
      data: {
        presets: store.items.map((p) => ({ id: p.id, name: p.name, params: p.params, pathTrace: presetLook(p), isDefault: !!store.defaultId && p.id === store.defaultId })),
        broken: store.broken.length,
      },
    };
  }
  if (cmd.kind !== "apply3dShading") return { ok: false, error: "bad-command" };
  if (!deps.view) return { ok: false, error: "no-volume" };
  const p = (cmd.params ?? {}) as { id?: unknown; name?: unknown };
  const byId = typeof p.id === "string";
  const byName = typeof p.name === "string";
  if (byId === byName) return { ok: false, error: "bad-param:id" };
  const hits = store.items.filter((x) => (byId ? x.id === p.id : x.name === (p.name as string).trim()));
  if (hits.length === 0) return { ok: false, error: "preset-not-found" };
  if (hits.length > 1) return { ok: false, error: "preset-ambiguous" };
  const r = clampPresetToRange(hits[0].params, deps.view.getScalarRange());
  deps.view.setCinematic(r.params);
  const look = presetLook(hits[0]);
  setCinematicLook(look);
  emitShadingApplied({ id: hits[0].id, params: r.params, look, clamped: r.changed });
  return { ok: true, data: { applied: hits[0].id, clamped: r.changed } };
}
