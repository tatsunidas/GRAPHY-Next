import { beforeEach, describe, expect, it } from "vitest";
import { clearUndo, record } from "./undoStore";
import { executeVolumeCutCommand } from "./volumeCutCommands";
import { VolumeCutController } from "./volumeCutController";
import type { VolumeGeom } from "../viewer/labelVolume";

// 2×3×4・間隔 (1,2,3) mm・原点 (10,20,30)。患者座標は i→L、j→P、k→S。
const geom: VolumeGeom = { dims: [2, 3, 4], spacing: [1, 2, 3], origin: [10, 20, 30], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };

function make() {
  const original = Float32Array.from({ length: 24 }, (_, i) => i + 1);
  let data = original.slice();
  const controller = new VolumeCutController({
    geom, voxelMm3: 6,
    getData: () => data as never, setData: (d) => (data = d as never),
    original: (i) => original[i], sourceArray: () => null, scale: () => 1, commit: () => undefined,
  });
  return { deps: { controller, geom, mode: "VR" }, removed: () => [...data].flatMap((v, i) => (v !== original[i] ? [i] : [])) };
}
const box = (a0: number, a1: number, b0: number, b1: number) => [[a0, b0], [a1, b0], [a1, b1], [a0, b1]];

describe("executeVolumeCutCommand", () => {
  beforeEach(() => clearUndo());

  it.each([
    // axis, 多角形（残り 2 軸の mm）, 消えるはずの条件
    ["SI", box(10.5, 11.5, 19, 21), (i: number, j: number) => i === 1 && j === 0],
    ["AP", box(9, 10.5, 35, 40), (i: number, _j: number, k: number) => i === 0 && k >= 2],
    ["LR", box(21, 25, 29, 31), (_i: number, j: number, k: number) => j >= 1 && k === 0],
  ] as const)("%s は残り 2 軸の mm で切る", async (axis, polygon, hit) => {
    const t = make();
    const r = await executeVolumeCutCommand(t.deps, { kind: "cut3d", params: { axis, polygon, mode: "inside" } });
    const expected: number[] = [];
    for (let k = 0; k < 4; k++) for (let j = 0; j < 3; j++) for (let i = 0; i < 2; i++) if (hit(i, j, k)) expected.push(i + 2 * (j + 3 * k));
    // 値が最小値と同じ 0 番は、書き換えても変わらないので差分に出ない。
    expect(t.removed()).toEqual(expected.filter((i) => i !== 0));
    expect(r).toMatchObject({ ok: true, data: { cuts: 1, removedVoxels: expected.length, removedNow: expected.length } });
  });

  it("getEndoState は内視鏡の姿勢を返し、内視鏡でないときは active: false", async () => {
    const t = make();
    expect(await executeVolumeCutCommand(t.deps, { kind: "getEndoState" })).toEqual({ ok: true, data: { active: false } });
    const pose = { position: [1.23456, 2, 3] as [number, number, number], forward: [1, 0, 0] as [number, number, number], up: [0, 0, 1] as [number, number, number], fovDeg: 60, arcMm: 4.5, lengthMm: 20 };
    const r = await executeVolumeCutCommand({ ...t.deps, endo: () => ({ pose, playing: false, sections: true }) }, { kind: "getEndoState" });
    expect(r).toEqual({ ok: true, data: { active: true, arcMm: 4.5, lengthMm: 20, position: [1.235, 2, 3], forward: [1, 0, 0], up: [0, 0, 1], fovDeg: 60, playing: false, mprPanel: true } });
  });

  it("setEndoView は位置 → 向きの順に当て、適用前後を返す。内視鏡でないときと不正な値は断る", async () => {
    const t = make();
    const calls: string[] = [];
    let arc = 2;
    let forward: [number, number, number] = [1, 0, 0];
    const control = {
      getPose: () => ({ position: [0, 0, 0] as [number, number, number], forward, up: [0, 0, 1] as [number, number, number], fovDeg: 60, arcMm: arc, lengthMm: 20 }),
      setArcMm: (v: number) => void (calls.push("arc"), (arc = v)),
      setLookDirection: (v: [number, number, number]) => void (calls.push("look"), (forward = v)),
    };
    const deps = { ...t.deps, endoControl: () => control };
    const run = (params: unknown, d: Parameters<typeof executeVolumeCutCommand>[0] = deps) => executeVolumeCutCommand(d, { kind: "setEndoView", params });
    expect(await run({ arcMm: 5, forward: [0, 1, 0] })).toEqual({ ok: true, data: { arcMm: 5, forward: [0, 1, 0], previousArcMm: 2, previousForward: [1, 0, 0] } });
    expect(calls).toEqual(["arc", "look"]);
    expect(await run({ arcMm: 1 }, t.deps)).toEqual({ ok: false, error: "no-endoscopy" });
    expect(await run({})).toEqual({ ok: false, error: "missing-param:arcMm" });
    expect(await run({ forward: [0, 0, 0] })).toEqual({ ok: false, error: "bad-param:forward" });
    expect(calls.length).toBe(2);
  });

  it("get3dState は時相があれば phase・phaseCount・phaseHeld を載せ、名前は includeLabels のときだけ載せる", async () => {
    const t = make();
    const deps = { ...t.deps, phase: () => ({ index: 1, count: 4, held: true, label: "YAMADA 動脈相" }) };
    const off = await executeVolumeCutCommand(deps, { kind: "get3dState" });
    expect(off.data).toMatchObject({ phase: 1, phaseCount: 4, phaseHeld: true });
    expect(off.data).not.toHaveProperty("phaseLabel");
    const on = await executeVolumeCutCommand(deps, { kind: "get3dState", includeLabels: true });
    expect(on.data).toMatchObject({ phaseLabel: "YAMADA 動脈相" });
    const none = await executeVolumeCutCommand({ ...t.deps, phase: () => null }, { kind: "get3dState", includeLabels: true });
    expect(none.data).not.toHaveProperty("phase");
  });

  it("get3dState は平滑化の σ と計算中かを載せる（平滑化の取得口が無いときは載せない）", async () => {
    const t = make();
    const none = await executeVolumeCutCommand(t.deps, { kind: "get3dState" });
    expect(none.data).not.toHaveProperty("smoothingSigmaMm");
    const r = await executeVolumeCutCommand({ ...t.deps, smoothing: () => ({ sigmaMm: 1.5, computing: true }) }, { kind: "get3dState" });
    expect(r.data).toMatchObject({ smoothingSigmaMm: 1.5, smoothingComputing: true });
  });

  it("状態は範囲と件数を返し、元に戻すは切り取りだけを戻す", async () => {
    const t = make();
    expect(await executeVolumeCutCommand(t.deps, { kind: "get3dState" })).toMatchObject({ ok: true, data: { boundsMm: [[10, 11], [20, 24], [30, 39]], mode: "VR", cuts: 0 } });
    expect(await executeVolumeCutCommand(t.deps, { kind: "undo3d" })).toEqual({ ok: false, error: "nothing-to-undo" });
    await executeVolumeCutCommand(t.deps, { kind: "cut3d", params: { axis: "SI", polygon: box(0, 99, 0, 99), mode: "inside" } });
    record({ label: "Delete mesh", undo: () => undefined, redo: () => undefined });
    expect(await executeVolumeCutCommand(t.deps, { kind: "undo3d" })).toEqual({ ok: false, error: "nothing-to-undo" });
    expect(await executeVolumeCutCommand(t.deps, { kind: "reset3d" })).toMatchObject({ ok: true, data: { cuts: 0, removedVoxels: 0 } });
    expect(await executeVolumeCutCommand(t.deps, { kind: "undo3d" })).toMatchObject({ ok: true, data: { cuts: 1, removedVoxels: 24 } });
  });

  it("不正な引数と、ボリュームが無いときは何もしない", async () => {
    const t = make();
    for (const params of [{ axis: "XY", polygon: box(0, 1, 0, 1), mode: "inside" }, { axis: "SI", polygon: [[0, 0], [1, 1]], mode: "inside" }, { axis: "SI", polygon: box(0, 1, 0, 1), mode: "all" }]) {
      expect((await executeVolumeCutCommand(t.deps, { kind: "cut3d", params })).ok).toBe(false);
    }
    expect(t.removed()).toEqual([]);
    expect(await executeVolumeCutCommand({ ...t.deps, controller: null }, { kind: "get3dState" })).toEqual({ ok: false, error: "no-volume" });
  });
});
