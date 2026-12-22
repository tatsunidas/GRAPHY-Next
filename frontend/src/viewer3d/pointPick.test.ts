import { describe, expect, it } from "vitest";
import { rayToPatient, rigidInverse, type Transform } from "./pointPick";

// z まわりに 90 度回して (10, -5, 2) ずらす
const forward: Transform = ([x, y, z]) => [-y + 10, x - 5, z + 2];

describe("pointPick", () => {
  it("回転後の座標を患者座標へ戻せる", () => {
    const p: [number, number, number] = [3, 7, -4];
    rigidInverse(forward)(forward(p)).forEach((v, i) => expect(v).toBeCloseTo(p[i], 9));
  });
  it("レイは始点と向きの両方を戻す", () => {
    const r = rayToPatient({ origin: forward([1, 2, 3]), dir: [-1, 0, 0] }, forward);
    expect(r.origin).toEqual([1, 2, 3]);
    expect(r.dir[0]).toBeCloseTo(0, 9);
    expect(r.dir[1]).toBeCloseTo(1, 9);
  });
});
