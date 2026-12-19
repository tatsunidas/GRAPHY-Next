import { describe, expect, it } from "vitest";
import { executeEndoCommand, isEndoCommand } from "./endoCommands";

type V3 = [number, number, number];

describe("endoCommands（外部からの仮想内視鏡の読み取りと操作）", () => {
  it("getEndoState は内視鏡の姿勢を返し、内視鏡でないときは active: false", () => {
    expect(executeEndoCommand({}, { kind: "getEndoState" })).toEqual({ ok: true, data: { active: false } });
    const pose = { position: [1.23456, 2, 3] as V3, forward: [1, 0, 0] as V3, up: [0, 0, 1] as V3, fovDeg: 60, arcMm: 4.5, lengthMm: 20 };
    const r = executeEndoCommand({ endo: () => ({ pose, playing: false, sections: true }) }, { kind: "getEndoState" });
    expect(r).toEqual({ ok: true, data: { active: true, arcMm: 4.5, lengthMm: 20, position: [1.235, 2, 3], forward: [1, 0, 0], up: [0, 0, 1], fovDeg: 60, playing: false, mprPanel: true } });
  });

  it("setEndoView は位置 → 向きの順に当て、適用前後を返す。内視鏡でないときと不正な値は断る", () => {
    const calls: string[] = [];
    let arc = 2;
    let forward: V3 = [1, 0, 0];
    const control = {
      getPose: () => ({ position: [0, 0, 0] as V3, forward, up: [0, 0, 1] as V3, fovDeg: 60, arcMm: arc, lengthMm: 20 }),
      setArcMm: (v: number) => void (calls.push("arc"), (arc = v)),
      setLookDirection: (v: V3) => void (calls.push("look"), (forward = v)),
    };
    const run = (params: unknown, withControl = true) => executeEndoCommand(withControl ? { endoControl: () => control } : {}, { kind: "setEndoView", params });
    expect(run({ arcMm: 5, forward: [0, 1, 0] })).toEqual({ ok: true, data: { arcMm: 5, forward: [0, 1, 0], previousArcMm: 2, previousForward: [1, 0, 0] } });
    expect(calls).toEqual(["arc", "look"]);
    expect(run({ arcMm: 1 }, false)).toEqual({ ok: false, error: "no-endoscopy" });
    expect(run({})).toEqual({ ok: false, error: "missing-param:arcMm" });
    expect(run({ arcMm: "x" })).toEqual({ ok: false, error: "bad-param:arcMm" });
    expect(run({ forward: [0, 0, 0] })).toEqual({ ok: false, error: "bad-param:forward" });
    expect(calls.length).toBe(2);
  });

  it("内視鏡の命令でなければ null（負例）", () => {
    expect(executeEndoCommand({}, { kind: "get3dState" })).toBeNull();
    expect(isEndoCommand("getEndoState") && isEndoCommand("setEndoView")).toBe(true);
    expect(isEndoCommand("cut3d")).toBe(false);
  });
});
