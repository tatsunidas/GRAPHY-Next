import { describe, expect, it } from "vitest";
import { pickMipPoint, type MipPickRequest } from "./mipPick";
import type { Vec3 } from "./mprCrossPoint";

const base = (sample: (z: number) => number | null, over: Partial<MipPickRequest> = {}): MipPickRequest => ({
  ray: { origin: [1, 2, -100], dir: [0, 0, 2] },
  sample: (p: Vec3) => sample(p[2]),
  center: [0, 0, 0],
  radiusMm: 50,
  stepMm: 0.5,
  floor: 0,
  near: null,
  ...over,
});

describe("pickMipPoint", () => {
  it("1 点の最大", () => {
    const p = pickMipPoint(base((z) => 100 - Math.abs(z - 12)))!;
    expect(p[0]).toBe(1);
    expect(p[1]).toBe(2);
    expect(p[2]).toBeCloseTo(12, 6);
  });
  it("同じ値が続く区間は中央", () => {
    expect(pickMipPoint(base((z) => (z >= 10 && z <= 20 ? 100 : 1)))![2]).toBeCloseTo(15, 6);
  });
  it("区間が複数なら near に近いほう", () => {
    const two = (z: number) => (Math.abs(z + 20) <= 2 || Math.abs(z - 30) <= 2 ? 100 : 1);
    expect(pickMipPoint(base(two, { near: [0, 0, 25] }))![2]).toBeCloseTo(30, 6);
    expect(pickMipPoint(base(two, { near: [0, 0, -5] }))![2]).toBeCloseTo(-20, 6);
  });
  it("外・黒い所は null", () => {
    expect(pickMipPoint(base(() => null))).toBeNull();
    expect(pickMipPoint(base(() => -1000, { floor: -200 }))).toBeNull();
  });
});
