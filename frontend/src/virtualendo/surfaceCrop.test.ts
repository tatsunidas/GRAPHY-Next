import { describe, expect, it } from "vitest";
import type { ResliceVolume, Vec3 } from "../viewer/reslice";
import { boxAroundPath, boxKey, cropVolume } from "./surfaceCrop";

const c = Math.cos(Math.PI / 5);
const s = Math.sin(Math.PI / 5);
// 斜めの格子（面内で 36° 回す）。値は添字から一意に決まる
const vol: ResliceVolume = (() => {
  const dimensions: Vec3 = [80, 70, 60];
  const data = new Float32Array(80 * 70 * 60);
  for (let k = 0; k < 60; k++) for (let j = 0; j < 70; j++) for (let i = 0; i < 80; i++) data[i + 80 * (j + 70 * k)] = i + 100 * j + 10000 * k;
  return { data, dimensions, spacing: [0.8, 0.8, 2], origin: [-40, 15, -300], direction: [c, s, 0, -s, c, 0, 0, 0, 1] };
})();
const world = (i: number, j: number, k: number): Vec3 => [0, 1, 2].map((a) => vol.origin[a] + i * 0.8 * vol.direction[a] + j * 0.8 * vol.direction[3 + a] + k * 2 * vol.direction[6 + a]) as Vec3;

describe("表面表示の切り出し", () => {
  it("箱は、経路の点と余白（mm）を含み、16 画素の倍数へ外側に丸めてある。ボリュームの外へは出ない", () => {
    const path = [world(40, 30, 20), world(44, 36, 40)];
    const b = boxAroundPath(vol, path, 10)!;
    // 余白 10 mm → 面内 12.5 画素、スライス 5 枚
    expect(b.lo).toEqual([16, 16, 0]); // 40−12.5=27.5 → 16、30−12.5=17.5 → 16、20−5=15 → 0
    expect(b.hi).toEqual([64, 64, 48]); // 44+12.5=56.5 → 64、36+12.5=48.5 → 64、40+5=45 → 48
    // 点を少し動かしても、箱は同じ（作り直さない）
    expect(boxKey(boxAroundPath(vol, [world(40.5, 30.5, 20), world(44, 36, 40)], 10))).toBe(boxKey(b));
    // 端では切り詰める
    const edge = boxAroundPath(vol, [world(2, 2, 2), world(78, 68, 58)], 10)!;
    expect(edge.lo).toEqual([0, 0, 0]);
    expect(edge.hi).toEqual([79, 69, 59]);
    expect(boxAroundPath(vol, [], 10)).toBeNull();
    expect(boxAroundPath(vol, [world(-500, 0, 0)], 10)).toBeNull(); // ボリュームの外
  });

  it("切り出した画素は元と同じ値で、格子の患者座標（原点・向き）が元の画素の位置と一致する", () => {
    const b = boxAroundPath(vol, [world(40, 30, 20), world(44, 36, 40)], 10)!;
    const { data, geom } = cropVolume(vol, b);
    expect(geom.dims).toEqual([49, 49, 49]);
    expect(data.length).toBe(49 * 49 * 49);
    const at = (i: number, j: number, k: number) => data[i + 49 * (j + 49 * k)];
    expect(at(0, 0, 0)).toBe(16 + 100 * 16);
    expect(at(48, 48, 48)).toBe(64 + 100 * 64 + 10000 * 48);
    expect(at(5, 7, 9)).toBe(21 + 100 * 23 + 10000 * 9);
    // 切り出しの (i,j,k) の患者座標 = origin + D·(index×spacing)。direction は列が各軸
    const w = (i: number, j: number, k: number): Vec3 => {
      const v = [i * geom.spacing[0], j * geom.spacing[1], k * geom.spacing[2]];
      return [0, 1, 2].map((r) => geom.origin[r] + geom.direction[3 * r] * v[0] + geom.direction[3 * r + 1] * v[1] + geom.direction[3 * r + 2] * v[2]) as Vec3;
    };
    for (const [i, j, k] of [[0, 0, 0], [5, 7, 9], [48, 48, 48]] as const) {
      const e = world(16 + i, 16 + j, k);
      w(i, j, k).forEach((x, a) => expect(x).toBeCloseTo(e[a], 4)); // Float32 の原点ではないので厳密に近い
    }
  });
});
