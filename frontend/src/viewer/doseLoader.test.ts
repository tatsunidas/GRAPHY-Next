/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import { HttpError } from "../http";
import { doseUnreadableReason, doseVolumeFromGrid, type RtDoseGrid } from "./doseLoader";
import { sampleWorld } from "./regGeometry";

const COLS = 4, ROWS = 3, FRAMES = 3;
// 斜めの向き・非等方・フレームは法線の逆向き。
const IOP = [0.8, 0.6, 0, 0, 0, -1];
const NORMAL = [-0.6, 0.8, 0]; // IOP の外積
const IPP = [-10, 20, 30];
const SPACING = [2.5, 3];
const OFFSETS = [0, -2, -4];
const value = (i: number, j: number, k: number) => i + 10 * j + 100 * k;

function grid(units: "GY" | "RELATIVE" = "GY", frames = FRAMES): RtDoseGrid {
  const data = new DataView(new ArrayBuffer(COLS * ROWS * frames * 4));
  for (let k = 0; k < frames; k++)
    for (let j = 0; j < ROWS; j++)
      for (let i = 0; i < COLS; i++) data.setFloat32((k * ROWS * COLS + j * COLS + i) * 4, value(i, j, k), true);
  return {
    summary: {
      sopInstanceUid: "1.2", doseUnits: units, doseType: "PHYSICAL", summationType: "PLAN",
      doseComment: null, referencedRtPlanSopInstanceUid: null,
    },
    frameOfReferenceUid: "1.2.3",
    rows: ROWS, columns: COLS, frames,
    imageOrientationPatient: IOP, imagePositionPatient: IPP, pixelSpacing: SPACING,
    frameOffsets: OFFSETS.slice(0, frames),
    maxDose: value(COLS - 1, ROWS - 1, frames - 1),
    values: btoa(String.fromCharCode(...new Uint8Array(data.buffer))),
  };
}

/** 画素の中心の患者座標（PS3.3 の式を直接書く。実装の行列は使わない）。 */
const world = (i: number, j: number, k: number) =>
  [0, 1, 2].map((a) => IPP[a] + IOP[a] * SPACING[1] * i + IOP[3 + a] * SPACING[0] * j + NORMAL[a] * OFFSETS[k]);

describe("doseVolumeFromGrid", () => {
  it("places every voxel at its patient position", () => {
    const d = doseVolumeFromGrid(grid());
    for (let k = 0; k < FRAMES; k++)
      for (let j = 0; j < ROWS; j++)
        for (let i = 0; i < COLS; i++) {
          // 端の画素は丸めで範囲外にならないよう、わずかに内側を読む。
          const [x, y, z] = world(i, j, k);
          const inward = world(1, 1, 1);
          const t = 1e-9;
          expect(sampleWorld(d.volume, x + (inward[0] - x) * t, y + (inward[1] - y) * t, z + (inward[2] - z) * t))
            .toBeCloseTo(value(i, j, k), 5);
        }
    expect(d.unit).toBe("Gy");
  });

  it("does not report relative dose as Gy", () => {
    expect(doseVolumeFromGrid(grid("RELATIVE")).unit).toBe("relative");
  });

  it("samples a single frame grid in its own plane only", () => {
    const d = doseVolumeFromGrid(grid("GY", 1));
    const [x, y, z] = world(1, 1, 0);
    expect(sampleWorld(d.volume, x, y, z)).toBeCloseTo(value(1, 1, 0), 5);
    expect(sampleWorld(d.volume, x + NORMAL[0] * 2, y + NORMAL[1] * 2, z)).toBeNaN();
  });

  it("refuses a truncated payload", () => {
    expect(() => doseVolumeFromGrid({ ...grid(), frames: FRAMES + 1 })).toThrow();
  });

  it("extracts the reason only from a rejected read", () => {
    expect(doseUnreadableReason(new HttpError("rtdose.unevenFrames: x", 400))).toBe("rtdose.unevenFrames");
    expect(doseUnreadableReason(new HttpError("rtdose.scaling: x", 500))).toBeNull();
    expect(doseUnreadableReason(new Error("rtdose.scaling: x"))).toBeNull();
  });
});
