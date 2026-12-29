import { describe, expect, it } from "vitest";
import libraryAngle from "../../node_modules/@cornerstonejs/tools/dist/esm/utilities/math/angle/angleBetweenLines.js";
import { angleBetweenDeg, cobbAngleDeg, installExactAngles } from "./angleExact";

/** 一直線の 3 点（中点が頂点）を決まった乱数で作る。 */
function collinear(n: number) {
  let seed = 7;
  const r = () => ((seed = (seed * 48271) % 2147483647) / 2147483647) * 400 - 200;
  return Array.from({ length: n }, () => {
    const b = [r(), r(), r()], d = [r() / 7, r() / 7, r() / 7], k = 1 + Math.abs(r() / 100);
    return [b.map((v, i) => v + d[i]), b, b.map((v, i) => v - d[i] * k)] as number[][];
  });
}

describe("一直線・平行の角度", () => {
  it("ライブラリが値を出せない一直線の 3 点でも 180° になる", () => {
    const lost = collinear(2000).filter(([a, b, c]) => Number.isNaN(libraryAngle([a, b] as never, [b, c] as never)));
    expect(lost.length).toBeGreaterThan(10); // 検査の入力が欠陥を踏んでいること
    for (const [a, b, c] of lost) expect(angleBetweenDeg(a, b, b, c)).toBeCloseTo(180, 5);
  });

  it("作り方の分かる角と一致する（2D・3D）", () => {
    for (const deg of [0.001, 30, 90, 135, 179.999]) {
      const t = (deg * Math.PI) / 180;
      expect(angleBetweenDeg([1, 0], [0, 0], [0, 0], [Math.cos(t), Math.sin(t)])).toBeCloseTo(deg, 9);
      expect(angleBetweenDeg([1, 0, 5], [0, 0, 5], [0, 0, 5], [Math.cos(t), 0, 5 + Math.sin(t)])).toBeCloseTo(deg, 9);
    }
  });

  it("長さ 0 の線は値を持たせない", () => {
    expect(angleBetweenDeg([1, 1], [1, 1], [1, 1], [2, 2])).toBeUndefined();
  });

  it("Cobb 角: 平行な 2 本は 0°、傾きの差が角になる", () => {
    expect(cobbAngleDeg([[0, 0, 0], [10, 3, 0], [0, 5, 0], [10, 8, 0]])).toBeCloseTo(0, 9);
    const t = (20 * Math.PI) / 180;
    expect(cobbAngleDeg([[0, 0], [10, 0], [0, 5], [10 * Math.cos(t), 5 + 10 * Math.sin(t)]])).toBeCloseTo(20, 9);
  });

  it("値の出る入力では、ライブラリと同じ数え方（どちら側の角か）になる", () => {
    let seed = 11;
    const r = () => ((seed = (seed * 48271) % 2147483647) / 2147483647) * 200 - 100;
    for (let n = 0; n < 500; n++) {
      const [a, b, c, d] = Array.from({ length: 4 }, () => [r(), r(), r()]);
      expect(angleBetweenDeg(a, b, c, d)).toBeCloseTo(libraryAngle([a, b] as never, [c, d] as never), 3);
    }
  });

  it("差し替えは元の計算の後に角だけを書き直し、2 回呼んでも重ならない", () => {
    let calls = 0;
    class Angle {
      _calculateCachedStats(a: { data: { cachedStats: Record<string, { angle: unknown }> } }) {
        calls++;
        a.data.cachedStats.t = { angle: "Incomplete Angle" };
        return a.data.cachedStats;
      }
    }
    class Cobb {}
    installExactAngles(Angle, Cobb);
    installExactAngles(Angle, Cobb);
    const ann = { data: { handles: { points: [[0, 0, 0], [1, 1, 1], [3, 3, 3]] }, cachedStats: {} as Record<string, { angle: unknown }> } };
    new Angle()._calculateCachedStats(ann);
    expect(calls).toBe(1);
    expect(ann.data.cachedStats.t.angle).toBeCloseTo(180, 5);
    // ちょうど 0° は、ライブラリがラベルを出す値（真になる値）にする
    ann.data.handles.points = [[1, 1, 1], [0, 0, 0], [2, 2, 2]];
    const tool = Object.assign(new Angle(), { configuration: { getTextLines: (): string[] => ["1e-9"] } });
    tool._calculateCachedStats(ann);
    const shown = tool.configuration.getTextLines as unknown as (data: unknown, targetId: string) => string[];
    expect(shown(ann.data, "t")).toEqual(["0.00 °"]);
    expect(ann.data.cachedStats.t.angle).toBeTruthy();
    expect(ann.data.cachedStats.t.angle).toBeCloseTo(0, 6);
  });
});
