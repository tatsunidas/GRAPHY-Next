import { describe, expect, it } from "vitest";
import { invertMask, offsetInVoxels, shiftMask, subtractMasks } from "./maskOps";

const u = (...v: number[]) => Uint8Array.from(v);
const count = (a: Uint8Array) => a.reduce((n, v) => n + v, 0);

describe("maskOps", () => {
  const a = u(1, 1, 1, 0, 0, 0);
  const b = u(0, 1, 0, 1, 0, 0);
  it("差は順がある", () => {
    expect([...subtractMasks(a, b)]).toEqual([1, 0, 1, 0, 0, 0]);
    expect([...subtractMasks(b, a)]).toEqual([0, 0, 0, 1, 0, 0]);
  });
  it("反転は 2 回で元に戻る", () => {
    expect(count(invertMask(a))).toBe(a.length - count(a));
    expect([...invertMask(invertMask(a))]).toEqual([...a]);
  });
  it("移動は行や列をまたいで回り込まず、外へ出た数を返す", () => {
    const g = { cols: 3, rows: 2, depth: 2 };
    const src = new Uint8Array(12);
    src[2] = 1; // (x=2, y=0, z=0)
    expect(shiftMask(src, g, { dx: 1, dy: 0, dz: 0 })).toMatchObject({ lost: 1 });
    expect(count(shiftMask(src, g, { dx: 1, dy: 0, dz: 0 }).out)).toBe(0);
    const moved = shiftMask(src, g, { dx: -1, dy: 1, dz: 1 });
    expect(moved.lost).toBe(0);
    expect(moved.out[6 + 3 + 1]).toBe(1);
  });
  it("mm は各向きの間隔で画素数にする。間隔が無ければ画素数のまま", () => {
    expect(offsetInVoxels({ right: 7, down: -3.2, next: 5 }, { col: 0.7, row: 0.8, slice: 2.5 })).toEqual({ dx: 10, dy: -4, dz: 2 });
    expect(offsetInVoxels({ right: 3, down: 0, next: 1 }, { col: 0, row: 0, slice: 0 })).toEqual({ dx: 3, dy: 0, dz: 1 });
  });
});
