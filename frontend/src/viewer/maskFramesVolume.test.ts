/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 向き・行列数・画素間隔が違う面を 3D の体積へ当てる（maskFrames の体積版と、切り取りの SEG の適用）。期待値は画素番号。
import { describe, expect, it } from "vitest";
import { segToDisplayMask } from "../viewer3d/cutSegImport";
import type { VolumeGeom } from "./labelVolume";
import { framesOfOneTime, framesToLabelVolume, placeMaskFrames, type MaskFrameSource, type MaskFramesInput } from "./maskFrames";

type P = [number, number];
const ORIENTATIONS: Record<string, [P, P]> = {
  identity: [[1, 0], [0, 1]],
  rot90: [[0, -1], [1, 0]],
  rot180: [[-1, 0], [0, -1]],
  rot270: [[0, 1], [-1, 0]],
  flipLr: [[-1, 0], [0, 1]],
  flipUd: [[1, 0], [0, -1]],
  transpose: [[0, 1], [1, 0]],
  antiTranspose: [[0, -1], [-1, 0]],
};

const COLS = 16;
const ROWS = 12;
const NZ = 2;
const geom: VolumeGeom = { dims: [COLS, ROWS, NZ], spacing: [1, 2, 3], origin: [0, 0, 0], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
const sopToK = new Map([["s0", 0], ["s1", 1]]);
/** 8 方位のどれでも元と重ならない形。 */
const truth = [1 * COLS + 2, 2 * COLS + 2, 3 * COLS + 2, 1 * COLS + 3, 1 * COLS + 4, 5 * COLS + 9];

interface Spec {
  dirs?: [P, P];
  size?: [number, number];
  /** [行, 列] */
  spacing?: [number, number];
  origin?: P;
  cells?: number[];
  forUid?: string;
}

/** SEG の各画素の中心が入る体積の画素の値（segRegridSynth.py の sample と同じ考え方）。 */
function input(spec: Spec = {}): MaskFramesInput {
  const [x, y] = spec.dirs ?? ORIENTATIONS.identity!;
  const turned = x[0] === 0;
  const [sc, sr] = spec.size ?? (turned ? [ROWS, COLS] : [COLS, ROWS]);
  const spacing = spec.spacing ?? (turned ? [1, 2] : [2, 1]);
  const [ox, oy] = spec.origin ?? [x[0] < 0 || y[0] < 0 ? (COLS - 1) * 1 : 0, x[1] < 0 || y[1] < 0 ? (ROWS - 1) * 2 : 0];
  const want = new Set(spec.cells ?? truth);
  const plane = new Uint8Array(sc * sr);
  for (let r = 0; r < sr; r++) {
    for (let c = 0; c < sc; c++) {
      const px = ox + c * spacing[1]! * x[0] + r * spacing[0]! * y[0];
      const py = oy + c * spacing[1]! * x[1] + r * spacing[0]! * y[1];
      const col = Math.floor(px / 1 + 0.5 + 1e-9);
      const row = Math.floor(py / 2 + 0.5 + 1e-9);
      if (col >= 0 && row >= 0 && col < COLS && row < ROWS && want.has(row * COLS + col)) plane[r * sc + c] = 1;
    }
  }
  const frames: MaskFrameSource[] = [0, 1].map((z) => ({
    referencedSopInstanceUid: `s${z}`,
    imagePositionPatient: [ox, oy, z * 3],
    imageOrientationPatient: [x[0], x[1], 0, y[0], y[1], 0],
    pixelSpacing: [...spacing],
    mask: btoa(String.fromCharCode(...plane)),
  }));
  return { rows: sr, columns: sc, frameOfReferenceUid: spec.forUid ?? "for", segments: [{ number: 1, label: "a", color: null, frames }] };
}

const painted = (data: ArrayLike<number>, z: number) => Array.from({ length: COLS * ROWS }, (_, i) => (data[z * COLS * ROWS + i] ? i : -1)).filter((i) => i >= 0);
const sorted = (a: number[]) => [...a].sort((p, q) => p - q);

describe("framesToLabelVolume: 向き・行列数・画素間隔の違う面", () => {
  it.each(Object.keys(ORIENTATIONS))("%s: 画素番号が真値と一致", (name) => {
    const lv = framesToLabelVolume(input({ dirs: ORIENTATIONS[name] }), geom, 1, sopToK, "for");
    expect(painted(lv!.data, 0)).toEqual(sorted(truth));
    expect(painted(lv!.data, 1)).toEqual(sorted(truth));
  });

  it("細かい格子（間隔が半分）は最も近い画素で当てる", () => {
    const r = placeMaskFrames(input({ size: [COLS * 2, ROWS * 2], spacing: [1, 0.5] }), geom, { sopToK, imageFrameOfReferenceUid: "for" });
    expect(painted(r.lv!.data, 0)).toEqual(sorted(truth));
    expect(r.regrid).toBeDefined();
  });

  it.each([
    ["oblique", { dirs: [[Math.cos(0.5), Math.sin(0.5)], [-Math.sin(0.5), Math.cos(0.5)]] as [P, P], origin: [0, 0] as P }, "oblique"],
    ["升目がずれている", { dirs: ORIENTATIONS.rot180, origin: [15.5, 22] as P }, "notInteger"],
    ["ずれて基準座標系が違う", { dirs: ORIENTATIONS.rot180, origin: [17, 22] as P, forUid: "other" }, "shiftOtherSpace"],
    ["別の基準座標系", { dirs: ORIENTATIONS.rot90, forUid: "other" }, "otherSpace"],
    ["画像の外へはみ出す", { size: [COLS, ROWS] as [number, number], spacing: [4, 2] as [number, number], origin: [0, 0] as P, cells: undefined }, "outside"],
  ])("%s: 塗らずに理由を返す", (_name, spec, reason) => {
    const src = input(spec);
    // 断る理由の確認には、塗りのある面が要る
    const all = btoa("\u0001".repeat(src.rows * src.columns));
    for (const f of src.segments[0]!.frames) f.mask = all;
    const r = placeMaskFrames(src, geom, { sopToK, imageFrameOfReferenceUid: "for" });
    expect(r.lv).toBeNull();
    expect(r.rejected[reason as keyof typeof r.rejected]).toBe(2);
  });

  it("体積に無い画像を参照する、向きの違う面は「別のシリーズ」", () => {
    const src = input({ dirs: ORIENTATIONS.rot180 });
    for (const f of src.segments[0]!.frames) f.referencedSopInstanceUid = "zzz";
    const r = placeMaskFrames(src, geom, { sopToK, imageFrameOfReferenceUid: "for" });
    expect(r.lv).toBeNull();
    expect(r.rejected.otherSeries).toBe(2);
  });
});

const cutInput = (spec: Spec) => input(spec) as unknown as Parameters<typeof segToDisplayMask>[0];

describe("segToDisplayMask: 体積の格子を渡したとき", () => {
  it.each(Object.keys(ORIENTATIONS))("%s: 画素番号が真値と一致", (name) => {
    const r = segToDisplayMask(cutInput({ dirs: ORIENTATIONS[name] }), geom, sopToK, "for");
    expect(r.ok).toBe(true);
    if (r.ok) expect(painted(r.mask, 1)).toEqual(sorted(truth));
  });
  it("整数画素だけずれた面はそろえて適用し、端数のずれは適用しない", () => {
    const r = segToDisplayMask(cutInput({ origin: [2, -2] }), geom, sopToK, "for");
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(painted(r.mask, 0)).toEqual(sorted(truth));
      expect(r.regrid?.shift).toEqual({ right: 2, down: -1, rightMm: 2, downMm: -2 });
    }
    expect(segToDisplayMask(cutInput({ origin: [3.5, 0] }), geom, sopToK, "for")).toMatchObject({ ok: false, reason: "placement", why: "notInteger", offset: [3.5, 0] });
  });
  it("別の基準座標系の、向きの違う面は適用しない", () => {
    expect(segToDisplayMask(cutInput({ dirs: ORIENTATIONS.rot90, forUid: "other" }), geom, sopToK, "for")).toMatchObject({ ok: false, reason: "placement", why: "otherSpace" });
  });
});

describe("framesOfOneTime（時相の番号を持つ SEG を体積に載せる）", () => {
  const f = (sop: string, time?: number): MaskFrameSource => ({
    referencedSopInstanceUid: sop,
    imagePositionPatient: null,
    mask: "",
    ...(time !== undefined ? { temporalPositionIndex: time } : {}),
  });
  const sops = (l: ReadonlyArray<MaskFrameSource>) => l.map((x) => x.referencedSopInstanceUid);

  it("番号が無い・1 種類ならそのまま", () => {
    const plain = [f("s0"), f("s1")];
    expect(framesOfOneTime(plain, sopToK)).toBe(plain);
    const one = [f("s0", 2), f("s1", 2)];
    expect(framesOfOneTime(one, sopToK)).toBe(one);
  });
  it("体積の元画像を参照する時相の面だけにする", () => {
    expect(sops(framesOfOneTime([f("other", 1), f("s0", 2), f("s1", 2)], sopToK))).toEqual(["s0", "s1"]);
  });
  it("参照で決まらなければ最初の時相", () => {
    expect(sops(framesOfOneTime([f("b", 3), f("a", 2)], sopToK))).toEqual(["a"]);
  });
});
