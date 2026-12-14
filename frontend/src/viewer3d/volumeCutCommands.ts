/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 外部（main の中継）からのボリュームの切り取り。画面の線ではなく、患者座標（LPS・mm）の多角形を
 * 軸の向きに奥まで抜く指定にする。窓の大きさやカメラに依存しない。返すのは数値と固定の語だけ。
 */
import type { EndoController, EndoPose } from "../viewer/endoscopy";
import { voxelToWorld, type VolumeGeom } from "../viewer/labelVolume";
import type { CutMode, ScreenMap } from "./volumeCut";
import type { VolumeCutController } from "./volumeCutController";

export type CutAxis = "LR" | "AP" | "SI";
/** 抜く向き → 多角形の 2 軸（LPS の添字）。LR は (P, S)、AP は (L, S)、SI は (L, P)。 */
const PLANE: Record<CutAxis, [number, number]> = { LR: [1, 2], AP: [0, 2], SI: [0, 1] };

/** ボクセル添字 → 抜く向きに垂直な面の座標（mm）。 */
export function planeMap(geom: VolumeGeom, axis: CutAxis): ScreenMap {
  const o = voxelToWorld(geom, 0, 0, 0);
  const basis = [voxelToWorld(geom, 1, 0, 0), voxelToWorld(geom, 0, 1, 0), voxelToWorld(geom, 0, 0, 1)];
  const row = (a: number) => [...basis.map((b) => b[a] - o[a]), o[a]];
  return { x: row(PLANE[axis][0]), y: row(PLANE[axis][1]), w: [0, 0, 0, 1] };
}

/** ボクセル中心の患者座標の範囲 [[L 最小, 最大], [P …], [S …]]。 */
function boundsMm(geom: VolumeGeom): number[][] {
  const [nx, ny, nz] = geom.dims;
  const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((c) => voxelToWorld(geom, c & 1 ? nx - 1 : 0, c & 2 ? ny - 1 : 0, c & 4 ? nz - 1 : 0));
  return [0, 1, 2].map((a) => [Math.min(...corners.map((p) => p[a])), Math.max(...corners.map((p) => p[a]))].map((v) => Math.round(v * 100) / 100));
}

export interface VolumeCutCommandDeps {
  controller: VolumeCutController | null;
  geom: VolumeGeom | null;
  mode: string;
  /** 平滑化の状態（get_3d_state に載せる）。 */
  smoothing?: () => { sigmaMm: number; computing: boolean } | null;
  /** 時相の切替の状態（get_3d_state に載せる）。時相が無い（1 時相・使えない）ときは null。 */
  phase?: () => { index: number; count: number; held: boolean; label?: string } | null;
  /** 内視鏡の姿勢と、断面の欄を出しているか（get_endoscopy_state）。内視鏡でないときは null。 */
  endo?: () => { pose: EndoPose; playing: boolean; sections: boolean } | null;
  /** 内視鏡の位置と向きを変える口（set_endoscopy_view）。内視鏡でないときは null。 */
  endoControl?: () => Pick<EndoController, "getPose" | "setArcMm" | "setLookDirection"> | null;
}

export interface VolumeCutCommand {
  kind: string;
  params?: unknown;
  /** 患者情報を返す設定のとき。時相の名前（シリーズ名など）はこのときだけ返す。 */
  includeLabels?: boolean;
}

function state(c: VolumeCutController, extra: Record<string, unknown> = {}) {
  const s = c.getState();
  return { cuts: s.cuts, removedVoxels: s.voxels, removedMl: Math.round(s.volumeMl * 1000) / 1000, ...extra };
}

export async function executeVolumeCutCommand(
  deps: VolumeCutCommandDeps,
  cmd: VolumeCutCommand,
): Promise<{ ok: boolean; data?: Record<string, unknown>; error?: string }> {
  const { controller, geom } = deps;
  if (!controller || !geom) return { ok: false, error: "no-volume" };
  if (cmd.kind === "get3dState") {
    const sm = deps.smoothing?.() ?? null;
    const ph = deps.phase?.() ?? null;
    return {
      ok: true,
      data: state(controller, {
        mode: deps.mode,
        boundsMm: boundsMm(geom),
        busy: controller.getState().progress !== null,
        ...(sm ? { smoothingSigmaMm: sm.sigmaMm, smoothingComputing: sm.computing } : {}),
        ...(ph ? { phase: ph.index, phaseCount: ph.count, phaseHeld: ph.held, ...(cmd.includeLabels === true && ph.label ? { phaseLabel: ph.label } : {}) } : {}),
      }),
    };
  }
  if (cmd.kind === "getEndoState") {
    const e = deps.endo?.() ?? null;
    if (!e) return { ok: true, data: { active: false } };
    const r = (v: number) => Math.round(v * 1000) / 1000;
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
    const r = (v: number) => Math.round(v * 1000) / 1000;
    return { ok: true, data: { arcMm: r(after.arcMm), forward: after.forward.map(r), previousArcMm: r(before.arcMm), previousForward: before.forward.map(r) } };
  }
  if (controller.getState().progress !== null) return { ok: false, error: "busy" };
  if (cmd.kind === "undo3d") return controller.undoLast() ? { ok: true, data: state(controller) } : { ok: false, error: "nothing-to-undo" };
  if (cmd.kind === "reset3d") {
    controller.reset();
    return { ok: true, data: state(controller) };
  }
  if (cmd.kind !== "cut3d") return { ok: false, error: "bad-command" };
  const p = (cmd.params ?? {}) as { axis?: unknown; polygon?: unknown; mode?: unknown };
  if (p.axis !== "LR" && p.axis !== "AP" && p.axis !== "SI") return { ok: false, error: "bad-param:axis" };
  if (p.mode !== "inside" && p.mode !== "outside") return { ok: false, error: "bad-param:mode" };
  const poly = p.polygon;
  if (!Array.isArray(poly) || poly.length < 3 || poly.length > 200 || !poly.every((q) => Array.isArray(q) && q.length === 2 && q.every((v) => Number.isFinite(v)))) {
    return { ok: false, error: "bad-param:polygon" };
  }
  const n = await controller.cut(planeMap(geom, p.axis), poly as [number, number][], p.mode as CutMode);
  return n === null ? { ok: false, error: "busy" } : { ok: true, data: state(controller, { removedNow: n }) };
}
