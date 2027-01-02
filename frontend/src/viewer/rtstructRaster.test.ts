import { describe, it, expect } from "vitest";
import { traceMaskContours, fillPolygonsEvenOdd, type Pt } from "./maskContour";
import { placeContour, rasterizeStructure, type ContourSlice } from "./rtstructRaster";
import { fillSliceEvenOdd } from "./rtstructToLabelVolume";
import { formatScope } from "./roiMaskStore";
import type { RtStructImportContour } from "../api";

const W = 12;
const H = 12;

function donut(): Uint8Array {
  const m = new Uint8Array(W * H);
  for (let y = 1; y < 11; y++) for (let x = 1; x < 11; x++) m[y * W + x] = 1;
  for (let y = 4; y < 8; y++) for (let x = 4; x < 8; x++) m[y * W + x] = 0; // 穴
  return m;
}

// 画素座標 (x,y) ↔ world: x=列*0.7, y=行*0.7 (z は SOP ごとに別の値)。画素の角 (0,0) を world 原点に置く。
const SP = 0.7;
const toWorld = (p: Pt, z: number): number[] => [p[0] * SP, p[1] * SP, z];
const toImage = (_z: number, w: [number, number, number]): Pt => [w[0] / SP, w[1] / SP];

const AXIAL = (z: number) => ({ ipp: [0, 0, z], rowCosines: [1, 0, 0], columnCosines: [0, 1, 0], tolMm: 0.035 });
/** 1 フレームの画像 1 枚を、並びの z 番目に置いた並び（手前は別の画像で埋める）。 */
const single = (sop: string, z: number, depth: number): ContourSlice[] =>
  Array.from({ length: z + 1 }, (_, i) => ({ sop: i === z ? sop : `other${i}`, frameNumber: null, plane: AXIAL(depth) }));

function ringsOf(m: Uint8Array, sop: string, z: number): RtStructImportContour[] {
  const out: RtStructImportContour[] = [];
  for (const c of traceMaskContours(m, W, H)) {
    for (const ring of [c.outer, ...c.holes]) {
      out.push({
        referencedSopInstanceUid: sop,
        points: ring.flatMap((p) => toWorld(p, z)),
        geometricType: "CLOSED_PLANAR",
      });
    }
  }
  return out;
}

describe("RTSTRUCT 取り込みの塗り", () => {
  it("ドーナツ型マスクの外周と穴を別輪郭で戻すと、元の画素に戻る（穴が残る）", () => {
    const m = donut();
    const contours = ringsOf(m, "S1", 3);
    expect(contours.length).toBe(2); // 外周 + 穴
    const r = rasterizeStructure(contours, single("S1", 3, 3), toImage, W, H);
    const got = r.slices.get(3)!;
    expect(Array.from(got)).toEqual(Array.from(m));
    expect(got[5 * W + 5]).toBe(0);
    expect(r.rejected.noSlice).toBe(0);
  });

  it("参照 SOP が表示中スタックに無い輪郭は読み飛ばして数える（別スライスに置かない）", () => {
    const m = donut();
    const contours = [...ringsOf(m, "S1", 0), ...ringsOf(m, "UNKNOWN", 0)];
    const r = rasterizeStructure(contours, single("S1", 0, 0), toImage, W, H);
    expect(r.slices.size).toBe(1);
    expect(r.rejected.noSlice).toBe(2);
    expect(Array.from(r.slices.get(0)!)).toEqual(Array.from(m));
  });

  it("POINT と OPEN_PLANAR は塗らず、点と折れ線として返す", () => {
    const sq = ringsOf(donut(), "S1", 0);
    const extra: RtStructImportContour[] = [
      { referencedSopInstanceUid: "S1", points: [1, 1, 0], geometricType: "POINT" },
      { referencedSopInstanceUid: "S1", points: [1, 1, 0, 2, 2, 0], geometricType: "OPEN_PLANAR" },
    ];
    const r = rasterizeStructure([...sq, ...extra], single("S1", 0, 0), toImage, W, H);
    expect(r.shapes).toEqual([
      { z: 0, kind: "point", points: [[1, 1, 0]] },
      { z: 0, kind: "line", points: [[1, 1, 0], [2, 2, 0]] },
    ]);
    expect(r.skippedByType).toEqual({});
    expect(Array.from(r.slices.get(0)!)).toEqual(Array.from(donut()));
  });

  it("CLOSEDPLANAR_XOR は穴を残して塗る", () => {
    const sq = ringsOf(donut(), "S1", 0).map((c) => ({ ...c, geometricType: "CLOSEDPLANAR_XOR" }));
    const r = rasterizeStructure(sq, single("S1", 0, 0), toImage, W, H);
    expect(Array.from(r.slices.get(0)!)).toEqual(Array.from(donut()));
  });

  it("非共面の線・未知の種別・点数の不足は種別ごとに数え、参照スライスの無い点は別に数える", () => {
    const r = rasterizeStructure(
      [
        { referencedSopInstanceUid: "S1", points: [1, 1, 0, 2, 2, 3], geometricType: "OPEN_NONPLANAR" },
        { referencedSopInstanceUid: "S1", points: [1, 1, 0], geometricType: "SOMETHING" },
        { referencedSopInstanceUid: "S1", points: [1, 1, 0], geometricType: "OPEN_PLANAR" },
        { referencedSopInstanceUid: "S9", points: [1, 1, 0], geometricType: "POINT" },
      ],
      single("S1", 0, 0),
      toImage,
      W,
      H,
    );
    expect(r.skippedByType).toEqual({ OPEN_NONPLANAR: 1, SOMETHING: 1, OPEN_PLANAR: 1 });
    expect(r.rejected.noSlice).toBe(1);
    expect(r.shapes).toEqual([]);
    expect(r.slices.size).toBe(0);
  });

  it("3D の +0.5 換算は 2D（角原点）と同じ画素集合になる", () => {
    const m = donut();
    // 角原点の輪郭を、ピクセル中心が整数になる voxel 座標（-0.5）へ直したものを 3D 側へ渡す。
    const cornerPolys: Pt[][] = [];
    for (const c of traceMaskContours(m, W, H)) for (const ring of [c.outer, ...c.holes]) cornerPolys.push(ring);
    const voxelPolys = cornerPolys.map((p) => p.map(([x, y]): [number, number] => [x - 0.5, y - 0.5]));
    const a = fillSliceEvenOdd(voxelPolys, W, H);
    const b = fillPolygonsEvenOdd(cornerPolys, W, H);
    expect(Array.from(a)).toEqual(Array.from(b));
    expect(Array.from(a)).toEqual(Array.from(m));
  });
});

describe("placeContour（複数フレームの画像）", () => {
  // 全フレームが同じ SOP。並びの順とフレーム番号は逆（並びの 0 番目がフレーム 3）。面は z = 0, 2, 4 mm。
  const stack: ContourSlice[] = [3, 2, 1].map((frameNumber, i) => ({ sop: "M", frameNumber, plane: AXIAL(2 * i) }));
  const at = (z: number, numbers?: number[]): RtStructImportContour => ({
    referencedSopInstanceUid: "M",
    points: [0, 0, z, 1, 0, z, 1, 1, z],
    geometricType: "CLOSED_PLANAR",
    referencedFrameNumbers: numbers,
  });

  it("フレーム番号で当てる（最後のフレームに集めない）", () => {
    expect([1, 2, 3].map((n) => placeContour(at(2 * (3 - n), [n]), stack))).toEqual([{ z: [2] }, { z: [1] }, { z: [0] }]);
  });

  it("番号が無ければ、輪郭の点が載る面の 1 枚", () => {
    expect([0, 2, 4].map((z) => placeContour(at(z), stack))).toEqual([{ z: [0] }, { z: [1] }, { z: [2] }]);
  });

  it("番号が無く、どの面にも載らない・2 枚以上に載る輪郭は決めない", () => {
    expect(placeContour(at(1), stack)).toEqual({ reject: "frameUnknown" });
    const same = stack.map((s) => ({ ...s, plane: AXIAL(0) }));
    expect(placeContour(at(0), same)).toEqual({ reject: "frameUnknown" });
  });

  it("番号のフレームが並びに無ければ置かない", () => {
    expect(placeContour(at(0, [9]), stack)).toEqual({ reject: "frameNotShown" });
    // 並びに 1 フレームだけ出ている（別の時相など）ときも、番号の無い輪郭は位置が合わなければ置かない
    expect(placeContour(at(4), [stack[0]])).toEqual({ reject: "frameUnknown" });
  });

  it("位置の記録が無い画像は、番号があっても置かない", () => {
    const flat = stack.map((s) => ({ ...s, plane: null }));
    expect(placeContour(at(0, [1]), flat)).toEqual({ reject: "noGeometry" });
    expect(placeContour(at(0), flat)).toEqual({ reject: "frameUnknown" });
  });

  it("モザイクのタイル番号はフレーム番号として使わず、位置で当てる", () => {
    const tiles = stack.map((s, i) => ({ ...s, frameNumber: i + 1, tile: true }));
    expect(placeContour(at(4, [1]), tiles)).toEqual({ z: [2] });
  });

  it("塗りは、それぞれのフレームに分かれる", () => {
    const square = (z: number, n: number): RtStructImportContour => ({
      ...at(z, [n]),
      points: [1, 1, z, 4, 1, z, 4, 4, z, 1, 4, z],
    });
    const r = rasterizeStructure([square(4, 1), square(0, 3)], stack, toImage, W, H);
    expect([...r.slices.keys()].sort()).toEqual([0, 2]);
  });
});

describe("formatScope（1 始まり表示）", () => {
  it("保存の 0 始まりを +1 で表示し、all はそのまま", () => {
    expect(formatScope({ z: 0, c: 0, t: 0 })).toBe("z1 c1 t1");
    expect(formatScope({ z: 4, c: "all", t: 2 })).toBe("z5 C:all t3");
    expect(formatScope({ z: "all", c: 0, t: "all" })).toBe("Z:all c1 T:all");
    expect(formatScope(undefined)).toBe("");
  });
});
