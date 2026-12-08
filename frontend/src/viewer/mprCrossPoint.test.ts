import { describe, expect, it } from "vitest";
import { intersectThreePlanes, shiftToPoint } from "./mprCrossPoint";

const close = (a: number[] | null, b: number[]) => {
  expect(a).not.toBeNull();
  a!.forEach((v, i) => expect(v).toBeCloseTo(b[i], 6));
};

describe("intersectThreePlanes", () => {
  it("直交 3 面（焦点が面内でずれていても交点は同じ）", () => {
    close(
      intersectThreePlanes([
        { point: [100, 50, 7], normal: [0, 0, 1] },
        { point: [3, -20, 90], normal: [1, 0, 0] },
        { point: [-8, 4, 0], normal: [0, -2, 0] },
      ]),
      [3, 4, 7],
    );
  });

  it("斜めの面", () => {
    const p = [10, -5, 2.5];
    const normals = [[1, 1, 0], [0, 1, 1], [1, 0, 1]];
    close(intersectThreePlanes(normals.map((normal) => ({ point: p, normal }))), p);
  });

  it("平行な面があれば null", () => {
    expect(
      intersectThreePlanes([
        { point: [0, 0, 0], normal: [0, 0, 1] },
        { point: [0, 0, 5], normal: [0, 0, 1] },
        { point: [0, 0, 0], normal: [1, 0, 0] },
      ]),
    ).toBeNull();
  });

  it("面が 3 つでない・法線が 0 なら null", () => {
    expect(intersectThreePlanes([])).toBeNull();
    expect(intersectThreePlanes([0, 1, 2].map(() => ({ point: [0, 0, 0], normal: [0, 0, 0] })))).toBeNull();
  });
});

describe("shiftToPoint", () => {
  it("法線方向にだけ動かし、面内のずれ（パン）は保つ", () => {
    const r = shiftToPoint({ focalPoint: [5, 6, 7], position: [5, 6, 107], viewPlaneNormal: [0, 0, 2] }, [-30, 40, 22])!;
    expect(r.focalPoint).toEqual([5, 6, 22]);
    expect(r.position).toEqual([5, 6, 122]);
  });
  it("法線が 0 なら null", () => {
    expect(shiftToPoint({ focalPoint: [0, 0, 0], position: [0, 0, 1], viewPlaneNormal: [0, 0, 0] }, [1, 1, 1])).toBeNull();
  });
});
