/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 外部（main の中継）からの、仮想内視鏡の読み取りと操作（`getEndoState`・`setEndoView`）。
 * 内視鏡を持つ窓（Virtual endoscopy ウィンドウ・3D ビューア）が共用する。返すのは数値と固定の語だけ。
 */
import type { EndoController, EndoPose } from "./endoscopy";

export interface EndoCommandDeps {
  /** 内視鏡の姿勢と、断面を出しているか（get_endoscopy_state）。内視鏡でないときは null。 */
  endo?: () => { pose: EndoPose; playing: boolean; sections: boolean } | null;
  /** 内視鏡の位置と向きを変える口（set_endoscopy_view）。内視鏡でないときは null。 */
  endoControl?: () => Pick<EndoController, "getPose" | "setArcMm" | "setLookDirection"> | null;
}
export type EndoCommandResult = { ok: boolean; data?: Record<string, unknown>; error?: string };
export const isEndoCommand = (kind: string): boolean => kind === "getEndoState" || kind === "setEndoView";

const r = (v: number) => Math.round(v * 1000) / 1000;

/** 内視鏡の命令でなければ null。 */
export function executeEndoCommand(deps: EndoCommandDeps, cmd: { kind: string; params?: unknown }): EndoCommandResult | null {
  if (cmd.kind === "getEndoState") {
    const e = deps.endo?.() ?? null;
    if (!e) return { ok: true, data: { active: false } };
    return {
      ok: true,
      data: {
        active: true,
        arcMm: r(e.pose.arcMm),
        lengthMm: r(e.pose.lengthMm),
        position: e.pose.position.map(r),
        forward: e.pose.forward.map(r),
        up: e.pose.up.map(r),
        fovDeg: r(e.pose.fovDeg),
        playing: e.playing,
        mprPanel: e.sections,
      },
    };
  }
  if (cmd.kind === "setEndoView") {
    const c = deps.endoControl?.() ?? null;
    const before = c?.getPose();
    if (!c || !before) return { ok: false, error: "no-endoscopy" };
    const p = (cmd.params ?? {}) as { arcMm?: unknown; forward?: unknown };
    const arc = typeof p.arcMm === "number" && Number.isFinite(p.arcMm) ? p.arcMm : null;
    const fwd = Array.isArray(p.forward) && p.forward.length === 3 && p.forward.every((v) => Number.isFinite(v)) ? (p.forward as [number, number, number]) : null;
    if (p.arcMm !== undefined && arc === null) return { ok: false, error: "bad-param:arcMm" };
    if (p.forward !== undefined && (!fwd || Math.hypot(...fwd) < 1e-6)) return { ok: false, error: "bad-param:forward" };
    if (arc === null && !fwd) return { ok: false, error: "missing-param:arcMm" };
    // 位置を先に動かす（向きは、移った先の経路の枠に対して決まる）。
    if (arc !== null) c.setArcMm(arc);
    if (fwd) c.setLookDirection(fwd);
    const after = c.getPose()!;
    return { ok: true, data: { arcMm: r(after.arcMm), forward: after.forward.map(r), previousArcMm: r(before.arcMm), previousForward: before.forward.map(r) } };
  }
  return null;
}
