import { describe, expect, it } from "vitest";
import type { MaskFrameSource, MaskFramesInput } from "./maskFrames";
import { planSegPhases, splitByPhase } from "./segPhasePlan";

const stacks = [0, 1, 2].map((t) => [0, 1].map((z) => `wadouri:/x/instances/t${t}z${z}/file`));
const frame = (sop: string | null, z: number, mask: string, time?: number): MaskFrameSource => ({
  referencedSopInstanceUid: sop,
  imagePositionPatient: [0, 0, z],
  mask,
  ...(time !== undefined ? { temporalPositionIndex: time } : {}),
});
const input = (frames: MaskFrameSource[]): MaskFramesInput => ({ rows: 1, columns: 1, segments: [{ number: 1, label: "a", color: null, frames }] });
const counts = (m: Map<number, MaskFramesInput>) => [...m].map(([t, p]) => [t, p.segments[0].frames.length]);

describe("splitByPhase（保存したマスク）", () => {
  it("参照元の画像がある時相に振り分ける。表示中の時相には寄せない", () => {
    expect(counts(splitByPhase(input([frame("t1z0", 0, "A"), frame("t1z1", 1, "B")]), stacks, 0))).toEqual([[1, 2]]);
  });
  it("どの時相にも無い面は fallback", () => {
    expect(counts(splitByPhase(input([frame("zz", 0, "A")]), stacks, 2))).toEqual([[2, 1]]);
  });
});

describe("planSegPhases（DICOM SEG）", () => {
  it("全時相が同じ形なら shared", () => {
    const p = planSegPhases(input([0, 1, 2].map((t) => frame(`t${t}z0`, 0, "A", t + 1))), stacks, 1);
    expect([p.mode, p.byPosition, counts(p.groups)]).toEqual(["shared", false, [[0, 1], [1, 1], [2, 1]]]);
  });
  it("時相で形が違えば each", () => {
    const p = planSegPhases(input([0, 1, 2].map((t) => frame(`t${t}z0`, 0, `m${t}`, t + 1))), stacks, 0);
    expect(p.mode).toBe("each");
  });
  it("一部の時相だけが同じ形なら each（全時相でないので共有にしない）", () => {
    expect(planSegPhases(input([frame("t0z0", 0, "A"), frame("t1z0", 0, "A")]), stacks, 0).mode).toBe("each");
  });
  it("番号があれば 1 時相でも each、番号が無ければ single（参照元の時相）", () => {
    expect(planSegPhases(input([frame("t2z0", 0, "A", 3)]), stacks, 0).mode).toBe("each");
    const p = planSegPhases(input([frame("t2z0", 0, "A")]), stacks, 0);
    expect([p.mode, counts(p.groups)]).toEqual(["single", [[2, 1]]]);
  });
  it("参照元が無く番号があれば番号の時相", () => {
    const p = planSegPhases(input([frame(null, 0, "A", 2)]), stacks, 0);
    expect([counts(p.groups), p.byPosition]).toEqual([[[1, 1]], false]);
  });
  it("位置の情報しか無ければ表示中の時相に載せて知らせる", () => {
    const p = planSegPhases(input([frame(null, 0, "A")]), stacks, 2);
    expect([p.mode, p.byPosition, counts(p.groups)]).toEqual(["single", true, [[2, 1]]]);
  });
  it("参照元が番号より優先する", () => {
    expect(counts(planSegPhases(input([frame("t2z0", 0, "A", 1)]), stacks, 0).groups)).toEqual([[2, 1]]);
  });
});
