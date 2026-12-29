import { describe, expect, it } from "vitest";
import { applyChanges, changesFrom, type SliceVoxels } from "./maskEditRecord";

function slices(...data: number[][]) {
  const at = (z: number): SliceVoxels | undefined =>
    data[z] ? { getAtIndex: (i) => data[z][i], setAtIndex: (i, v) => void (data[z][i] = v) } : undefined;
  return { data, at };
}

describe("maskEditRecord", () => {
  it("変わった画素だけを控え、戻すと前の値、やり直すと後の値になる", () => {
    const m = slices([0, 1, 2, 0], [0, 0, 0, 0]);
    const priors = [
      { z: 0, i: 0, before: 0 },
      { z: 0, i: 1, before: 1 },
      { z: 1, i: 2, before: 0 },
    ];
    m.data[0][0] = 3;
    m.data[1][2] = 3; // (z0, i1) は書いたが値が変わらなかった
    const changes = changesFrom(priors, m.at);
    expect(changes.map((c) => [c.z, [...c.index]])).toEqual([[0, [0]], [1, [2]]]);
    expect(applyChanges(changes, "before", m.at)).toEqual([0, 1]);
    expect(m.data).toEqual([[0, 1, 2, 0], [0, 0, 0, 0]]);
    applyChanges(changes, "after", m.at);
    expect(m.data).toEqual([[3, 1, 2, 0], [0, 0, 3, 0]]);
  });

  it("書き戻し先が 1 枚でも無ければ、何も書かない", () => {
    const m = slices([1], [1]);
    const changes = changesFrom([{ z: 0, i: 0, before: 0 }, { z: 1, i: 0, before: 0 }], m.at);
    expect(() => applyChanges(changes, "before", (z) => (z === 0 ? m.at(0) : undefined))).toThrow();
    expect(m.data).toEqual([[1], [1]]);
  });
});
