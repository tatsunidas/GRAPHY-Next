/*
 * 期待値は距離変換を使わない総当たり（全点どうしの距離を直接比べる）で作る。
 */
import { describe, expect, it } from "vitest";
import { morph3dProblem, morphology, type MorphDim, type MorphInput, type MorphOp } from "./morphology";
import { sliceGeometry } from "./sliceGeometry";

const COL = 0.7, ROW = 0.8;

function volume(cols: number, rows: number, z: number[], on: (x: number, y: number, k: number) => boolean): MorphInput {
  const fg = new Uint8Array(cols * rows * z.length);
  for (let k = 0; k < z.length; k++)
    for (let y = 0; y < rows; y++)
      for (let x = 0; x < cols; x++) if (on(x, y, k)) fg[(k * rows + y) * cols + x] = 1;
  return { fg, cols, rows, depth: z.length, colSpacing: COL, rowSpacing: ROW, zPositions: z };
}

const MARGIN = 8;

/** 総当たりの膨張・収縮。画像の外（余白 MARGIN 点ぶん）は背景。 */
function brute(src: MorphInput, op: Exclude<MorphOp, "hull">, dim: MorphDim, r: number): Uint8Array {
  const { cols, rows, depth } = src;
  const z = src.zPositions as number[];
  const sorted = [...z].sort((a, b) => a - b);
  const first = sorted[1] - sorted[0], last = sorted[depth - 1] - sorted[depth - 2];
  const zs = dim === "2d" ? [0] : [
    ...Array.from({ length: MARGIN }, (_, i) => sorted[0] - (MARGIN - i) * first),
    ...sorted,
    ...Array.from({ length: MARGIN }, (_, i) => sorted[depth - 1] + (i + 1) * last),
  ];
  const pts: [number, number, number, number][] = []; // x(mm), y(mm), z(mm), 元の添字（外は -1）
  const cells = (k0: number | null) => {
    pts.length = 0;
    for (const zz of k0 === null ? zs : [0]) {
      const k = k0 === null ? z.indexOf(zz) : k0;
      for (let y = -MARGIN; y < rows + MARGIN; y++)
        for (let x = -MARGIN; x < cols + MARGIN; x++) {
          const inside = k >= 0 && x >= 0 && x < cols && y >= 0 && y < rows;
          pts.push([x * COL, y * ROW, zz, inside ? (k * rows + y) * cols + x : -1]);
        }
    }
  };
  const step = (set: boolean[], kind: "dilate" | "erode") => {
    const seeds = pts.filter((_, i) => set[i] === (kind === "dilate"));
    return pts.map((p) => {
      const near = seeds.some((q) => (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2 <= r * r + 1e-9);
      return kind === "dilate" ? near : !near;
    });
  };
  const out = new Uint8Array(src.fg.length);
  for (const k0 of dim === "2d" ? z.map((_, i) => i) : [null]) {
    cells(k0);
    let set = pts.map((p) => p[3] >= 0 && src.fg[p[3]] > 0);
    const seq = { dilate: ["dilate"], erode: ["erode"], open: ["erode", "dilate"], close: ["dilate", "erode"], fill: [] }[op];
    for (const s of seq) set = step(set, s as "dilate" | "erode");
    pts.forEach((p, i) => { if (p[3] >= 0 && set[i]) out[p[3]] = 1; });
  }
  return out;
}

const count = (a: Uint8Array) => a.reduce((n, v) => n + v, 0);
const subset = (a: Uint8Array, b: Uint8Array) => a.every((v, i) => !v || b[i] > 0);

const Z = [0, 2.5, 5, 7.5, 10];
const shapes: [string, MorphInput][] = [
  ["point", volume(9, 9, Z, (x, y, k) => x === 4 && y === 4 && k === 2)],
  ["box at the image edge", volume(9, 9, Z, (x, y, k) => x < 5 && y < 6 && k < 3)],
  ["ball", volume(11, 11, Z, (x, y, k) => ((x - 5) * COL) ** 2 + ((y - 5) * ROW) ** 2 + (Z[k] - 5) ** 2 <= 9)],
  ["uneven slices", volume(8, 8, [0, 1, 4.5, 5.5, 9], (x, y, k) => x >= 2 && x < 6 && y >= 2 && y < 6 && (k === 1 || k === 2))],
  ["slices stored in reverse", volume(8, 8, [9, 5.5, 4.5, 1, 0], (x, y, k) => x === 3 && y === 3 && k === 3)],
];

describe("morphology vs brute force", () => {
  for (const [name, src] of shapes) {
    for (const dim of ["2d", "3d"] as const) {
      for (const op of ["dilate", "erode", "open", "close"] as const) {
        for (const r of [0.8, 1.6, 2.6]) {
          it(`${name} ${dim} ${op} r=${r}`, () => {
            expect(Array.from(morphology(src, op, dim, r))).toEqual(Array.from(brute(src, op, dim, r)));
          });
        }
      }
    }
  }
});

describe("properties", () => {
  it("anisotropic spacing: reach is the same length in every direction", () => {
    const src = volume(21, 21, Z, (x, y, k) => x === 10 && y === 10 && k === 2);
    const out = morphology(src, "dilate", "3d", 3);
    const at = (x: number, y: number, k: number) => out[(k * 21 + y) * 21 + x];
    expect([at(14, 10, 2), at(15, 10, 2)]).toEqual([1, 0]); // 4×0.7=2.8 ≤ 3 < 3.5
    expect([at(10, 13, 2), at(10, 14, 2)]).toEqual([1, 0]); // 3×0.8=2.4 ≤ 3 < 3.2
    expect([at(10, 10, 3), at(10, 10, 4)]).toEqual([1, 0]); // 2.5 ≤ 3 < 5
  });

  it("close contains the source and open is contained in it, also at the borders", () => {
    for (const [, src] of shapes) {
      for (const r of [1, 3]) {
        expect(subset(src.fg, morphology(src, "close", "3d", r))).toBe(true);
        expect(subset(morphology(src, "open", "3d", r), src.fg)).toBe(true);
      }
    }
  });

  it("open removes a thin spur and an isolated point; close bridges a narrow gap", () => {
    const spur = volume(30, 15, [0], (x, y) => (x >= 2 && x < 12 && y >= 2 && y < 12) || (y === 6 && x >= 12 && x < 18) || (x === 25 && y === 6));
    const opened = morphology(spur, "open", "2d", 1);
    expect([opened[6 * 30 + 15], opened[6 * 30 + 25], opened[6 * 30 + 6]]).toEqual([0, 0, 1]);
    const gap = volume(20, 15, [0], (x, y) => y >= 3 && y < 12 && ((x >= 2 && x < 9) || (x >= 10 && x < 17)));
    expect(morphology(gap, "close", "2d", 1.5)[7 * 20 + 9]).toBe(1);
  });

  it("fill closes an enclosed cavity but not a notch open to the outside", () => {
    const hollow = (x: number, y: number) => x >= 1 && x < 8 && y >= 1 && y < 8 && !(x >= 3 && x < 6 && y >= 3 && y < 6);
    const ring = volume(10, 10, [0], hollow);
    expect(count(morphology(ring, "fill", "2d", 0))).toBe(49);
    const notch = volume(10, 10, [0], (x, y) => hollow(x, y) && !(x === 4 && y < 3));
    expect(Array.from(morphology(notch, "fill", "2d", 0))).toEqual(Array.from(notch.fg));
  });

  it("fill: 3D keeps a tube open at its ends, 2D fills each slice on its own", () => {
    const ring = (x: number, y: number) => x >= 1 && x < 6 && y >= 1 && y < 6 && !(x === 3 && y === 3);
    const tube = volume(7, 7, [0, 1, 2], ring);
    expect(count(morphology(tube, "fill", "3d", 0))).toBe(count(tube.fg));
    expect(count(morphology(tube, "fill", "2d", 0))).toBe(75);
    const capped = volume(7, 7, [0, 1, 2], (x, y, k) => ring(x, y) || (k !== 1 && x === 3 && y === 3));
    expect(count(morphology(capped, "fill", "3d", 0))).toBe(75);
  });

  it("an empty result stays empty and the input is not changed", () => {
    const src = volume(9, 9, Z, (x, y, k) => x === 4 && y === 4 && k === 2);
    const before = Array.from(src.fg);
    expect(count(morphology(src, "erode", "3d", 3))).toBe(0);
    expect(Array.from(src.fg)).toEqual(before);
  });
});

describe("morph3dProblem", () => {
  const axial = [1, 0, 0, 0, 1, 0];
  const geo = (ipps: (number[] | null)[], iops: number[][] = ipps.map(() => axial)) =>
    sliceGeometry(ipps.map((ipp, i) => ({ id: String(i), ipp, iop: iops[i], sliceThickness: 2 })));

  it("accepts a straight stack", () => {
    expect(morph3dProblem(geo([[0, 0, 0], [0, 0, 2], [0, 0, 4]]), 3)).toBeNull();
  });

  it("refuses what has no reliable depth", () => {
    expect(morph3dProblem(geo([[0, 0, 0]]), 1)).toBe("single");
    expect(morph3dProblem(geo([null, null]), 2)).toBe("noPosition");
    expect(morph3dProblem(geo([[0, 0, 0], [0, 0, 2]], [axial, [0, 1, 0, 1, 0, 0]]), 2)).toBe("orientation");
    expect(morph3dProblem(geo([[0, 0, 0], [0, 1, 2], [0, 2, 4]]), 3)).toBe("shear");
    expect(morph3dProblem(geo([[0, 0, 0], [0, 0, 0], [0, 0, 2]]), 3)).toBe("duplicates");
  });
});
